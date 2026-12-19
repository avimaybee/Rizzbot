import { corsHeadersFor } from "../../../lib/cors";
import { stripTimestampLabels } from "../../../lib/timeContext";
import { appendSentLog, parseSentLog } from "../../../lib/chatEngine";
import {
  checkChatAllowlist,
  deleteChatMedia,
  ensureChatSchema,
  expireStalePending,
  notFound,
  parseAttachments,
  resolveChatDb,
  trimTitle,
  utcNowIso,
} from "../../../lib/chatStore";

function threadIdFromUrl(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.findIndex((p) => p === "threads");
    if (idx >= 0 && parts[idx + 1]) return decodeURIComponent(parts[idx + 1]);
  } catch { /* ignore */ }
  return "";
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const cors = { ...corsHeadersFor(request), "Content-Type": "application/json" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  const uid = data?.user?.uid as string | undefined;
  if (!uid) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: cors });
  if (!checkChatAllowlist(env, uid)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 403, headers: cors });
  }
  const db = resolveChatDb(env);
  if (!db) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  await ensureChatSchema(db);

  const threadId = threadIdFromUrl(request.url);
  if (!threadId) return notFound();

  const thread = (await db.prepare(`SELECT id, title, context_note, sent_log, deleting_at, created_at, updated_at FROM chat_threads WHERE id=? AND uid=?`).bind(threadId, uid).first().catch(() => null)) as any;
  if (!thread) {
    return new Response(JSON.stringify({ error: "not_found", message: "This chat isn’t available." }), { status: 404, headers: cors });
  }
  const threadWire = {
    id: thread.id,
    title: thread.title,
    context_note: thread.context_note || "",
    sentLog: parseSentLog(thread.sent_log),
    deleting_at: thread.deleting_at,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
  };

  if (request.method === "GET") {
    const url = new URL(request.url);
    const exactTurnId = url.searchParams.get("turnId") || "";
    const cursor = url.searchParams.get("cursor") || "";
    await expireStalePending(db, threadId, Date.now()).catch(() => {});
    if (exactTurnId) {
      const turn = await db.prepare(`SELECT * FROM chat_turns WHERE id=? AND thread_id=? AND uid=?`).bind(exactTurnId, threadId, uid).first().catch(() => null);
      if (!turn) return notFound();
      return new Response(JSON.stringify({ thread: threadWire, turn: serializeTurn(turn) }), { status: 200, headers: cors });
    }
    const limit = 30;
    const [timestamp, ...idParts] = cursor.split("|");
    const beforeId = idParts.join("|");
    if (cursor && (!timestamp || !beforeId)) return new Response(JSON.stringify({ error: "invalid_cursor" }), { status: 400, headers: cors });
    const query = cursor
      ? db.prepare(`SELECT * FROM chat_turns WHERE thread_id=? AND uid=? AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?`)
          .bind(threadId, uid, timestamp, beforeId, limit + 1)
      : db.prepare(`SELECT * FROM chat_turns WHERE thread_id=? AND uid=? ORDER BY created_at DESC, id DESC LIMIT ?`)
          .bind(threadId, uid, limit + 1);
    const result = await query.all().catch(() => null);
    if (!result?.results) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
    const rows = result.results;
    const hasMore = rows.length > limit;
    const pageDesc = hasMore ? rows.slice(0, limit) : rows;
    // The next request starts before the OLDEST row, not the newest.
    const lastDesc = pageDesc[pageDesc.length - 1];
    const page = pageDesc.map(serializeTurn).reverse();
    const nextCursor = hasMore && lastDesc ? `${lastDesc.created_at}|${lastDesc.id}` : null;
    return new Response(JSON.stringify({ thread: threadWire, turns: page, nextCursor }), { status: 200, headers: cors });
  }

  if (request.method === "PATCH") {
    let body: any;
    try { body = await request.json(); } catch {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
    }
    if (thread.deleting_at) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: cors });

    const hasTitle = typeof body?.title === "string";
    const hasNote = typeof body?.context_note === "string";
    if (!hasTitle && !hasNote) {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
    }

    const now = utcNowIso();
    if (hasTitle) {
      const title = trimTitle(body.title);
      if (!title) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
      if (hasNote) {
        const note = body.context_note.trim().slice(0, 1000);
        await db.prepare(`UPDATE chat_threads SET title=?, title_manual=1, context_note=?, updated_at=? WHERE id=? AND uid=?`).bind(title, note, now, threadId, uid).run();
      } else {
        await db.prepare(`UPDATE chat_threads SET title=?, title_manual=1, updated_at=? WHERE id=? AND uid=?`).bind(title, now, threadId, uid).run();
      }
    } else if (hasNote) {
      const note = body.context_note.trim().slice(0, 1000);
      await db.prepare(`UPDATE chat_threads SET context_note=?, updated_at=? WHERE id=? AND uid=?`).bind(note, now, threadId, uid).run();
    }

    const updated = (await db.prepare(`SELECT id, title, context_note, sent_log, deleting_at, created_at, updated_at FROM chat_threads WHERE id=? AND uid=?`).bind(threadId, uid).first()) as any;
    const updatedWire = updated ? { ...updated, sentLog: parseSentLog(updated.sent_log) } : updated;
    return new Response(JSON.stringify({ thread: updatedWire }), { status: 200, headers: cors });
  }

  if (request.method === "POST") {
    let body: any;
    try { body = await request.json(); } catch {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
    }
    if (thread.deleting_at) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: cors });

    const action = body?.action;
    const turnId = typeof body?.turnId === "string" ? body.turnId.trim() : "";

    if (action === "record_sent") {
      const sentText = typeof body?.text === "string" ? body.text.trim().slice(0, 400) : "";
      if (!sentText) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
      const now = utcNowIso();
      const nextLog = appendSentLog(parseSentLog(thread.sent_log), {
        text: sentText,
        ...(typeof body?.originalText === "string" && body.originalText.trim() ? { originalText: body.originalText.trim().slice(0, 400) } : {}),
        ...(typeof body?.tone === "string" && body.tone.trim() ? { tone: body.tone.trim().slice(0, 32) } : {}),
        ...(turnId ? { turnId: turnId.slice(0, 128) } : {}),
        sentAt: now,
      });
      await db.prepare(`UPDATE chat_threads SET sent_log=?, updated_at=? WHERE id=? AND uid=?`).bind(JSON.stringify(nextLog), now, threadId, uid).run();
      return new Response(JSON.stringify({ ok: true, sentLog: nextLog }), { status: 200, headers: cors });
    }

    if (action === "abort_pending" && turnId) {
      // User-initiated stop is not an error: mark it so reloads hide the error card.
      // Allow 'failed' here because the client's stream abort can race this request.
      await db.prepare(`UPDATE chat_turns SET status=CASE WHEN status='drafting' THEN 'draft_failed' ELSE 'stopped' END WHERE id=? AND thread_id=? AND uid=? AND status IN ('pending','drafting','failed')`).bind(turnId, threadId, uid).run().catch(() => {});
      // Best-effort immediate cancellation of the durable runner; its periodic
      // status check also stops it if the DO call cannot be delivered.
      const runner = (env as any).CHAT_TURN_RUNNER;
      const internalToken = typeof env.INTERNAL_JOB_TOKEN === "string" ? env.INTERNAL_JOB_TOKEN : "";
      if (runner && internalToken) {
        try {
          const stub = runner.get(runner.idFromName(`${uid}:${threadId}:${turnId}`));
          await stub.fetch(
            `https://chat-runner/cancel?uid=${encodeURIComponent(uid)}&threadId=${encodeURIComponent(threadId)}&turnId=${encodeURIComponent(turnId)}`,
            { method: "POST", headers: { "X-Rizzbot-Internal-Token": internalToken } }
          );
        } catch { /* D1 status remains the source of truth */ }
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: cors });
    }

    if (action === "rewind_to" && turnId) {
      const keepAnchorMedia = Boolean(body?.keepAnchorMedia);
      const anchor = (await db.prepare(`SELECT id, created_at FROM chat_turns WHERE id=? AND thread_id=? AND uid=?`).bind(turnId, threadId, uid).first().catch(() => null)) as any;
      if (!anchor) return notFound();
      const doomed = ((await db.prepare(
        `SELECT id, attachments FROM chat_turns WHERE thread_id=? AND uid=? AND ((created_at > ?) OR (created_at = ? AND id >= ?))`
      ).bind(threadId, uid, anchor.created_at, anchor.created_at, anchor.id).all().catch(() => ({ results: [] }))).results || []) as any[];

      await db.batch([
        db.prepare(`DELETE FROM chat_turns WHERE thread_id=? AND uid=? AND ((created_at > ?) OR (created_at = ? AND id >= ?))`).bind(threadId, uid, anchor.created_at, anchor.created_at, anchor.id),
        db.prepare(`UPDATE chat_threads SET updated_at=? WHERE id=? AND uid=?`).bind(utcNowIso(), threadId, uid),
      ]);
      const bucket = env.RIZZBOT_MEDIA;
      if (bucket && doomed.length) {
        const cleanup = async () => {
          const survivors = (await db.prepare(`SELECT attachments FROM chat_turns WHERE thread_id=? AND uid=?`).bind(threadId, uid).all()).results || [];
          const retained = new Set<string>(survivors.flatMap((row: any) => parseAttachments(row.attachments).map((key) => key.replace(/^r2:/, ""))));
          if (keepAnchorMedia) for (const key of parseAttachments(doomed.find((turn) => turn.id === turnId)?.attachments)) retained.add(key.replace(/^r2:/, ""));
          const keys = [...new Set<string>(doomed.flatMap((turn) => parseAttachments(turn.attachments).map((key) => key.replace(/^r2:/, ""))))]
            .filter((key) => key.startsWith(`chat/${uid}/${threadId}/`) && !retained.has(key));
          if (keys.length) await bucket.delete(keys);
        };
        const job = cleanup().catch((error) => console.warn("[chat] Rewind media cleanup failed", String(error)));
        if (context.waitUntil) context.waitUntil(job);
        else await job;
      }

      return new Response(JSON.stringify({ ok: true, deletedTurnIds: doomed.map((d) => d.id) }), { status: 200, headers: cors });
    }

    return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
  }

  if (request.method === "DELETE") {
    const now = utcNowIso();
    try {
      await db.prepare(`UPDATE chat_threads SET deleting_at=?, updated_at=? WHERE id=? AND uid=? AND deleting_at IS NULL`).bind(now, now, threadId, uid).run();
    } catch {
      return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
    }
    try { await deleteChatMedia(env.RIZZBOT_MEDIA, uid, threadId); }
    catch { return new Response(JSON.stringify({ error: "unavailable", message: "Couldn’t finish deleting. Try again." }), { status: 503, headers: cors }); }
    try {
      await db.batch([
        db.prepare(`DELETE FROM chat_turns WHERE thread_id=? AND uid=?`).bind(threadId, uid),
        db.prepare(`DELETE FROM chat_threads WHERE id=? AND uid=?`).bind(threadId, uid),
      ]);
    } catch {
      return new Response(JSON.stringify({ error: "unavailable", message: "Couldn’t finish deleting. Try again." }), { status: 503, headers: cors });
    }
    return new Response(JSON.stringify({ deleted: threadId }), { status: 200, headers: cors });
  }

  return new Response(JSON.stringify({ error: "invalid_input" }), { status: 405, headers: cors });
}

function serializeTurn(row: any) {
  let replyQuote: any = undefined;
  if (row.reply_quote) {
    try { replyQuote = JSON.parse(row.reply_quote); } catch { replyQuote = undefined; }
  }
  let sources: any = undefined;
  if (row.sources_json) {
    try {
      const parsed = JSON.parse(row.sources_json);
      if (Array.isArray(parsed)) {
        const clean = parsed
          .filter((item: any) => item && typeof item.url === "string" && /^https?:\/\//i.test(item.url))
          .slice(0, 4)
          .map((item: any) => ({
            title: typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 160) : item.url,
            url: item.url.trim().slice(0, 500),
          }));
        if (clean.length) sources = clean;
      }
    } catch { sources = undefined; }
  }
  let previewCard: any = undefined;
  if (row.status === "drafting" && typeof row.draft_request === "string" && row.draft_request.trim()) {
    try {
      const parsedDraft = JSON.parse(row.draft_request);
      if (parsedDraft?.preview?.suggestions) previewCard = parsedDraft.preview;
    } catch { previewCard = undefined; }
  }
  return {
    id: row.id,
    threadId: row.thread_id,
    userText: row.user_text || "",
    attachments: parseAttachments(row.attachments),
    action: row.request_action || undefined,
    replyQuote,
    ...(sources ? { sources } : {}),
    ref: row.ref_source_turn_id ? {
      sourceTurnId: row.ref_source_turn_id,
      tone: row.ref_tone || undefined,
      optionIndex: typeof row.ref_option_index === "number" ? row.ref_option_index : undefined,
      bubbleIndex: typeof row.ref_bubble_index === "number" ? row.ref_bubble_index : undefined,
    } : undefined,
    assistantText: stripTimestampLabels(row.assistant_text || ""),
    card: row.card_json ? safeParseCard(row.card_json) : undefined,
    ...(previewCard ? { previewCard } : {}),
    status: row.status,
    attempt: row.attempt,
    createdAt: row.created_at,
  };
}

function safeParseCard(raw: string) {
  try { return JSON.parse(raw); } catch { return undefined; }
}

export const onRequestGet = onRequest;
export const onRequestPatch = onRequest;
export const onRequestPost = onRequest;
export const onRequestDelete = onRequest;
