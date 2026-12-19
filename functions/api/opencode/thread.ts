import { corsHeadersFor } from "../../lib/cors";
import { telemetry } from "../../lib/telemetry";
import { cleanJsonObject } from "../../lib/json";
import { EMBER_MODEL_ID } from "../../lib/chatModels";
import { CHAT_TURN_TIMEOUT_MS } from "../../lib/chatTiming";
import { buildUserContent, requestModelRawText } from "../../lib/modelApi";
import { runWebSearch, sanitizeSearchSources, type SearchSourceLink, type WebSearchOutcome } from "../../lib/webSearch";
import { formatMessageTimestamp, resolveTimeZone, stripTimestampLabels, withTimeContext } from "../../lib/timeContext";
import { CHAT_SI_V1, FIRST_REPLIES_SI, SENDABLE_VOICE } from "../../lib/chatPrompts";
import {
  CORRECTION_GUIDANCE,
  collectingScreenshots,
  mutualReferences,
  needsDraftVoice,
  relevantMemories,
  requestsWeb,
  senderCorrection,
  turnCapabilities,
} from "../../lib/turnIntent";
import {
  DRAFT_REPLIES_TOOL,
  RECORD_FEEDBACK_TOOL,
  SEARCH_WEB_TOOL,
  THINK_DEEPER_TOOL,
  UPDATE_LEDGER_TOOL,
  applyLedgerPatch,
  buildConversationalMessages,
  buildDraftUserData,
  buildRevisionUserData,
  estimateTokens,
  finalizeRevisionVariations,
  formatContinuationStart,
  getSystemFor,
  hasLedgerPatchChanges,
  mechanicalRevision,
  parseSentLog,
  resolveRevisionSource,
  sanitizeRelationshipStage,
  summarizeCardForContext,
  validateLedgerPatchArgs,
  validateRevisionCard,
  validateThinkDeeperArgs,
  type LedgerPatch,
  type ReplyQuoteWire,
  type SentLogItem,
  type ThinkTier,
} from "../../lib/chatEngine";
import { mergeChoices, parseReplyChoices, previewChoices } from "../../lib/replyChoices";
import { loadUserSettings } from "../chat/settings";
import { learnVoiceFromChatMessages } from "../voice/learn";
import {
  checkChatAllowlist,
  ensureChatSchema,
  expireStalePending,
  notFound,
  parseAttachments,
  resolveChatDb,
  utcNowIso,
} from "../../lib/chatStore";
import {
  callConversationalStream,
  callDraftJson,
  deckCandidates,
  exactWording,
  pickModels,
  shouldFastPathDeepRead,
  thinkModelCandidate,
  type Mode,
  type ModelCandidate,
  type ThreadRef,
} from "../../lib/thread/models";
import {
  EXPLICIT_MEMORY_RE,
  callMemoryExtract,
  loadLedger,
  loadStyleHints,
  maybeAutoTitleThread,
  maybeExtractBackgroundMemory,
  persistChatFeedback,
} from "../../lib/thread/memory";
import { MAX_IMAGES, hydrateThreadImages, withTurnImages, type ImagePart } from "../../lib/thread/media";
import {
  THINK_CONTINUATION,
  buildSearchNoMatchesMessage,
  buildSearchResultsMessage,
  errJson,
  isShortToolPreamble,
  matchQuoteToCard,
  replayCompletedTurn,
  stableKey,
} from "../../lib/thread/helpers";
import { handleIncognito } from "../../lib/thread/incognito";

export { EXPLICIT_MEMORY_RE, pickModels };

const MAX_TEXT = 12_000;
const GENERATION_DEADLINE_MS = CHAT_TURN_TIMEOUT_MS;
const SEARCH_LOOKUP_DEADLINE_MS = 10_000;

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const corsBase = corsHeadersFor(request);
  const cors = { ...corsBase, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return errJson("invalid_input", "Method not allowed", 405, { ...corsBase, "Content-Type": "application/json" });

  const internalTokenHeader = request.headers.get("X-Rizzbot-Internal-Token") || "";
  const internalToken = typeof env?.INTERNAL_JOB_TOKEN === "string" ? env.INTERNAL_JOB_TOKEN : "";
  const isInternalJob = Boolean(internalToken && internalTokenHeader === internalToken);

  let body: any;
  try { body = await request.json(); } catch {
    return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  }

  const effectiveTimeZone = resolveTimeZone(request, body?.timeZone);
  const timeRequest = { headers: new Headers({ "X-Client-Timezone": effectiveTimeZone }), cf: request?.cf };

  const uid = (isInternalJob && typeof body?.uid === "string" ? body.uid.trim() : "") || (data?.user?.uid as string | undefined);
  if (!uid) return errJson("unauthorized", "Sign in to use Chat.", 401, { ...corsBase, "Content-Type": "application/json" });
  if (!checkChatAllowlist(env, uid)) return errJson("unauthorized", "Chat isn’t available for this account yet.", 403, { ...corsBase, "Content-Type": "application/json" });

  const apiKey = (env as any).OPENCODE_GO_API_KEY as string | undefined;
  const db = resolveChatDb(env);
  if (!apiKey || !db) {
    return errJson("unavailable", "Chat is at its usage limit. Try again later.", 503, { ...corsBase, "Content-Type": "application/json" });
  }

  if (!isInternalJob) await ensureChatSchema(db);

  const mode: Mode = body?.mode === "incognito" ? "incognito" : "regular";
  const action: "draft" | "refine" | undefined = body?.action === "draft" || body?.action === "refine" ? body.action : undefined;

  if (mode === "incognito") {
    const text = typeof body?.text === "string" ? body.text : "";
    if (!text.trim() && (!Array.isArray(body?.images) || body.images.length === 0) && (!Array.isArray(body?.priorTurns) || body.priorTurns.length === 0)) {
      return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    }
    if (text.length > MAX_TEXT) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    return handleIncognito({ context, db, env, request, timeRequest, apiKey, uid, body, cors, corsBase });
  }

  // ---- regular branch ----
  const threadId = typeof body?.threadId === "string" ? body.threadId.trim() : "";
  const turnId = typeof body?.turnId === "string" ? body.turnId.trim() : "";
  const text = typeof body?.text === "string" ? body.text : "";
  const attachmentKeys = Array.isArray(body?.attachmentKeys)
    ? (body.attachmentKeys as unknown[]).filter((k) => typeof k === "string").map((k) => String(k)).slice(0, MAX_IMAGES) as string[]
    : [];
  const rawQuote = body?.replyQuote;
  const replyQuote: ReplyQuoteWire | undefined =
    rawQuote && typeof rawQuote === "object" && typeof rawQuote.text === "string" && rawQuote.text.trim()
      ? {
          author: typeof rawQuote.author === "string" ? rawQuote.author.trim().slice(0, 40) : "Message",
          text: rawQuote.text.trim().slice(0, 500),
          turnId: typeof rawQuote.turnId === "string" ? rawQuote.turnId.slice(0, 128) : undefined,
          tone: typeof rawQuote.tone === "string" ? rawQuote.tone.slice(0, 32) : undefined,
          optionIndex: typeof rawQuote.optionIndex === "number" ? rawQuote.optionIndex : undefined,
          bubbleIndex: typeof rawQuote.bubbleIndex === "number" ? rawQuote.bubbleIndex : undefined,
        }
      : undefined;
  let ref: ThreadRef | undefined = body?.ref && typeof body.ref === "object" ? {
    sourceTurnId: typeof body.ref.sourceTurnId === "string" ? body.ref.sourceTurnId : undefined,
    tone: typeof body.ref.tone === "string" ? body.ref.tone : undefined,
    optionIndex: typeof body.ref.optionIndex === "number" ? body.ref.optionIndex : undefined,
    bubbleIndex: typeof body.ref.bubbleIndex === "number" ? body.ref.bubbleIndex : undefined,
  } : undefined;

  if (action === "refine" && !ref?.sourceTurnId && replyQuote?.turnId) {
    ref = {
      sourceTurnId: replyQuote.turnId,
      tone: typeof replyQuote.tone === "string" ? replyQuote.tone : undefined,
      optionIndex: typeof replyQuote.optionIndex === "number" ? replyQuote.optionIndex : undefined,
      bubbleIndex: typeof replyQuote.bubbleIndex === "number" ? replyQuote.bubbleIndex : undefined,
    };
  }

  if (!threadId || !turnId) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  if (!text.trim() && attachmentKeys.length === 0) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  if (text.length > MAX_TEXT) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  if (action === "refine" && !ref?.sourceTurnId) return errJson("invalid_input", "That reply is no longer available.", 400, { ...corsBase, "Content-Type": "application/json" });

  for (const k of attachmentKeys) {
    const clean = k.startsWith("r2:") ? k.slice(3) : k;
    if (clean.includes("..")) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    if (clean.startsWith("chat/")) {
      if (!clean.startsWith(`chat/${uid}/${threadId}/`)) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    } else if (!clean.startsWith(`quick/${uid}/`)) {
      return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    }
  }

  await expireStalePending(db, threadId, Date.now()).catch(() => {});

  const [thread, existingTurn, runningDraft, pendingOther, refCardRow] = await Promise.all([
    db.prepare(`SELECT id, title, title_manual, context_note, sent_log, deleting_at, created_at, updated_at FROM chat_threads WHERE id=? AND uid=?`).bind(threadId, uid).first().catch(() => null) as Promise<any>,
    db.prepare(`SELECT * FROM chat_turns WHERE id=? AND thread_id=?`).bind(turnId, threadId).first().catch(() => null) as Promise<any>,
    db.prepare(`SELECT id, user_text FROM chat_turns WHERE thread_id=? AND uid=? AND status='drafting'`).bind(threadId, uid).first().catch(() => null) as Promise<any>,
    db.prepare(`SELECT id FROM chat_turns WHERE thread_id=? AND status='pending' AND id != ?`).bind(threadId, turnId).first().catch(() => null) as Promise<any>,
    ref?.sourceTurnId
      ? (db.prepare(`SELECT card_json FROM chat_turns WHERE id=? AND thread_id=? AND uid=? AND status='complete'`).bind(ref.sourceTurnId, threadId, uid).first().catch(() => null) as Promise<any>)
      : Promise.resolve(null),
  ]);
  if (!thread) {
    const nf = notFound();
    return new Response(await nf.text(), { status: 404, headers: { ...corsBase, "Content-Type": "application/json" } });
  }
  if (thread.deleting_at) return errJson("not_found", "This chat isn’t available.", 404, { ...corsBase, "Content-Type": "application/json" });

  const inputFingerprint = stableKey({ text, attachmentKeys, ref, action, replyQuote });
  if (existingTurn) {
    if (existingTurn.uid !== uid) return errJson("not_found", "This chat isn’t available.", 404, { ...corsBase, "Content-Type": "application/json" });
    if (!isInternalJob) {
      const savedRef = existingTurn.ref_source_turn_id ? {
        sourceTurnId: existingTurn.ref_source_turn_id,
        tone: existingTurn.ref_tone || undefined,
        optionIndex: existingTurn.ref_option_index ?? undefined,
        bubbleIndex: existingTurn.ref_bubble_index ?? undefined,
      } : undefined;
      let savedQuote: any = undefined;
      if (existingTurn.reply_quote) { try { savedQuote = JSON.parse(existingTurn.reply_quote); } catch { savedQuote = undefined; } }
      const savedFingerprint = stableKey({
        text: existingTurn.user_text,
        attachmentKeys: parseAttachments(existingTurn.attachments),
        ref: savedRef,
        action: existingTurn.request_action ?? undefined,
        replyQuote: savedQuote,
      });
      if (savedFingerprint !== inputFingerprint) return errJson("conflict", "Couldn’t send your message. Try again.", 409, { ...corsBase, "Content-Type": "application/json" });
      if (existingTurn.status === "complete") return replayCompletedTurn(existingTurn, cors);
      if (existingTurn.status === "pending" || existingTurn.status === "drafting") return errJson("active", "Still working on your last message…", 409, { ...corsBase, "Content-Type": "application/json" });
    }
  }

  if (isInternalJob) {
    const jobAttempt = Number(body?.attempt) || 0;
    if (!existingTurn || Number(existingTurn.attempt) !== jobAttempt) {
      return errJson("conflict", "Couldn’t send your message. Try again.", 409, { ...corsBase, "Content-Type": "application/json" });
    }
    if (existingTurn.status === "complete") return replayCompletedTurn(existingTurn, cors);
    if (existingTurn.status !== "pending" && existingTurn.status !== "drafting") {
      return errJson("conflict", "Couldn’t send your message. Try again.", 409, { ...corsBase, "Content-Type": "application/json" });
    }
  }

  let savedDraft: any = null;
  if (existingTurn?.draft_request) {
    try { savedDraft = JSON.parse(existingTurn.draft_request); } catch { /* ignore */ }
  }
  if (!isInternalJob && runningDraft && (action || savedDraft)) {
    return errJson("draft_active", "Reply options are already generating. You can keep chatting or cancel those options first.", 409, { ...corsBase, "Content-Type": "application/json" });
  }
  if (!isInternalJob && pendingOther) return errJson("active", "Still working on your last message…", 409, { ...corsBase, "Content-Type": "application/json" });

  let refCard: any = null;
  if (ref?.sourceTurnId) {
    if (!refCardRow?.card_json) return errJson("invalid_input", "That reply is no longer available.", 400, { ...corsBase, "Content-Type": "application/json" });
    try { refCard = JSON.parse(refCardRow.card_json); } catch { return errJson("invalid_input", "That reply is no longer available.", 400, { ...corsBase, "Content-Type": "application/json" }); }
  }

  const now = utcNowIso();
  const attemptBase = isInternalJob ? Number(body?.attempt) : existingTurn ? (Number(existingTurn.attempt) || 1) + 1 : 1;
  if (!isInternalJob) {
    try {
      if (existingTurn) {
        const r: any = await db.prepare(`UPDATE chat_turns SET status='pending', attempt=?, started_at=? WHERE id=? AND thread_id=? AND uid=? AND status IN ('failed','expired','draft_failed') AND (draft_request IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM chat_turns later WHERE later.thread_id=chat_turns.thread_id
            AND (later.created_at, later.id) > (chat_turns.created_at, chat_turns.id)
        ))`).bind(attemptBase, now, turnId, threadId, uid).run();
        const changed = (r as any)?.changes ?? (r as any)?.meta?.changes ?? 1;
        if (!changed) return errJson("conflict", "Couldn’t send your message. Try again.", 409, { ...corsBase, "Content-Type": "application/json" });
      } else {
        await db.prepare(`INSERT INTO chat_turns (id, thread_id, uid, user_text, attachments, ref_source_turn_id, ref_tone, ref_option_index, ref_bubble_index, request_action, reply_quote, assistant_text, card_json, status, attempt, started_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, 'pending', ?, ?, ?)`)
          .bind(turnId, threadId, uid, text, JSON.stringify(attachmentKeys), ref?.sourceTurnId || null, ref?.tone || null, ref?.optionIndex ?? null, ref?.bubbleIndex ?? null, action ?? null, replyQuote ? JSON.stringify(replyQuote) : null, attemptBase, now, now).run();
      }
    } catch (e: any) {
      const msg = String(e?.message || "");
      if (msg.includes("UNIQUE") && msg.includes("pending")) return errJson("active", "Still working on your last message…", 409, { ...corsBase, "Content-Type": "application/json" });
      return errJson("unavailable", "Couldn’t send your message. Try again.", 503, { ...corsBase, "Content-Type": "application/json" });
    }
  }

  const runner = (env as any).CHAT_TURN_RUNNER;
  if (!isInternalJob && runner && internalToken) {
    const job = {
      uid, threadId, turnId, attempt: attemptBase, text, attachmentKeys,
      timeZone: effectiveTimeZone,
      ...(ref ? { ref } : {}),
      ...(replyQuote ? { replyQuote } : {}),
      ...(action ? { action } : {}),
    };
    try {
      const stub = runner.get(runner.idFromName(`${uid}:${threadId}:${turnId}`));
      const runnerHeaders = { "Content-Type": "application/json", "X-Rizzbot-Internal-Token": internalToken };
      const startRes = await stub.fetch("https://chat-runner/start", { method: "POST", headers: runnerHeaders, body: JSON.stringify(job) });
      if (!startRes.ok) throw new Error(`start ${startRes.status}`);
      const streamRes = await stub.fetch(
        `https://chat-runner/stream?uid=${encodeURIComponent(uid)}&threadId=${encodeURIComponent(threadId)}&turnId=${encodeURIComponent(turnId)}`,
        { headers: { "X-Rizzbot-Internal-Token": internalToken } },
      );
      if (!streamRes.ok || !streamRes.body) throw new Error(`stream ${streamRes.status}`);
      return new Response(streamRes.body, { status: 200, headers: cors });
    } catch {
      await db.prepare(`UPDATE chat_turns SET status=CASE WHEN status='drafting' THEN 'draft_failed' ELSE 'failed' END WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status IN ('pending','drafting')`).bind(turnId, threadId, uid, attemptBase).run().catch(() => {});
      return errJson("unavailable", "Couldn’t send your message. Try again.", 503, { ...corsBase, "Content-Type": "application/json" });
    }
  }

  // Parallel context loading
  const [histQueryRes, ledgerData, styleHints, userSettings, olderImages] = await Promise.all([
    db.prepare(`SELECT id, user_text, attachments, reply_quote, assistant_text, card_json, status, created_at, CASE WHEN status='drafting' THEN draft_request END AS pending_snapshot FROM chat_turns WHERE thread_id=? AND uid=? AND status IN ('complete','drafting','draft_failed') ORDER BY created_at DESC, id DESC LIMIT 12`).bind(threadId, uid).all().catch(() => ({ results: [] })),
    loadLedger(db, uid),
    loadStyleHints(db, uid).catch(() => ""),
    loadUserSettings(db, uid),
    savedDraft || attachmentKeys.length >= 10
      ? Promise.resolve({ results: [] })
      : db.prepare(`SELECT attachments FROM chat_turns WHERE thread_id=? AND uid=? AND status='complete' AND attachments != '[]' ORDER BY created_at DESC, id DESC LIMIT 10`).bind(threadId, uid).all().catch(() => ({ results: [] })),
  ]);

  const { entries: ledgerEntries, revision: ledgerRevision } = ledgerData;
  const histRows = ((histQueryRes as any)?.results || []) as any[];
  const historyChrono = [...histRows].reverse();
  const historyForCtx: Array<{ role: "user" | "assistant"; text: string; timestamp?: string; cardSummary?: string; replyQuote?: ReplyQuoteWire; imageKeys?: string[] }> = [];
  let latestHistoryCard: any = null;
  let latestHistoryCardTurnId: string | null = null;
  const historyCards: Array<{ turnId: string; card: any }> = [];
  let budget = 8000;

  for (const r of histRows) {
    const uText = String(r.user_text || "").slice(0, 1500);
    let cardSummary = "";
    if (r.pending_snapshot) {
      try {
        const preview = JSON.parse(r.pending_snapshot).preview;
        if (preview) cardSummary = summarizeCardForContext(preview);
      } catch { /* ignore */ }
    }
    const aText =
      stripTimestampLabels(String(r.assistant_text || "")).slice(0, 1500) +
      (r.status === "drafting" && cardSummary
        ? "\n[These first replies are visible. More are being drafted.]"
        : r.status === "drafting"
          ? "\n[Reply options for this request are still generating in the background. Continue chatting normally. The options are not available to inspect yet.]"
          : r.status === "draft_failed"
            ? "\n[The reply generation for this message failed. The user can retry it.]"
            : "");
    if (r.card_json) {
      try {
        const parsedCard = JSON.parse(r.card_json);
        historyCards.push({ turnId: r.id, card: parsedCard });
        if (!latestHistoryCard) {
          latestHistoryCard = parsedCard;
          latestHistoryCardTurnId = r.id;
        }
        cardSummary = summarizeCardForContext(parsedCard);
      } catch { cardSummary = ""; }
    }
    let parsedQuote: ReplyQuoteWire | undefined = undefined;
    if (r.reply_quote) { try { parsedQuote = JSON.parse(r.reply_quote); } catch { parsedQuote = undefined; } }
    const turnAtt = parseAttachments(r.attachments);
    const turnTimestamp = formatMessageTimestamp(r.created_at, timeRequest);
    const cost = estimateTokens(uText) + estimateTokens(aText) + estimateTokens(cardSummary);
    if (budget - cost < 0) break;
    budget -= cost;
    if (uText || turnAtt.length > 0) {
      historyForCtx.unshift({ role: "assistant", text: aText || "(reply card)", timestamp: turnTimestamp, cardSummary: cardSummary || undefined });
      historyForCtx.unshift({
        role: "user",
        text: uText || "(screenshots attached)",
        timestamp: turnTimestamp,
        replyQuote: parsedQuote,
        imageKeys: turnAtt,
      });
    }
  }

  let quotedTarget: { ref: ThreadRef; card: any } | null = null;
  if (replyQuote) {
    const hasQuoteMeta = typeof replyQuote.tone === "string" || typeof replyQuote.optionIndex === "number" || typeof replyQuote.bubbleIndex === "number";
    const quoteText = replyQuote.text.trim();
    let quotedTurnId = replyQuote.turnId;
    let quotedCard: any = null;
    if (quotedTurnId) {
      if (ref?.sourceTurnId === quotedTurnId) quotedCard = refCard;
      else {
        const historyMatch = historyCards.find((h) => h.turnId === quotedTurnId);
        if (historyMatch) quotedCard = historyMatch.card;
        else {
          const src = (await db.prepare(`SELECT card_json FROM chat_turns WHERE id=? AND thread_id=? AND uid=? AND status='complete'`).bind(quotedTurnId, threadId, uid).first().catch(() => null)) as any;
          if (src?.card_json) { try { quotedCard = JSON.parse(src.card_json); } catch { quotedCard = null; } }
        }
      }
    }
    if (hasQuoteMeta) {
      if (!quotedTurnId) {
        const textMatch = quoteText
          ? historyCards.map((h) => ({ h, match: matchQuoteToCard(h.card, quoteText) })).find((x) => x.match)
          : undefined;
        if (textMatch) { quotedTurnId = textMatch.h.turnId; quotedCard = textMatch.h.card; }
        else if (latestHistoryCardTurnId) { quotedTurnId = latestHistoryCardTurnId; quotedCard = latestHistoryCard; }
      }
      if (quotedTurnId) {
        quotedTarget = {
          ref: {
            sourceTurnId: quotedTurnId,
            tone: typeof replyQuote.tone === "string" ? replyQuote.tone : undefined,
            optionIndex: typeof replyQuote.optionIndex === "number" ? replyQuote.optionIndex : undefined,
            bubbleIndex: typeof replyQuote.bubbleIndex === "number" ? replyQuote.bubbleIndex : undefined,
          },
          card: quotedCard,
        };
      }
    } else if (quotedTurnId) {
      const match = quoteText && quotedCard ? matchQuoteToCard(quotedCard, quoteText) : null;
      if (match) quotedTarget = { ref: { sourceTurnId: quotedTurnId, ...match }, card: quotedCard };
    } else if (quoteText) {
      for (const h of historyCards) {
        const match = matchQuoteToCard(h.card, quoteText);
        if (match) { quotedTarget = { ref: { sourceTurnId: h.turnId, ...match }, card: h.card }; break; }
      }
    }
  }

  const actionRevisionRef: ThreadRef | undefined =
    action === "refine" &&
    ref?.sourceTurnId &&
    typeof ref.tone !== "string" &&
    typeof ref.optionIndex !== "number" &&
    typeof ref.bubbleIndex !== "number" &&
    quotedTarget &&
    quotedTarget.ref.sourceTurnId === ref.sourceTurnId
      ? { ...ref, tone: quotedTarget.ref.tone, optionIndex: quotedTarget.ref.optionIndex, bubbleIndex: quotedTarget.ref.bubbleIndex }
      : ref;

  const historicalImageKeys = ((olderImages as any)?.results || []).flatMap((row: any) => parseAttachments(row.attachments));
  const threadNote = typeof thread.context_note === "string" ? thread.context_note : "";
  const sentLog: SentLogItem[] = parseSentLog(thread.sent_log);

  const selectedSource = actionRevisionRef && action === "refine" ? resolveRevisionSource(refCard, actionRevisionRef) : null;
  const localEdit = selectedSource && mechanicalRevision(text, selectedSource, actionRevisionRef?.bubbleIndex);
  const collecting = !action && !replyQuote && collectingScreenshots(text, historyChrono.map((row) => row.user_text || ""));
  const MAX_PER_CALL = localEdit || collecting ? 0 : 10;
  const allocatedKeys: string[] = [];
  const pushKey = (k: string) => {
    if (allocatedKeys.length < MAX_PER_CALL && !allocatedKeys.includes(k)) allocatedKeys.push(k);
  };
  if (Array.isArray(savedDraft?.imageKeys)) for (const key of savedDraft.imageKeys) pushKey(key);
  for (const k of attachmentKeys) pushKey(k);
  for (let i = historyForCtx.length - 1; i >= 0 && allocatedKeys.length < MAX_PER_CALL; i--) {
    for (const k of historyForCtx[i].imageKeys || []) pushKey(k);
  }
  for (const key of historicalImageKeys) pushKey(key);

  const { hydratedPartsByKey, unavailable } = await hydrateThreadImages({ env, uid, allocatedKeys });

  const imageParts: ImagePart[] = [];
  for (const h of historyForCtx) {
    if (h.role === "user" && h.imageKeys?.length) {
      for (const k of h.imageKeys) {
        const part = hydratedPartsByKey.get(k);
        if (part) imageParts.push(part);
      }
    }
  }
  for (const k of attachmentKeys) {
    const part = hydratedPartsByKey.get(k);
    if (part && !historyForCtx.some((h) => h.imageKeys?.includes(k))) imageParts.push(part);
  }
  const olderParts = allocatedKeys
    .filter((key) => !attachmentKeys.includes(key) && !historyForCtx.some((h) => h.imageKeys?.includes(key)))
    .map((key) => hydratedPartsByKey.get(key))
    .filter((part): part is ImagePart => Boolean(part));
  imageParts.unshift(...olderParts);
  const currentTurnParts = attachmentKeys.map((k) => hydratedPartsByKey.get(k)).filter((x): x is ImagePart => Boolean(x));

  const corrected = senderCorrection(text);
  const draftVoiceNeeded = needsDraftVoice(text, currentTurnParts.length > 0, Boolean(replyQuote));
  const capabilities = (tools: any[] = []) =>
    CHAT_SI_V1 +
    (draftVoiceNeeded ? `\n\n${SENDABLE_VOICE}` : "") +
    turnCapabilities(
      currentTurnParts.length,
      imageParts.length - currentTurnParts.length,
      unavailable,
      ledgerRevision < 0 ? "unavailable" : userSettings.autoSaveMemory ? "automatic learning enabled" : "explicit saves only",
      tools.map((tool) => tool.function.name),
    ) +
    (corrected ? CORRECTION_GUIDANCE : "");

  const models = pickModels("regular");
  const sessionBase = `rizzbot-chat-${threadId}`;
  const chatCandidates: ModelCandidate[] = [{ model: models.chat.id, effort: models.chat.effort }];

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = async (obj: any) => { try { await writer.write(encoder.encode(JSON.stringify(obj) + "\n")); } catch { /* gone */ } };

  (async () => {
    const turnAbort = new AbortController();
    const onReqAbort = () => turnAbort.abort();
    request.signal?.addEventListener?.("abort", onReqAbort);
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; turnAbort.abort(); }, GENERATION_DEADLINE_MS);
    let backgroundDraft = false;
    const ping = setInterval(() => {
      void send({ type: "ping", ts: Date.now() });
      if (backgroundDraft && !committed) {
        void db.prepare(`SELECT status, attempt FROM chat_turns WHERE id=? AND thread_id=? AND uid=?`).bind(turnId, threadId, uid).first().then((row: any) => {
          if (!row || row.status !== "drafting" || row.attempt !== attemptBase) turnAbort.abort();
        }).catch(() => {});
      }
    }, 10_000);

    let committed = false;
    let assistantText = savedDraft ? String(existingTurn?.assistant_text || "") : "";
    let finalCard: any = null;
    let ledgerPatch: LedgerPatch | null = null;
    let callsMade = 0;
    let turnSources: SearchSourceLink[] = [];
    let failedPersistText: string | null = null;
    let searchStartedAt = 0;
    const searchState = {
      requested: false, dispatched: false, outcome: "none", provider: "none",
      results: 0, lookupMs: 0, stage: "none", answer: "skipped", reason: "",
    };

    const persistFailedTurn = async () => {
      try {
        const persisted = failedPersistText !== null ? failedPersistText : assistantText;
        const sourcesJson = turnSources.length ? JSON.stringify(turnSources) : null;
        await db.prepare(`UPDATE chat_turns SET
          status=CASE WHEN status IN ('pending','drafting') THEN CASE WHEN draft_request IS NOT NULL THEN 'draft_failed' ELSE 'failed' END ELSE status END,
          assistant_text=?, sources_json=?
          WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status IN ('pending','drafting','failed','expired','draft_failed','stopped')`)
          .bind(persisted.slice(0, 8000), sourcesJson, turnId, threadId, uid, attemptBase).run();
      } catch { /* ignore */ }
    };

    try {
      await send({ type: "accepted", turnId, attempt: attemptBase });
      if (allocatedKeys.length > 0) await send({ type: "status", code: "reading" });

      const finishFailed = async (code: string, message: string) => {
        if (timedOut) { code = "timeout"; message = "That reply took too long. Retry to try again."; }
        await persistFailedTurn();
        await send({ type: "error", code, message, sources: turnSources });
      };

      const recordSearchTelemetry = (ok: boolean, totalMs: number) => {
        if (!searchState.requested) return;
        const summary = [
          "requested=1", `dispatched=${searchState.dispatched ? 1 : 0}`, `outcome=${searchState.outcome}`,
          `provider=${searchState.provider || "none"}`, `results=${searchState.results}`, `lookup_ms=${searchState.lookupMs}`,
          `stage=${searchState.stage || "none"}`, `answer=${searchState.answer}`,
          searchState.reason ? `reason=${String(searchState.reason).replace(/[^\w.:-]/g, "_").slice(0, 60)}` : "",
        ].filter(Boolean).join(";").slice(0, 300);
        telemetry(context, db, { endpoint: "web_search", model: searchState.provider || "none", latencyMs: Math.max(0, Math.round(totalMs)), ok, error: summary, uid });
      };

      const synthesizeSearchAnswer = async (baseMessages: any[], dataMessage: string): Promise<{ ok: boolean; code?: string; message?: string }> => {
        const t1 = Date.now();
        searchState.stage = "synthesis";
        try {
          let firstDelta = true;
          let answerStarted = false;
          const answerMessages = assistantText.trim()
            ? [...baseMessages, { role: "assistant", content: assistantText }, { role: "user", content: dataMessage }]
            : [...baseMessages, { role: "assistant", content: "(searching the web - now answer directly)" }, { role: "user", content: dataMessage }];
          const cont = await callConversationalStream({
            verbatim: exactWording(text),
            apiKey,
            sessionTag: `${sessionBase}-search`,
            candidates: chatCandidates,
            system: withTimeContext(capabilities(), timeRequest),
            messages: answerMessages,
            signal: turnAbort.signal,
            onText: async (t) => {
              if (firstDelta) {
                const { emit, started } = formatContinuationStart(assistantText, t);
                if (!started) return;
                firstDelta = false;
                assistantText += emit;
                if (emit.trim()) answerStarted = true;
                await send({ type: "delta", text: emit });
                return;
              }
              assistantText += t;
              if (t.trim()) answerStarted = true;
              await send({ type: "delta", text: t });
            },
          });
          telemetry(context, db, { endpoint: "opencode/thread", model: cont.model, latencyMs: Date.now() - t1, ok: true, uid });
          if (!answerStarted) {
            searchState.answer = "failed"; searchState.reason = "empty_answer";
            recordSearchTelemetry(false, Date.now() - searchStartedAt);
            failedPersistText = "";
            return { ok: false, code: "search_answer_failed", message: "Search worked, but I couldn't finish the answer. Retry to try again." };
          }
          searchState.stage = "done"; searchState.answer = "ok";
          recordSearchTelemetry(true, Date.now() - searchStartedAt);
          return { ok: true };
        } catch {
          if (turnAbort.signal.aborted) {
            searchState.answer = timedOut ? "timeout" : "cancelled";
            recordSearchTelemetry(false, Date.now() - searchStartedAt);
            failedPersistText = "";
            return { ok: false, code: timedOut ? "timeout" : "aborted", message: timedOut ? "That reply took too long. Retry to try again." : "Stopped." };
          }
          searchState.answer = "failed"; searchState.reason = "answer_error";
          recordSearchTelemetry(false, Date.now() - searchStartedAt);
          failedPersistText = "";
          return { ok: false, code: "search_answer_failed", message: "Search worked, but I couldn't finish the answer. Retry to try again." };
        }
      };

      const runSearchTurn = async (args: { query: string; baseMessages: any[] }): Promise<{ ok: boolean; code?: string; message?: string }> => {
        searchState.requested = true; searchState.dispatched = true; searchState.outcome = "pending";
        searchState.provider = "none"; searchState.results = 0; searchState.lookupMs = 0;
        searchState.stage = "lookup"; searchState.answer = "skipped"; searchState.reason = "";
        searchStartedAt = Date.now();
        await send({ type: "status", code: "searching" });
        await send({ type: "sources", sources: [] });
        let outcome: WebSearchOutcome;
        try {
          outcome = await runWebSearch(args.query, {
            apiKey: typeof env?.TAVILY_API_KEY === "string" ? env.TAVILY_API_KEY : undefined,
            groqApiKey: typeof env?.GROQ_API_KEY === "string" ? env.GROQ_API_KEY : undefined,
            maxResults: 5,
            signal: turnAbort.signal,
            deadlineMs: SEARCH_LOOKUP_DEADLINE_MS,
          });
        } catch {
          outcome = { status: "provider_unavailable", provider: "unknown", reason: "internal_error", queryUsed: "", elapsedMs: Date.now() - searchStartedAt };
        }
        searchState.lookupMs = Math.max(0, Date.now() - searchStartedAt);
        if (outcome.status === "cancelled" || turnAbort.signal.aborted) {
          searchState.outcome = "cancelled"; searchState.answer = timedOut ? "timeout" : "cancelled";
          recordSearchTelemetry(false, Date.now() - searchStartedAt);
          failedPersistText = "";
          return { ok: false, code: timedOut ? "timeout" : "aborted", message: timedOut ? "That reply took too long. Retry to try again." : "Stopped." };
        }
        searchState.provider = outcome.provider || "none";
        searchState.outcome = outcome.status;
        if (outcome.status === "provider_unavailable") {
          searchState.reason = outcome.reason || "unavailable";
          recordSearchTelemetry(false, Date.now() - searchStartedAt);
          failedPersistText = "";
          return { ok: false, code: "search_unavailable", message: "Web search is unavailable right now. Try again in a moment." };
        }
        if (outcome.status === "no_matches") {
          turnSources = [];
          await send({ type: "sources", sources: [] });
          return synthesizeSearchAnswer(args.baseMessages, buildSearchNoMatchesMessage(args.query));
        }
        searchState.results = outcome.results.length;
        turnSources = sanitizeSearchSources(outcome.results, 4);
        await send({ type: "sources", sources: turnSources });
        return synthesizeSearchAnswer(args.baseMessages, buildSearchResultsMessage(outcome.queryUsed || args.query, outcome.results));
      };

      const recalling = /^(?:do you|did you|can you still|don['’]?t you) remember\b|^remember (?:when|what|who|where|how|if)\b/i.test(text.trim());
      if (action === "draft" && attachmentKeys.length > currentTurnParts.length) {
        await finishFailed("upstream", "Couldn’t read all the screenshots. Retry to load them again.");
        return;
      }
      if (savedDraft) {
        const { imageKeys, preview: _preview, ...snapshot } = savedDraft;
        await generateDraft({
          ...snapshot, env, apiKey, models, signal: turnAbort.signal,
          imageParts: (imageKeys || []).map((key: string) => hydratedPartsByKey.get(key)).filter(Boolean),
        });
        return;
      }
      if (collecting) {
        assistantText = text.trim() ? "okay, i’ll wait" : "";
        await commitTurn();
        return;
      }
      if (action === "draft" || action === "refine") {
        await send({ type: "status", code: action === "draft" ? "drafting" : "refining" });
        await generateDraft({
          env, apiKey, sessionBase, models, kind: action === "draft" ? "full" : "revision",
          currentText: text, attachmentKeys, ref: actionRevisionRef, refCard, imageParts, styleHints, threadNote, sentLog,
          signal: turnAbort.signal,
          excerpts: historyForCtx.filter((h) => h.role === "user").map((h) => (h.timestamp ? `[Sent: ${h.timestamp}] ${h.text}` : h.text)).slice(-3),
        });
        return;
      }

      const messages = buildConversationalMessages({
        ledger: recalling || EXPLICIT_MEMORY_RE.test(text.trim()) || /\b(?:what do you know|what do you remember|my memories)\b/i.test(text)
          ? ledgerEntries
          : relevantMemories(ledgerEntries, text, [threadNote, ...historyChrono.map((row) => row.user_text || "").filter(Boolean).slice(-3)], threadId),
        threadNote,
        sentLog,
        styleHints,
        history: historyForCtx,
        currentTimestamp: formatMessageTimestamp(existingTurn?.created_at || now, timeRequest),
        currentText: text.trim() ? text : "(screenshots attached — respond to what is visible or ask what they want help with)",
        currentQuote: replyQuote,
      });
      const openAiMessages = withTurnImages(messages, historyForCtx, hydratedPartsByKey, currentTurnParts);
      if (olderParts.length) {
        openAiMessages.unshift({
          role: "user",
          content: [
            { type: "text", text: "Earlier screenshots from this same chat, retained for reference. These precede the recent messages below." },
            ...olderParts.map((part) => ({ type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } })),
          ],
        });
      }
      if (unavailable) openAiMessages.push({ role: "user", content: `[Attachment availability: ${unavailable} screenshot(s) could not be loaded. Explain any missing visual context instead of guessing.]` });
      if (runningDraft) openAiMessages.unshift({ role: "user", content: `[Application status: reply options are still generating for an earlier message. Keep chatting normally. Current request being drafted (data): ${JSON.stringify(runningDraft.user_text).slice(0, 1000)}]` });

      const readBatch = currentTurnParts.length > 1 && !text.trim() && !replyQuote;
      const fastDeepTier = !readBatch
        ? shouldFastPathDeepRead({
            text,
            hasImages: currentTurnParts.length > 0,
            hasQuote: Boolean(replyQuote),
            hasRef: Boolean(ref?.sourceTurnId),
            requestsSearch: requestsWeb(text),
            explicitMemory: EXPLICIT_MEMORY_RE.test(text.trim()),
            wantsDraft: draftVoiceNeeded,
            recalling,
            runningDraft: Boolean(runningDraft),
            corrected,
          })
        : null;

      const activeTools: any[] = [SEARCH_WEB_TOOL, THINK_DEEPER_TOOL, RECORD_FEEDBACK_TOOL];
      if (!recalling && ledgerRevision >= 0) activeTools.push(UPDATE_LEDGER_TOOL);
      if (!runningDraft) activeTools.unshift(DRAFT_REPLIES_TOOL);

      const t0 = Date.now();
      callsMade = 1;
      const directDeep = Boolean(readBatch || fastDeepTier);
      if (fastDeepTier) await send({ type: "status", code: "thinking" });

      const conv = await callConversationalStream({
        verbatim: exactWording(text),
        apiKey,
        sessionTag: sessionBase,
        candidates: readBatch
          ? [thinkModelCandidate("max")]
          : fastDeepTier
            ? [thinkModelCandidate(fastDeepTier)]
            : corrected
              ? [thinkModelCandidate("medium")]
              : chatCandidates,
        system: withTimeContext(
          readBatch
            ? capabilities() + "\nRead the screenshots together in the exact order shown. Give your considered take directly. No tools on this turn. If a key detail is missing, ask only about that."
            : fastDeepTier
              ? capabilities()
              : capabilities(activeTools),
          timeRequest,
        ),
        messages: openAiMessages,
        tools: directDeep ? undefined : activeTools,
        requireSearch: requestsWeb(text),
        signal: turnAbort.signal,
        onText: async (t) => {
          assistantText += t;
          await send({ type: "delta", text: t });
        },
      });
      telemetry(context, db, { endpoint: "opencode/thread", model: conv.model, latencyMs: Date.now() - t0, ok: true, uid });

      const draftCall = conv.toolCalls.find((c) => c.name === "draft_replies");
      const searchCall = conv.toolCalls.find((c) => c.name === "search_web");
      const thinkCall = conv.toolCalls.find((c) => c.name === "think_deeper");
      const ledgerCall = recalling ? undefined : conv.toolCalls.find((c) => c.name === "update_ledger");
      const feedbackCalls = conv.toolCalls.filter((c) => c.name === "record_feedback");

      if (requestsWeb(text) && !searchCall) {
        assistantText = "i couldn’t run that search. try asking with just the public topic.";
        await commitTurn();
        return;
      }
      if (feedbackCalls.length) await persistChatFeedback(db, uid, feedbackCalls.map((c) => c.args));

      if (ledgerCall) {
        const args = ledgerCall.args;
        try {
          ledgerPatch = validateLedgerPatchArgs(args, ledgerEntries);
        } catch (err: any) {
          if (String(err?.message || "").includes("unknown ledger id")) {
            try {
              const existingIds = new Set(ledgerEntries.map((e) => e.id));
              const rawUpserts = Array.isArray(args?.upserts) ? args.upserts : (args && typeof args === "object" && typeof args.text === "string" ? [args] : []);
              const sanitized = {
                upserts: rawUpserts.map((u: any) => {
                  if (u && typeof u === "object" && typeof u.id === "string" && u.id.trim() && !existingIds.has(u.id.trim())) {
                    const { id: _unknownId, ...rest } = u;
                    return rest;
                  }
                  return u;
                }),
                deletes: Array.isArray(args?.deletes)
                  ? args.deletes.filter((d: any) => {
                      const rawId = typeof d === "string" ? d : d && typeof d === "object" ? d.id : "";
                      return typeof rawId === "string" && existingIds.has(rawId.trim().slice(0, 64));
                    })
                  : [],
              };
              ledgerPatch = validateLedgerPatchArgs(sanitized, ledgerEntries);
            } catch { ledgerPatch = null; }
          } else {
            ledgerPatch = null;
          }
        }
      }

      if (!hasLedgerPatchChanges(ledgerPatch) && EXPLICIT_MEMORY_RE.test(text.trim())) {
        try {
          const extracted = await callMemoryExtract({
            apiKey,
            sessionTag: `${sessionBase}-memory`,
            signal: AbortSignal.any([turnAbort.signal, AbortSignal.timeout(4500)]),
            excerpts: [...historyForCtx.filter((h) => h.role === "user").map((h) => h.text).slice(-3), text].filter(Boolean),
            existing: ledgerEntries,
          });
          const validated = validateLedgerPatchArgs(extracted, ledgerEntries);
          if (hasLedgerPatchChanges(validated)) {
            ledgerPatch = validated;
            telemetry(context, db, { endpoint: "opencode/thread-memory-fallback", model: EMBER_MODEL_ID, latencyMs: 0, ok: true, uid });
          }
        } catch { /* ignore */ }
      }

      if (searchCall) {
        const rawQuery = (searchCall.args as any)?.query;
        const query = !searchCall.argsInvalid && typeof rawQuery === "string" && rawQuery.trim() ? rawQuery.trim().slice(0, 400) : "";
        if (query && (/[\w.+-]+@[\w.-]+\.\w+|(?:\d[\s()+.-]*){8,}|https?:\/\/|[\r\n]/i.test(query) ||
            ledgerEntries.some((entry) => entry.text.length > 12 && query.toLowerCase().includes(entry.text.toLowerCase())))) {
          assistantText = "i skipped that search to keep private details out of it. what public topic should i look up?";
          await commitTurn();
          return;
        }
        if (!query) {
          searchState.requested = true; searchState.dispatched = false; searchState.outcome = "invalid_arguments";
          searchState.reason = searchCall.argsInvalid ? "malformed_arguments" : "missing_query";
          searchStartedAt = Date.now();
          recordSearchTelemetry(false, 0);
          failedPersistText = "";
          await finishFailed("search_invalid", "Couldn't run that search. Try again.");
          return;
        }
        callsMade = 2;
        const result = await runSearchTurn({ query, baseMessages: openAiMessages });
        if (!result.ok) {
          await finishFailed(result.code || "upstream", result.message || "Couldn't finish that reply.");
          return;
        }
        if (!assistantText.trim() && !finalCard) {
          await finishFailed("upstream", "Couldn't finish that reply.");
          return;
        }
        await commitTurn();
        return;
      }

      if (draftCall) {
        const scope = (draftCall.args as any)?.scope === "revision" ? "revision" : "full";
        const goal = typeof (draftCall.args as any)?.draft_goal === "string" ? (draftCall.args as any).draft_goal : text.slice(0, 200);
        const relationshipStage = sanitizeRelationshipStage((draftCall.args as any)?.relationship_stage);
        const privateGoal = typeof (draftCall.args as any)?.private_goal === "string" && (draftCall.args as any).private_goal.trim()
          ? (draftCall.args as any).private_goal.trim().slice(0, 500)
          : undefined;
        let effectiveRef: ThreadRef | undefined = ref;
        let effectiveRefCard: any = refCard;
        if (scope === "revision") {
          if (ref?.sourceTurnId) { effectiveRef = ref; effectiveRefCard = refCard; }
          else if (quotedTarget) { effectiveRef = quotedTarget.ref; effectiveRefCard = quotedTarget.card; }
          else if (latestHistoryCardTurnId) { effectiveRef = { sourceTurnId: latestHistoryCardTurnId }; effectiveRefCard = latestHistoryCard; }
        }
        if (scope === "revision" && !effectiveRefCard) {
          callsMade = 2;
          await send({ type: "status", code: "thinking" });
          await runThinkContinuation("line");
          await commitTurn();
          return;
        }
        await send({ type: "status", code: scope === "full" ? "drafting" : "refining" });
        await generateDraft({
          env, apiKey, sessionBase, models, kind: scope,
          currentText: text, attachmentKeys, ref: effectiveRef, refCard: effectiveRefCard, imageParts, styleHints, threadNote, sentLog,
          signal: turnAbort.signal, draftGoal: goal, relationshipStage, privateGoal,
          excerpts: historyForCtx.filter((h) => h.role === "user").map((h) => (h.timestamp ? `[Sent: ${h.timestamp}] ${h.text}` : h.text)).slice(-4),
        });
        return;
      }

      if (thinkCall) {
        let tier: ThinkTier;
        try { tier = validateThinkDeeperArgs(thinkCall.args); } catch {
          await finishFailed("upstream", "Couldn’t finish that reply.");
          return;
        }
        callsMade = 2;
        if (tier === "line" && quotedTarget?.card && !runningDraft) {
          await generateDraft({
            env, apiKey, sessionBase, models, kind: "revision",
            currentText: text, attachmentKeys, ref: quotedTarget.ref, refCard: quotedTarget.card,
            imageParts, styleHints, threadNote, sentLog, signal: turnAbort.signal,
          });
          return;
        }
        await send({ type: "status", code: "thinking" });
        await runThinkContinuation(tier);
        if (!assistantText.trim() && !finalCard) {
          await finishFailed("upstream", "Couldn’t finish that reply.");
          return;
        }
        await commitTurn();
        return;
      }

      async function runThinkContinuation(tier: ThinkTier) {
        const t1 = Date.now();
        try {
          let firstDeeperDelta = true;
          const cont = await callConversationalStream({
            verbatim: exactWording(text),
            apiKey,
            sessionTag: `${sessionBase}-deeper`,
            candidates: [thinkModelCandidate(tier)],
            system: withTimeContext(capabilities(), timeRequest),
            messages: assistantText.trim()
              ? [...openAiMessages, { role: "assistant", content: assistantText }, { role: "user", content: THINK_CONTINUATION }]
              : openAiMessages,
            signal: turnAbort.signal,
            onText: async (t) => {
              if (firstDeeperDelta) {
                const { emit, started } = formatContinuationStart(assistantText, t);
                if (!started) return;
                firstDeeperDelta = false;
                assistantText += emit;
                await send({ type: "delta", text: emit });
                return;
              }
              assistantText += t;
              await send({ type: "delta", text: t });
            },
          });
          telemetry(context, db, { endpoint: "opencode/thread", model: cont.model, latencyMs: Date.now() - t1, ok: true, uid });
        } catch {
          if (!assistantText.trim()) throw new Error("upstream");
        }
      }

      const hasToolCall = Boolean(ledgerCall) || feedbackCalls.length > 0;
      const needsToolContinuation = !finalCard && callsMade < 2 && (!assistantText.trim() || (hasToolCall && isShortToolPreamble(assistantText)));
      if (needsToolContinuation) {
        callsMade = 2;
        const t1 = Date.now();
        let contAdded = false;
        try {
          let firstContDelta = true;
          const contMessages = assistantText.trim()
            ? [...openAiMessages, { role: "assistant", content: assistantText }, { role: "user", content: "[INTERNAL: the memory/feedback tool completed. Now give your actual, direct response to the user in your normal voice — do NOT repeat 'locking that in' or narrate saving again.]" }]
            : [...openAiMessages, { role: "assistant", content: "(noted — now reply directly to the user in your normal voice, acknowledging naturally if you saved something or noted their feedback)" }];
          const cont = await callConversationalStream({
            verbatim: exactWording(text),
            apiKey,
            sessionTag: `${sessionBase}-cont`,
            candidates: chatCandidates,
            system: withTimeContext(capabilities(), timeRequest),
            messages: contMessages,
            signal: turnAbort.signal,
            onText: async (t) => {
              if (firstContDelta) {
                const { emit, started } = formatContinuationStart(assistantText, t);
                if (!started) return;
                firstContDelta = false;
                assistantText += emit;
                if (emit.trim()) contAdded = true;
                await send({ type: "delta", text: emit });
                return;
              }
              assistantText += t;
              if (t.trim()) contAdded = true;
              await send({ type: "delta", text: t });
            },
          });
          telemetry(context, db, { endpoint: "opencode/thread", model: cont.model, latencyMs: Date.now() - t1, ok: true, uid });
        } catch {
          if (!assistantText.trim() || !contAdded) { await finishFailed("upstream", "Couldn’t finish that reply."); return; }
        }
        if (!contAdded) { await finishFailed("upstream", "Couldn’t finish that reply."); return; }
      }

      if (!assistantText.trim() && !finalCard) {
        await finishFailed("upstream", "Couldn’t finish that reply.");
        return;
      }
      await commitTurn();

      async function generateDraft(args: Parameters<typeof runDraft>[0]) {
        if (args.kind === "full") args.sharedReferences = mutualReferences(ledgerEntries, text, threadId);
        if (!savedDraft && args.kind === "full" && latestHistoryCard && !attachmentKeys.length &&
            /\b(?:more|different|another|fresh|other|again)\b/i.test(text)) {
          args.previousChoices = summarizeCardForContext(latestHistoryCard).slice(0, 1600);
        }
        const { env: _env, apiKey: _key, models: _models, signal: _signal, imageParts: _images, ...snapshot } = args;
        const imageKeys = [
          ...allocatedKeys.filter((key) => !attachmentKeys.includes(key) && !historyForCtx.some((h) => h.imageKeys?.includes(key))),
          ...historyForCtx.flatMap((h) => h.imageKeys || []),
          ...attachmentKeys,
        ].filter((key, index, all) => hydratedPartsByKey.has(key) && all.indexOf(key) === index);
        const stored = savedDraft ? { ...savedDraft, preview: undefined } : { ...snapshot, imageKeys };
        const write = await db.prepare(`UPDATE chat_turns SET status='drafting', assistant_text=?, draft_request=? WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status='pending'`)
          .bind(assistantText.slice(0, 8000), JSON.stringify(stored), turnId, threadId, uid, attemptBase).run();
        if (!write.meta?.changes) throw new Error("Draft was cancelled before starting");
        backgroundDraft = true;
        await send({ type: "draft_started", turn: { id: turnId, threadId, assistantText, attachmentsUnavailable: unavailable, status: "drafting", attempt: attemptBase } });

        const draftStart = Date.now();
        const previewAbort = new AbortController();
        let first: ReturnType<typeof previewChoices>;
        const previewEligible = args.kind === "full" && !savedDraft && !unavailable && currentTurnParts.length === 1 && args.imageParts.length >= 1 && args.imageParts.length <= 2;
        if (previewEligible) {
          const userData = buildDraftUserData({
            currentRequest: text.trim() || "What should I text back?",
            draftGoal: args.draftGoal,
            privateGoal: args.privateGoal,
            relationshipStage: args.relationshipStage,
            sharedReferences: args.sharedReferences,
            exchangeExcerpts: (args.excerpts || []).slice(-2),
            styleHints,
            threadNote,
            sentLog,
            screenshotCount: args.imageParts.length,
          });
          void requestModelRawText({
            apiKey, sessionTag: `${sessionBase}-first`, model: EMBER_MODEL_ID, effort: "high",
            system: withTimeContext(FIRST_REPLIES_SI, timeRequest),
            userContent: buildUserContent(userData, args.imageParts), responseFormatJson: true,
            signal: AbortSignal.any([turnAbort.signal, previewAbort.signal, AbortSignal.timeout(8000)]),
          }).then(async (result) => {
            if (previewAbort.signal.aborted || turnAbort.signal.aborted) return;
            first = previewChoices(cleanJsonObject(result.text));
            if (first) {
              telemetry(context, db, { endpoint: "opencode/thread-first", model: result.model, latencyMs: Date.now() - draftStart, ok: true, uid });
              const pending = await db.prepare(`UPDATE chat_turns SET draft_request=? WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status='drafting'`)
                .bind(JSON.stringify({ ...stored, preview: first }), turnId, threadId, uid, attemptBase).run();
              if (pending.meta?.changes && !previewAbort.signal.aborted && !turnAbort.signal.aborted) {
                await send({ type: "draft_preview", card: first });
              }
            }
          }).catch(() => { /* optional preview */ });
        }

        const result = await runDraft(args).finally(() => previewAbort.abort());
        if (first && result.card?.kind === "deck") result.card = mergeChoices(first, result.card);
        if (result.ok) telemetry(context, db, { endpoint: "opencode/thread-draft", model: result.modelUsed || args.models.draftFull.id, latencyMs: Date.now() - draftStart, ok: true, uid });
        if (!result.ok) { await finishFailed(result.code || "upstream", result.message || "Couldn’t finish those options. Try again."); return; }
        if (result.preamble) assistantText = result.preamble;
        finalCard = result.card;
        await commitTurn();
      }

      async function commitTurn() {
        const cardJson = finalCard ? JSON.stringify({ v: 1, ...finalCard }) : null;
        const sourcesJson = turnSources.length ? JSON.stringify(turnSources) : null;
        const nowIso = utcNowIso();
        const persistedText = stripTimestampLabels(assistantText).trim().slice(0, 8000);
        const results = await db.batch([
          db.prepare(`UPDATE chat_turns SET assistant_text=?, card_json=?, sources_json=?, draft_request=NULL, status='complete'
            WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status IN ('pending','drafting')
              AND EXISTS (SELECT 1 FROM chat_threads WHERE id=? AND uid=? AND deleting_at IS NULL)`)
            .bind(persistedText, cardJson, sourcesJson, turnId, threadId, uid, attemptBase, threadId, uid),
          db.prepare(`UPDATE chat_threads SET updated_at=? WHERE id=? AND uid=? AND deleting_at IS NULL
            AND EXISTS (SELECT 1 FROM chat_turns WHERE id=? AND attempt=? AND status='complete')`)
            .bind(nowIso, threadId, uid, turnId, attemptBase),
        ]);
        if (!results[0]?.meta?.changes) {
          await persistFailedTurn();
          await send({ type: "error", code: "conflict", message: "Couldn’t send your message. Try again." });
          return;
        }
        committed = true;

        const explicitMemoryRequest = !action && EXPLICIT_MEMORY_RE.test(text.trim());
        let memoryNotice: string | undefined;
        if (ledgerRevision < 0 && (explicitMemoryRequest || hasLedgerPatchChanges(ledgerPatch))) {
          memoryNotice = "Memory couldn’t load. Try saving again.";
        } else if (hasLedgerPatchChanges(ledgerPatch)) {
          const applied = applyLedgerPatch(ledgerEntries, ledgerPatch, { now: nowIso, threadId, turnId });
          if (applied.full) {
            memoryNotice = "Memory is full. Remove an entry in Settings → Memory to save more.";
          } else if (applied.changed) {
            try {
              const memoryWrite = await db
                .prepare(`INSERT INTO chat_ledgers (uid, entries_json, revision, updated_at) VALUES (?, ?, ?, ?)
                  ON CONFLICT(uid) DO UPDATE SET entries_json=excluded.entries_json, revision=excluded.revision, updated_at=excluded.updated_at WHERE chat_ledgers.revision=?`)
                .bind(uid, JSON.stringify(applied.entries), ledgerRevision + 1, nowIso, ledgerRevision)
                .run();
              if (!memoryWrite.meta?.changes) memoryNotice = "Memory changed while you were chatting. Review it in Settings → Memory before saving this fact.";
            } catch { memoryNotice = "Your reply is ready, but memory could not be saved. You can add it in Settings → Memory."; }
          }
        } else if (explicitMemoryRequest) {
          memoryNotice = "Your reply is ready, but memory could not be updated. You can manage it in Settings → Memory.";
        }

        await send({
          type: "done",
          turn: {
            memoryNotice,
            id: turnId, threadId, userText: text, attachments: attachmentKeys,
            attachmentsUnavailable: unavailable,
            ref: ref && ref.sourceTurnId ? ref : undefined,
            replyQuote: replyQuote || undefined,
            assistantText: persistedText, card: finalCard || undefined, status: "complete", attempt: attemptBase,
            ...(action ? { action } : {}),
            ...(turnSources.length ? { sources: turnSources } : {}),
          },
        });

        // Background autonomous memory maintenance (people profiles + outcomes)
        if (ledgerRevision >= 0 && !collecting && !corrected && !requestsWeb(text) && !recalling && !action && !finalCard && !explicitMemoryRequest && !searchState.requested && userSettings.autoSaveMemory && !hasLedgerPatchChanges(ledgerPatch) && text.trim().length >= 2) {
          const bgJob = maybeExtractBackgroundMemory({
            apiKey, db, uid, threadId, turnId,
            priorAssistantText: String(historyChrono.at(-1)?.assistant_text || "").slice(0, 300),
            userText: text.slice(0, 1200),
            assistantText: persistedText.slice(0, 600),
            recentSent: sentLog.slice(-3).map((s) => s.text),
          }).catch(() => {});
          if (typeof context?.waitUntil === "function") context.waitUntil(bgJob);
        }

        // Integrated passive voice learning from natural chats (runs quietly every 4th user turn)
        const userTurnsCount = historyChrono.length + 1;
        if (userSettings.autoLearnVoice && !action && !collecting && text.trim().length >= 8 && userTurnsCount % 4 === 0) {
          const recentUserMsgs = [
            ...historyChrono.slice(-7).map((r: any) => String(r.user_text || "")),
            text,
          ].filter(Boolean);
          const voiceJob = learnVoiceFromChatMessages({ db, uid, apiKey, messages: recentUserMsgs }).catch(() => {});
          if (typeof context?.waitUntil === "function") context.waitUntil(voiceJob);
        }

        if (!collecting && !localEdit && !turnAbort.signal.aborted && (text.trim() || persistedText || finalCard)) {
          const updatedTitle = await maybeAutoTitleThread({
            apiKey, db, uid, threadId, thread, historyChrono, text,
            assistantText: persistedText || (finalCard ? summarizeCardForContext(finalCard).slice(0, 260) : ""),
            signal: turnAbort.signal,
          });
          if (updatedTitle) await send({ type: "title", threadId, title: updatedTitle });
        }
      }
    } catch (e: any) {
      if (committed) return;
      const msg = String(e?.message || "upstream");
      if (turnAbort.signal.aborted) {
        await persistFailedTurn();
        await send({ type: "error", code: timedOut ? "timeout" : "aborted", message: timedOut ? "That reply took too long. Retry to try again." : "Stopped.", sources: turnSources });
      } else if (/HTTP (402|429)\b/.test(msg) || msg.toLowerCase().includes("allowance") || msg.toLowerCase().includes("quota")) {
        telemetry(context, db, { endpoint: "opencode/thread", model: models.chat.id, latencyMs: 0, ok: false, error: msg.slice(0, 300), uid });
        await persistFailedTurn();
        await send({ type: "error", code: "allowance", message: "Chat is at its usage limit. Try again later.", sources: turnSources });
      } else {
        telemetry(context, db, { endpoint: "opencode/thread", model: models.chat.id, latencyMs: 0, ok: false, error: msg.slice(0, 300), uid });
        await persistFailedTurn();
        await send({ type: "error", code: "upstream", message: "Couldn't finish that reply.", sources: turnSources });
      }
    } finally {
      request.signal?.removeEventListener?.("abort", onReqAbort);
      clearTimeout(deadline);
      clearInterval(ping);
      try { await writer.close(); } catch { /* ignore */ }
    }
  })();

  return new Response(readable, { status: 200, headers: cors });

  async function runDraft(args: {
    env: any; apiKey: string; sessionBase: string; models: ReturnType<typeof pickModels>;
    kind: "full" | "revision"; currentText: string; attachmentKeys: string[];
    ref?: ThreadRef; refCard?: any; imageParts: ImagePart[];
    styleHints: string; threadNote: string; sentLog?: SentLogItem[]; draftGoal?: string; signal: AbortSignal;
    sharedReferences?: string[]; previousChoices?: string;
    relationshipStage?: string; privateGoal?: string; excerpts?: string[];
  }): Promise<{ ok: boolean; card?: any; preamble?: string; code?: string; message?: string; modelUsed?: string }> {
    const startedAt = Date.now();
    try {
      if (args.kind === "revision") {
        if (!args.ref?.sourceTurnId || !args.refCard) return { ok: false, code: "invalid_input", message: "That reply is no longer available." };
        const src = resolveRevisionSource(args.refCard, args.ref);
        if (!src || !src.optionText) return { ok: false, code: "invalid_input", message: "That reply is no longer available." };
        const fast = mechanicalRevision(args.currentText, src, args.ref.bubbleIndex);
        if (fast) {
          return {
            ok: true, modelUsed: "local",
            card: {
              kind: "revision", sourceTurnId: args.ref.sourceTurnId, sourceTone: args.ref.tone,
              sourceOptionIndex: args.ref.optionIndex ?? 0, sourceBubbleIndex: args.ref.bubbleIndex, variations: fast,
            },
          };
        }
        const userData = buildRevisionUserData({
          currentRequest: args.currentText.trim() || (args.draftGoal || "Revise this reply"),
          draftGoal: args.draftGoal,
          sourceOptionText: src.optionText,
          sourceTone: args.ref.tone,
          sourceBubbleText: src.bubbleText,
          styleHints: args.styleHints,
        });
        const { json: raw, modelUsed } = await callDraftJson({
          apiKey: args.apiKey, sessionTag: `${args.sessionBase}-draft`,
          candidates: [{ model: args.models.draftRev.id, effort: args.models.draftRev.effort }],
          system: withTimeContext(getSystemFor("revision"), timeRequest), userData, imageParts: args.imageParts, signal: args.signal, validate: validateRevisionCard,
        });
        validateRevisionCard(raw);
        return {
          ok: true, modelUsed,
          card: {
            kind: "revision" as const,
            sourceTurnId: args.ref.sourceTurnId,
            sourceTone: args.ref.tone,
            sourceOptionIndex: args.ref.optionIndex ?? 0,
            sourceBubbleIndex: typeof args.ref.bubbleIndex === "number" ? args.ref.bubbleIndex : undefined,
            variations: finalizeRevisionVariations((raw as any).variations, src, args.ref.bubbleIndex),
          },
        };
      }

      const excerpts = (args.excerpts || []).map((s) => s.trim()).filter(Boolean).slice(-4);
      const userData = buildDraftUserData({
        currentRequest: args.currentText.trim() || "What should I text back?",
        draftGoal: args.draftGoal,
        privateGoal: args.privateGoal,
        relationshipStage: args.relationshipStage,
        threadNote: args.threadNote || undefined,
        sentLog: args.sentLog,
        sharedReferences: args.sharedReferences,
        exchangeExcerpts: excerpts,
        previousChoices: args.previousChoices,
        styleHints: args.styleHints,
        screenshotCount: args.imageParts.length,
      });
      const { json: raw, modelUsed } = await callDraftJson({
        apiKey: args.apiKey, sessionTag: `${args.sessionBase}-draft`,
        candidates: deckCandidates(args.models.draftFull),
        system: withTimeContext(getSystemFor("deck"), timeRequest), userData, imageParts: args.imageParts, signal: args.signal, validate: parseReplyChoices,
      });
      const card = parseReplyChoices(raw);
      return "pause" in card ? { ok: true, preamble: card.pause, modelUsed } : { ok: true, card, modelUsed };
    } catch (e: any) {
      const msg = String(e?.message || "draft failed");
      telemetry(context, db, { endpoint: "opencode/thread-draft", model: args.kind === "revision" ? args.models.draftRev.id : args.models.draftFull.id, latencyMs: Date.now() - startedAt, ok: false, error: msg.slice(0, 300), uid });
      if (/HTTP (402|429)\b/.test(msg) || msg.toLowerCase().includes("quota") || msg.toLowerCase().includes("allowance")) {
        return { ok: false, code: "allowance", message: "Chat is at its usage limit. Try again later." };
      }
      return { ok: false, code: "upstream", message: "Couldn’t finish that reply." };
    }
  }
}

export const onRequestPost = onRequest;
