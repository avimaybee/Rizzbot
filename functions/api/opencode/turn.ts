import { corsHeadersFor } from "../../lib/cors";

/**
 * GET /api/opencode/turn?threadId=...&turnId=...
 *
 * Reattaches to an in-flight (or just-finished) regular Chat turn stream by
 * proxying the Cloudflare Durable Object that owns the generation job. The
 * generation itself is independent of this request, so closing/reloading the
 * page never cancels it.
 */
export async function onRequestGet(context: any) {
  const { env, request, data } = context;
  const corsBase = corsHeadersFor(request);
  const cors = { ...corsBase, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache" };
  const jsonHeaders = { ...corsBase, "Content-Type": "application/json" };

  const uid = data?.user?.uid as string | undefined;
  if (!uid) return new Response(JSON.stringify({ error: "unauthorized", message: "Sign in to use Chat." }), { status: 401, headers: jsonHeaders });

  const url = new URL(request.url);
  const threadId = (url.searchParams.get("threadId") || "").trim();
  const turnId = (url.searchParams.get("turnId") || "").trim();
  if (!threadId || !turnId) {
    return new Response(JSON.stringify({ error: "invalid_input", message: "Missing turn." }), { status: 400, headers: jsonHeaders });
  }

  const runner = (env as any).CHAT_TURN_RUNNER;
  const internalToken = typeof env.INTERNAL_JOB_TOKEN === "string" ? env.INTERNAL_JOB_TOKEN : "";
  if (!runner || !internalToken) {
    return new Response(JSON.stringify({ error: "unavailable", message: "Chat is temporarily unavailable." }), { status: 503, headers: jsonHeaders });
  }

  try {
    const stub = runner.get(runner.idFromName(`${uid}:${threadId}:${turnId}`));
    const upstream = await stub.fetch(
      `https://chat-runner/stream?uid=${encodeURIComponent(uid)}&threadId=${encodeURIComponent(threadId)}&turnId=${encodeURIComponent(turnId)}`,
      { headers: { "X-Rizzbot-Internal-Token": internalToken } }
    );
    if (!upstream.ok || !upstream.body) {
      return new Response(JSON.stringify({ error: "not_found", message: "This turn is no longer available." }), { status: upstream.status || 404, headers: jsonHeaders });
    }
    return new Response(upstream.body, { status: 200, headers: cors });
  } catch {
    return new Response(JSON.stringify({ error: "unavailable", message: "Couldn’t reconnect to that reply." }), { status: 503, headers: jsonHeaders });
  }
}
