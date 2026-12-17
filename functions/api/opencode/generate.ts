import { modelTimeoutMs } from "../../lib/chatTiming";
import { EMBER_MODEL_ID, normalizeReasoningLevelForModel, type ModelReasoningLevel } from "../../lib/chatModels";
import { buildUserContent, requestModelRawText } from "../../lib/modelApi";
import { withTimeContext } from "../../lib/timeContext";
import { decodeImageUpload, MediaInputError } from "../../lib/mediaUpload";
import { cleanJsonObject } from "../../lib/json";
import { corsHeadersFor } from "../../lib/cors";
import { telemetry } from "../../lib/telemetry";

interface GenerateRequest {
  task: "persona" | "simulate" | "analyze_simulation" | "extract_style" | "session_closure";
  systemInstruction: string;
  prompt: string;
  images?: Array<{ mimeType: string; data: string }>;
  effort?: ModelReasoningLevel;
}

function cleanJson(raw: string): string {
  try {
    return JSON.stringify(cleanJsonObject(raw));
  } catch {
    throw new Error("Model returned invalid JSON");
  }
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const cors = { ...corsHeadersFor(request), "Content-Type": "application/json" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: cors });

  const apiKey = (env as any).OPENCODE_GO_API_KEY as string | undefined;
  if (!apiKey) return new Response(JSON.stringify({ error: "OPENCODE_GO_API_KEY missing" }), { status: 500, headers: cors });

  const uid = (data?.user?.uid as string) || (data?.uid as string) || "anon";

  let body: GenerateRequest;
  try {
    body = (await request.json()) as GenerateRequest;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400, headers: cors });
  }
  if (typeof body?.prompt !== "string" || typeof body?.systemInstruction !== "string" || !body.prompt.trim() || !body.systemInstruction.trim()) {
    return new Response(JSON.stringify({ error: "Missing prompt/systemInstruction" }), { status: 400, headers: cors });
  }

  const images = Array.isArray(body.images) ? body.images : [];
  if (body.prompt.length + body.systemInstruction.length > 100_000) return new Response(JSON.stringify({ error: "Input is too long" }), { status: 413, headers: cors });
  try { decodeImageUpload(images); } catch (error) { return new Response(JSON.stringify({ error: error.message }), { status: error instanceof MediaInputError ? error.status : 400, headers: cors }); }

  const effort = normalizeReasoningLevelForModel(EMBER_MODEL_ID, body.effort, "high");
  const timeoutMs = Math.max(55_000, modelTimeoutMs(EMBER_MODEL_ID, effort));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = Date.now();
  const db = (env as any).RIZZBOT_DATA;

  try {
    const { text: rawText } = await requestModelRawText({
      apiKey,
      sessionTag: `rizzbot-generate-${uid}-${Date.now()}`,
      model: EMBER_MODEL_ID,
      effort,
      system: withTimeContext(body.systemInstruction, request),
      userContent: buildUserContent(body.prompt, images),
      signal: AbortSignal.any([controller.signal, request.signal]),
      responseFormatJson: true,
    });
    // Validate JSON but return raw text for client-side parsing (preserves existing safeParseJson).
    cleanJson(rawText);
    telemetry(context, db, { endpoint: "opencode/generate", model: EMBER_MODEL_ID, latencyMs: Date.now() - t0, ok: true, uid });
    return new Response(JSON.stringify({ text: rawText, model: EMBER_MODEL_ID }), { status: 200, headers: { ...cors, "X-Model-Used": EMBER_MODEL_ID } });
  } catch (e: any) {
    if (request.signal?.aborted) throw e;
    const lastError = e?.message || String(e);
    telemetry(context, db, { endpoint: "opencode/generate", model: EMBER_MODEL_ID, latencyMs: Date.now() - t0, ok: false, error: lastError.slice(0, 300), uid });
    return new Response(JSON.stringify({ error: "Model request failed", message: lastError }), { status: 502, headers: cors });
  } finally {
    clearTimeout(timer);
  }
}

export const onRequestPost = onRequest;
