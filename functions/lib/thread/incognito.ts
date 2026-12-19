import { DEEPSEEK_MODEL_ID } from "../chatModels";
import { CHAT_SI_V1, SENDABLE_VOICE } from "../chatPrompts";
import { CHAT_TURN_TIMEOUT_MS } from "../chatTiming";
import { parseReplyChoices } from "../replyChoices";
import { telemetry } from "../telemetry";
import { formatMessageTimestamp, stripTimestampLabels, withTimeContext } from "../timeContext";
import {
  CORRECTION_GUIDANCE,
  collectingScreenshots,
  needsDraftVoice,
  relevantMemories,
  senderCorrection,
  turnCapabilities,
} from "../turnIntent";
import {
  DRAFT_REPLIES_TOOL,
  THINK_DEEPER_TOOL,
  buildConversationalMessages,
  buildDraftUserData,
  buildRevisionUserData,
  finalizeRevisionVariations,
  formatContinuationStart,
  getSystemFor,
  mechanicalRevision,
  resolveRevisionSource,
  sanitizeRelationshipStage,
  summarizeCardForContext,
  validateRevisionCard,
  type ReplyQuoteWire,
} from "../chatEngine";
import { INCOGNITO_SEARCH_ADDENDUM, THINK_CONTINUATION, errJson, matchQuoteToCard } from "./helpers";
import { inlineImagesToParts } from "./media";
import { loadLedger, loadStyleHints } from "./memory";
import { callConversationalStream, callDraftJson, exactWording, pickModels, type ThreadRef } from "./models";

const MAX_TEXT = 12_000;
const GENERATION_DEADLINE_MS = CHAT_TURN_TIMEOUT_MS;

export async function handleIncognito(args: {
  context: any;
  db: any;
  env: any;
  request: Request;
  timeRequest: { headers: Headers; cf?: any };
  apiKey: string;
  uid: string;
  body: any;
  cors: Record<string, string>;
  corsBase: Record<string, string>;
}) {
  const { context, db, request, timeRequest, apiKey: key, uid: incUid, body: b, cors: ndCors, corsBase: jsonCors } = args;
  if (b?.ledger || (b?.tools && b.tools.length)) {
    return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...jsonCors, "Content-Type": "application/json" });
  }
  const text = typeof b?.text === "string" ? b.text : "";
  if (!text.trim() && (!Array.isArray(b?.images) || b.images.length === 0)) {
    return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...jsonCors, "Content-Type": "application/json" });
  }
  if (text.length > MAX_TEXT) {
    return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...jsonCors, "Content-Type": "application/json" });
  }

  const rawIncQuote = b?.replyQuote;
  const incReplyQuote: ReplyQuoteWire | undefined =
    rawIncQuote && typeof rawIncQuote === "object" && typeof rawIncQuote.text === "string" && rawIncQuote.text.trim()
      ? {
          author: typeof rawIncQuote.author === "string" ? rawIncQuote.author.trim().slice(0, 40) : "Message",
          text: rawIncQuote.text.trim().slice(0, 500),
          turnId: typeof rawIncQuote.turnId === "string" ? rawIncQuote.turnId.slice(0, 128) : undefined,
          tone: typeof rawIncQuote.tone === "string" ? rawIncQuote.tone.slice(0, 32) : undefined,
          optionIndex: typeof rawIncQuote.optionIndex === "number" ? rawIncQuote.optionIndex : undefined,
          bubbleIndex: typeof rawIncQuote.bubbleIndex === "number" ? rawIncQuote.bubbleIndex : undefined,
        }
      : undefined;

  const prior = Array.isArray(b?.priorTurns)
    ? (b.priorTurns as any[])
        .filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.text === "string")
        .slice(-10)
        .map((t) => ({
          role: t.role as "user" | "assistant",
          text: String(t.text).slice(0, 1500),
          ...(typeof t.createdAt === "string" && t.createdAt.trim() ? { createdAt: t.createdAt.slice(0, 40) } : {}),
          ...(typeof t.cardSummary === "string" && t.cardSummary.trim() ? { cardSummary: t.cardSummary.slice(0, 1800) } : {}),
          ...(t.replyQuote && typeof t.replyQuote === "object" && typeof t.replyQuote.text === "string"
            ? { replyQuote: { author: String(t.replyQuote.author || "Message").slice(0, 40), text: String(t.replyQuote.text).slice(0, 400) } }
            : {}),
        }))
    : [];

  const { parts } = inlineImagesToParts(b?.images);
  const incRefCard = b?.ref && typeof b.ref === "object" && b.ref.card && typeof b.ref.card === "object" ? b.ref.card : undefined;
  const refCardText = incRefCard ? summarizeCardForContext(incRefCard).slice(0, 1800) : "";

  const [{ entries }, styleHints] = await Promise.all([
    loadLedger(db, incUid),
    loadStyleHints(db, incUid).catch(() => ""),
  ]);
  const models = pickModels("incognito");
  const incSessionTag = typeof b?.sessionId === "string" && b.sessionId ? `rizzbot-chat-${b.sessionId}` : `rizzbot-chat-inc-${Date.now()}`;
  const priorHistory = prior.map((t) => {
    const timestamp = formatMessageTimestamp(t.createdAt, timeRequest);
    return {
      role: t.role,
      text: t.text,
      ...(timestamp ? { timestamp } : {}),
      ...(t.cardSummary ? { cardSummary: t.cardSummary } : {}),
      ...(t.replyQuote ? { replyQuote: t.replyQuote } : {}),
    };
  });

  const messages = buildConversationalMessages({
    ledger: relevantMemories(entries, text, prior.filter((p) => p.role === "user").map((p) => p.text)),
    threadNote: "",
    styleHints,
    history: [...priorHistory, ...(refCardText ? [{ role: "assistant" as const, text: refCardText }] : [])],
    currentText:
      (text.trim() ? text : "(screenshots attached — respond to what is visible or ask what they want help with)") +
      (b?.draftInProgress ? "\n[Application status: earlier reply options are generating in the background. Continue the conversation normally.]" : ""),
    currentTimestamp: formatMessageTimestamp(new Date().toISOString(), timeRequest),
    currentQuote: incReplyQuote,
  });

  const openAiMessages = (() => {
    if (!parts.length) return messages.map((m) => ({ role: m.role, content: m.content }));
    const out = messages.map((m) => ({ role: m.role, content: m.content as any }));
    const idx = out.map((m) => m.role).lastIndexOf("user");
    const toDataUrl = (mime: string, d: string) => (d.startsWith("data:") ? d : `data:${mime};base64,${d}`);
    const content: any[] = [];
    if (parts.length > 1) {
      parts.forEach((p, i) => {
        content.push({ type: "text", text: `Image ${i + 1} of ${parts.length}:` });
        content.push({ type: "image_url", image_url: { url: toDataUrl(p.mimeType, p.data) } });
      });
    } else {
      content.push({ type: "image_url", image_url: { url: toDataUrl(parts[0].mimeType, parts[0].data) } });
    }
    content.push({ type: "text", text: out[idx]?.content || "" });
    if (idx >= 0) out[idx] = { role: "user", content };
    return out;
  })();

  const resolveIncRevisionRef = (card: any, rawRef: any): ThreadRef => {
    const explicit = rawRef && typeof rawRef === "object"
      ? {
          sourceTurnId: typeof rawRef.sourceTurnId === "string" && rawRef.sourceTurnId ? rawRef.sourceTurnId : undefined,
          tone: typeof rawRef.tone === "string" && rawRef.tone ? rawRef.tone : undefined,
          optionIndex: typeof rawRef.optionIndex === "number" ? rawRef.optionIndex : undefined,
          bubbleIndex: typeof rawRef.bubbleIndex === "number" ? rawRef.bubbleIndex : undefined,
        }
      : {};
    let quoteTarget: ThreadRef | undefined;
    if (incReplyQuote) {
      const hasMeta = typeof incReplyQuote.tone === "string" || typeof incReplyQuote.optionIndex === "number" || typeof incReplyQuote.bubbleIndex === "number";
      if (hasMeta) {
        quoteTarget = {
          sourceTurnId: incReplyQuote.turnId,
          tone: typeof incReplyQuote.tone === "string" ? incReplyQuote.tone : undefined,
          optionIndex: typeof incReplyQuote.optionIndex === "number" ? incReplyQuote.optionIndex : undefined,
          bubbleIndex: typeof incReplyQuote.bubbleIndex === "number" ? incReplyQuote.bubbleIndex : undefined,
        };
      } else if (card) {
        const match = matchQuoteToCard(card, incReplyQuote.text);
        quoteTarget = match
          ? { sourceTurnId: incReplyQuote.turnId, ...match }
          : (incReplyQuote.turnId ? { sourceTurnId: incReplyQuote.turnId } : undefined);
      } else if (incReplyQuote.turnId) {
        quoteTarget = { sourceTurnId: incReplyQuote.turnId };
      }
    }
    const explicitHasTarget = Boolean(explicit.sourceTurnId || explicit.tone || typeof explicit.optionIndex === "number" || typeof explicit.bubbleIndex === "number");
    const quoteApplies = Boolean(quoteTarget && (!explicit.sourceTurnId || !quoteTarget.sourceTurnId || explicit.sourceTurnId === quoteTarget.sourceTurnId));
    if (explicitHasTarget) {
      return {
        sourceTurnId: explicit.sourceTurnId ?? (quoteApplies ? quoteTarget?.sourceTurnId : undefined),
        tone: explicit.tone ?? (quoteApplies ? quoteTarget?.tone : undefined),
        optionIndex: typeof explicit.optionIndex === "number" ? explicit.optionIndex : (quoteApplies ? quoteTarget?.optionIndex : undefined),
        bubbleIndex: typeof explicit.bubbleIndex === "number" ? explicit.bubbleIndex : (quoteApplies ? quoteTarget?.bubbleIndex : undefined),
      };
    }
    if (quoteApplies && quoteTarget) {
      return {
        sourceTurnId: quoteTarget.sourceTurnId ?? explicit.sourceTurnId,
        tone: quoteTarget.tone,
        optionIndex: quoteTarget.optionIndex,
        bubbleIndex: quoteTarget.bubbleIndex,
      };
    }
    return {
      sourceTurnId: explicit.sourceTurnId,
      tone: explicit.tone,
      optionIndex: explicit.optionIndex,
      bubbleIndex: explicit.bubbleIndex,
    };
  };

  const runIncRevision = async (card: any, refObj: ThreadRef, sig: AbortSignal, goal?: string) => {
    const targetRef: ThreadRef = {
      sourceTurnId: refObj.sourceTurnId,
      tone: refObj.tone,
      optionIndex: typeof refObj.optionIndex === "number" ? refObj.optionIndex : 0,
      bubbleIndex: refObj.bubbleIndex,
    };
    const src = resolveRevisionSource(card, { tone: targetRef.tone, optionIndex: targetRef.optionIndex, bubbleIndex: targetRef.bubbleIndex });
    const sourceOptionText = src?.optionText;
    const fast = src && mechanicalRevision(text, src, targetRef.bubbleIndex);
    if (fast) {
      return {
        kind: "revision",
        sourceTurnId: targetRef.sourceTurnId,
        sourceTone: targetRef.tone,
        sourceOptionIndex: targetRef.optionIndex,
        sourceBubbleIndex: targetRef.bubbleIndex,
        variations: fast,
      };
    }
    if (!sourceOptionText) throw new Error("missing_source");
    const userData = buildRevisionUserData({
      currentRequest: text.trim() || goal || "Revise this reply",
      draftGoal: goal,
      sourceOptionText,
      sourceTone: targetRef.tone,
      sourceBubbleText: src?.bubbleText,
      styleHints,
    });
    const { json: raw } = await callDraftJson({
      apiKey: key,
      sessionTag: `${incSessionTag}-draft`,
      candidates: [{ model: models.draftRev.id, effort: models.draftRev.effort }],
      system: withTimeContext(getSystemFor("revision"), timeRequest),
      userData,
      imageParts: parts,
      signal: sig,
      validate: validateRevisionCard,
    });
    validateRevisionCard(raw);
    return {
      kind: "revision",
      sourceTurnId: targetRef.sourceTurnId,
      sourceTone: targetRef.tone,
      sourceOptionIndex: targetRef.optionIndex ?? 0,
      sourceBubbleIndex: targetRef.bubbleIndex,
      variations: finalizeRevisionVariations((raw as any).variations, src, targetRef.bubbleIndex),
    };
  };

  const incTurnId = typeof b?.turnId === "string" && b.turnId ? b.turnId : `inc-${crypto.randomUUID()}`;
  const currentCount = Number.isInteger(b?.currentImageCount) ? Math.min(parts.length, Math.max(0, b.currentImageCount)) : parts.length;
  const incTools = b?.draftInProgress ? [THINK_DEEPER_TOOL] : [DRAFT_REPLIES_TOOL, THINK_DEEPER_TOOL];
  const draftVoiceBlock = needsDraftVoice(text, parts.length > 0, Boolean(incReplyQuote)) ? `\n\n${SENDABLE_VOICE}` : "";
  const incSystem = (tools: typeof incTools = []) =>
    CHAT_SI_V1 +
    draftVoiceBlock +
    INCOGNITO_SEARCH_ADDENDUM +
    (senderCorrection(text) ? CORRECTION_GUIDANCE : "") +
    turnCapabilities(currentCount, parts.length - currentCount, 0, "read only, no learning or saving", tools.map((tool) => tool.function.name));

  const actionInc = b?.action === "draft" || b?.action === "refine" ? b.action : undefined;
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = async (o: any) => { try { await writer.write(encoder.encode(JSON.stringify(o) + "\n")); } catch { /* gone */ } };

  (async () => {
    const turnAbort = new AbortController();
    const onReqAbort = () => turnAbort.abort();
    request.signal?.addEventListener?.("abort", onReqAbort);
    let incTimedOut = false;
    const killer = setTimeout(() => { incTimedOut = true; turnAbort.abort(); }, GENERATION_DEADLINE_MS);
    const ping = setInterval(() => { void send({ type: "ping", ts: Date.now() }); }, 10_000);
    let full = "";
    const runIncDraft = async <T,>(generate: () => Promise<T>): Promise<T> => {
      await send({ type: "draft_started", turn: { id: incTurnId, assistantText: stripTimestampLabels(full), status: "drafting" } });
      return generate();
    };

    try {
      await send({ type: "accepted", turnId: incTurnId, incognito: true });
      if (!actionInc && !incReplyQuote && collectingScreenshots(text, prior.filter((p) => p.role === "user").map((p) => p.text))) {
        await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, assistantText: text.trim() ? "okay, i’ll wait" : "", status: "complete" } });
        return;
      }
      if (actionInc === "draft" || actionInc === "refine") {
        await send({ type: "status", code: actionInc === "draft" ? "drafting" : "refining" });
        if (actionInc === "refine") {
          let revCard: any;
          try {
            const refObj = resolveIncRevisionRef(incRefCard, b?.ref);
            revCard = await runIncDraft(() => runIncRevision(incRefCard, refObj, turnAbort.signal));
          } catch (err: any) {
            if (err?.message === "missing_source") {
              await send({ type: "error", code: "invalid_input", message: "That reply is no longer available." });
              return;
            }
            throw err;
          }
          await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: stripTimestampLabels(full), card: revCard, status: "complete" } });
          return;
        }
        const priorUserExcerpts = prior
          .filter((p) => p.role === "user")
          .map((p) => {
            const timestamp = formatMessageTimestamp(p.createdAt, timeRequest);
            const t = p.text.trim();
            return timestamp ? `[Sent: ${timestamp}] ${t}` : t;
          })
          .filter(Boolean)
          .slice(-4);
        const userData = buildDraftUserData({ currentRequest: text.trim() || "What should I text back?", exchangeExcerpts: priorUserExcerpts, styleHints, screenshotCount: parts.length });
        const { json: raw } = await runIncDraft(() =>
          callDraftJson({
            apiKey: key,
            sessionTag: `${incSessionTag}-draft`,
            candidates: [{ model: models.draftFull.id, effort: models.draftFull.effort }],
            system: withTimeContext(getSystemFor("deck"), timeRequest),
            userData,
            imageParts: parts,
            signal: turnAbort.signal,
            validate: parseReplyChoices,
          }),
        );
        const card = parseReplyChoices(raw);
        await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: "pause" in card ? card.pause : stripTimestampLabels(full), card: "pause" in card ? undefined : card, status: "complete" } });
        return;
      }

      const t0 = Date.now();
      const conv = await callConversationalStream({
        verbatim: exactWording(text),
        apiKey: key,
        sessionTag: incSessionTag,
        candidates: [{ model: models.chat.id, effort: models.chat.effort }],
        system: withTimeContext(incSystem(incTools), timeRequest),
        messages: openAiMessages,
        tools: incTools,
        signal: turnAbort.signal,
        onText: async (t) => { full += t; await send({ type: "delta", text: t }); },
      });
      telemetry(context, db, { endpoint: "opencode/thread", model: conv.model, latencyMs: Date.now() - t0, ok: true, uid: incUid });

      const draftCall = conv.toolCalls.find((c) => c.name === "draft_replies");
      const incThinkCall = conv.toolCalls.find((c) => c.name === "think_deeper");

      if (draftCall) {
        const scope = (draftCall.args as any)?.scope === "revision" ? "revision" : "full";
        const goal = typeof (draftCall.args as any)?.draft_goal === "string" ? (draftCall.args as any).draft_goal : undefined;
        const relationshipStage = sanitizeRelationshipStage((draftCall.args as any)?.relationship_stage);
        const privateGoal = typeof (draftCall.args as any)?.private_goal === "string" && (draftCall.args as any).private_goal.trim()
          ? (draftCall.args as any).private_goal.trim().slice(0, 500)
          : undefined;
        await send({ type: "status", code: scope === "revision" ? "refining" : "drafting" });
        if (scope === "revision" && incRefCard) {
          const refObj = resolveIncRevisionRef(incRefCard, b?.ref);
          const revCard = await runIncDraft(() => runIncRevision(incRefCard, refObj, turnAbort.signal, goal));
          await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: stripTimestampLabels(full), card: revCard, status: "complete" } });
          return;
        }
        const priorUserExcerpts = prior
          .filter((p) => p.role === "user")
          .map((p) => {
            const timestamp = formatMessageTimestamp(p.createdAt, timeRequest);
            const t = p.text.trim();
            return timestamp ? `[Sent: ${timestamp}] ${t}` : t;
          })
          .filter(Boolean)
          .slice(-4);
        const userData = buildDraftUserData({
          currentRequest: text.trim() || "What should I text back?",
          draftGoal: goal,
          privateGoal,
          relationshipStage,
          exchangeExcerpts: priorUserExcerpts,
          previousChoices: /\b(?:more|different|another|fresh|other|again)\b/i.test(text)
            ? prior.slice().reverse().find((turn) => turn.cardSummary)?.cardSummary
            : undefined,
          styleHints,
          screenshotCount: parts.length,
        });
        const { json: raw } = await runIncDraft(() =>
          callDraftJson({
            apiKey: key,
            sessionTag: `${incSessionTag}-draft`,
            candidates: [{ model: models.draftFull.id, effort: models.draftFull.effort }],
            system: withTimeContext(getSystemFor("deck"), timeRequest),
            userData,
            imageParts: parts,
            signal: turnAbort.signal,
            validate: parseReplyChoices,
          }),
        );
        const card = parseReplyChoices(raw);
        await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: "pause" in card ? card.pause : stripTimestampLabels(full), card: "pause" in card ? undefined : card, status: "complete" } });
        return;
      }

      if (incThinkCall) {
        await send({ type: "status", code: "thinking" });
        let firstDeeperDelta = true;
        await callConversationalStream({
          verbatim: exactWording(text),
          apiKey: key,
          sessionTag: `${incSessionTag}-deeper`,
          candidates: [{ model: DEEPSEEK_MODEL_ID, effort: "high" }],
          system: withTimeContext(incSystem(), timeRequest),
          messages: full.trim()
            ? [...openAiMessages, { role: "assistant", content: full }, { role: "user", content: THINK_CONTINUATION }]
            : [...openAiMessages, { role: "assistant", content: "(thinking it through — now answer directly)" }],
          signal: turnAbort.signal,
          onText: async (t) => {
            if (firstDeeperDelta) {
              const { emit, started } = formatContinuationStart(full, t);
              if (!started) return;
              firstDeeperDelta = false;
              full += emit;
              await send({ type: "delta", text: emit });
              return;
            }
            full += t;
            await send({ type: "delta", text: t });
          },
        });
      }

      await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: stripTimestampLabels(full), status: "complete" } });
    } catch (e: any) {
      const msg = String(e?.message || "");
      if (turnAbort.signal.aborted) {
        await send(
          incTimedOut
            ? { type: "error", code: "timeout", message: "That reply took too long. Retry to try again." }
            : { type: "error", code: "aborted", message: "Stopped." },
        );
      } else if (/HTTP (402|429)\b/.test(msg) || msg.toLowerCase().includes("quota") || msg.toLowerCase().includes("allowance")) {
        await send({ type: "error", code: "allowance", message: "Chat is at its usage limit. Try again later." });
      } else {
        await send({ type: "error", code: "upstream", message: "Couldn't finish that reply." });
      }
    } finally {
      request.signal?.removeEventListener?.("abort", onReqAbort);
      clearTimeout(killer);
      clearInterval(ping);
      try { await writer.close(); } catch { /* ignore */ }
    }
  })();

  return new Response(readable, { status: 200, headers: ndCors });
}
