import { modelTimeoutMs } from "../../lib/chatTiming";
import { EMBER_MODEL_ID } from "../../lib/chatModels";
import { streamModelReply } from "../../lib/modelApi";
import { withTimeContext } from "../../lib/timeContext";
import { corsHeadersFor } from "../../lib/cors";
import { telemetry } from "../../lib/telemetry";

const STREAM_EFFORT = "medium";

function toOpenAIMessages(contents: any, systemInstruction: string): any[] {
  const messages: any[] = [];
  if (systemInstruction) messages.push({ role: "system", content: systemInstruction });
  const arr = Array.isArray(contents) ? contents : [{ role: "user", parts: [{ text: String(contents) }] }];
  for (const item of arr) {
    const role = item.role === "model" ? "assistant" : item.role || "user";
    const parts = item.parts || [];
    const content: any[] = [];
    for (const p of parts) {
      if (typeof p.text === "string" && p.text) content.push({ type: "text", text: p.text });
      else if (p.inlineData?.data) {
        content.push({ type: "image_url", image_url: { url: `data:${p.inlineData.mimeType || "image/webp"};base64,${p.inlineData.data}` } });
      }
    }
    if (content.length === 1 && content[0].type === "text") {
      messages.push({ role, content: content[0].text });
    } else if (content.length > 0) {
      messages.push({ role, content });
    }
  }
  return messages;
}

function toOpenAITools(tools: any[]): any[] {
  if (!Array.isArray(tools)) return [];
  return tools.filter(Boolean).map((t: any) => {
    // Already OpenAI format
    if (t.type === "function" && t.function) return t;
    // Gemini FunctionDeclaration: { name, description, parameters }
    const params = t.parameters || {};
    // Convert Type enum values (may be numeric) — pass through; OpenAI ignores unknown, but map common
    const convert = (node: any): any => {
      if (!node || typeof node !== "object") return node;
      if (Array.isArray(node)) return node.map(convert);
      const out: any = { ...node };
      if (typeof out.type === "number") {
        const map: Record<number, string> = { 1: "string", 2: "number", 3: "integer", 4: "boolean", 5: "array", 6: "object" };
        out.type = map[out.type] || "string";
      }
      if (out.type && typeof out.type === "string") out.type = out.type.toLowerCase().replace("type_", "");
      if (out.properties) {
        const props: any = {};
        for (const [k, v] of Object.entries(out.properties)) props[k] = convert(v);
        out.properties = props;
      }
      if (out.items) out.items = convert(out.items);
      return out;
    };
    return {
      type: "function",
      function: {
        name: t.name,
        description: t.description || "",
        parameters: convert(params),
      },
    };
  }).filter((t) => t.function?.name);
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const cors = {
    ...corsHeadersFor(request),
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: cors });

  const apiKey = (env as any).OPENCODE_GO_API_KEY as string | undefined;
  if (!apiKey) return new Response(JSON.stringify({ error: "OPENCODE_GO_API_KEY missing" }), { status: 500, headers: cors });

  const uid = (data?.user?.uid as string) || "anon";
  const body = (await request.json().catch(() => ({}))) as any;
  const { contents, systemInstruction, tools } = body;

  const messages = toOpenAIMessages(contents, systemInstruction || "");
  const openAITools = toOpenAITools(tools || []);

  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const send = async (obj: any) => {
    try {
      await writer.write(encoder.encode(JSON.stringify(obj) + "\n"));
    } catch { /* client gone */ }
  };

  (async () => {
    const ping = setInterval(() => { void send({ type: "ping", ts: Date.now() }); }, 10_000);
    const controller = new AbortController();
    const timeoutMs = Math.max(90_000, modelTimeoutMs(EMBER_MODEL_ID, STREAM_EFFORT));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const db = (env as any).RIZZBOT_DATA;
    const t0 = Date.now();
    let started = false;
    try {
      await send({ type: "metadata", model: EMBER_MODEL_ID });
      started = true;
      const { toolCalls } = await streamModelReply({
        apiKey,
        sessionTag: `rizzbot-stream-${uid}-${Date.now()}`,
        model: EMBER_MODEL_ID,
        effort: STREAM_EFFORT,
        system: withTimeContext(systemInstruction || "", request),
        messages: messages.filter((message) => message.role !== "system"),
        tools: openAITools,
        signal: AbortSignal.any([controller.signal, request.signal]),
        onText: async (text) => { await send({ type: "text", content: text }); },
      });
      if (toolCalls.length > 0) await send({ type: "functionCalls", calls: toolCalls });
      telemetry(context, db, { endpoint: "opencode/stream", model: EMBER_MODEL_ID, latencyMs: Date.now() - t0, ok: true, uid });
    } catch (e: any) {
      const message = e?.message || String(e);
      console.warn("[opencode/stream] failed:", message);
      telemetry(context, db, { endpoint: "opencode/stream", model: EMBER_MODEL_ID, latencyMs: Date.now() - t0, ok: false, error: message.slice(0, 300), uid });
      await send({ type: "error", message: started ? `Stream interrupted: ${message}` : `Stream failed: ${message}` });
    } finally {
      clearTimeout(timer);
      clearInterval(ping);
      try { await writer.close(); } catch { /* ignore */ }
    }
  })();

  return new Response(readable, { status: 200, headers: cors });
}

export const onRequestPost = onRequest;
