import { corsHeadersFor } from "../../../../lib/cors";
import { checkChatAllowlist, ensureChatSchema, resolveChatDb, utcNowIso, isUuidLike } from "../../../../lib/chatStore";
import { decodeImageUpload, MediaInputError } from "../../../../lib/mediaUpload";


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
  if (request.method !== "POST") return new Response(JSON.stringify({ error: "invalid_input" }), { status: 405, headers: cors });

  const uid = data?.user?.uid as string | undefined;
  if (!uid) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: cors });
  if (!checkChatAllowlist(env, uid)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 403, headers: cors });
  }
  const db = resolveChatDb(env);
  if (!db) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  await ensureChatSchema(db);

  const threadId = threadIdFromUrl(request.url);
  if (!threadId) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: cors });
  const thread = (await db.prepare(`SELECT id, deleting_at FROM chat_threads WHERE id=? AND uid=?`).bind(threadId, uid).first().catch(() => null)) as any;
  if (!thread || thread.deleting_at) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: cors });

  let body: any;
  try { body = await request.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
  }
  const turnId = typeof body?.turnId === "string" ? body.turnId.trim() : "";
  if (!isUuidLike(turnId)) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
  let images: ReturnType<typeof decodeImageUpload>;
  try { images = decodeImageUpload(body?.images ?? []); }
  catch (error) { return new Response(JSON.stringify({ error: error.message }), { status: error instanceof MediaInputError ? error.status : 400, headers: cors }); }
  if (images.length === 0) return new Response(JSON.stringify({ keys: [] }), { status: 200, headers: cors });

  const bucket = (env as any).RIZZBOT_MEDIA;
  if (!bucket) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });

  const existingTurn = await db.prepare(`SELECT status FROM chat_turns WHERE id=? AND thread_id=? AND uid=?`).bind(turnId, threadId, uid).first();
  if (existingTurn && ["complete", "pending"].includes(existingTurn.status)) return new Response(JSON.stringify({ error: "conflict" }), { status: 409, headers: cors });
  const keys: string[] = [];
  try {
    for (const [index, image] of images.entries()) {
      const attachmentId = image.id || crypto.randomUUID();
      const key = `chat/${uid}/${threadId}/${encodeURIComponent(turnId)}/${index}-${attachmentId}.${image.extension}`;
      await bucket.put(key, image.bytes, { httpMetadata: { contentType: image.mimeType, cacheControl: "private, no-store" } });
      keys.push(`r2:${key}`);
    }
  } catch {
    await Promise.all(keys.map((key) => bucket.delete(key.slice(3)).catch(() => {})));
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  }

  // If thread was deleted mid-upload, remove what we just wrote
  const stillThere = await db.prepare(`SELECT id FROM chat_threads WHERE id=? AND uid=? AND deleting_at IS NULL`).bind(threadId, uid).first().catch(() => null);
  if (!stillThere) {
    await Promise.all(keys.map((k) => bucket.delete(k.replace(/^r2:/, "")).catch(() => {})));
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: cors });
  }

  // Bump thread timestamp (best effort)
  try { await db.prepare(`UPDATE chat_threads SET updated_at=? WHERE id=? AND uid=?`).bind(utcNowIso(), threadId, uid).run(); } catch { /* ignore */ }

  return new Response(JSON.stringify({ keys }), { status: 200, headers: cors });
}

export const onRequestPost = onRequest;
