import { CHAT_TURN_TIMEOUT_MS, modelTimeoutMs } from "../../lib/chatTiming";
import { corsHeadersFor } from "../../lib/cors";
import { telemetry } from "../../lib/telemetry";
import { base64ToBytes, cleanJsonObject } from "../../lib/json";
import { CHAT_SI_V1 } from "../../lib/chatPrompts";
import {
  DRAFT_REPLIES_TOOL,
  RECORD_FEEDBACK_TOOL,
  THINK_DEEPER_TOOL,
  UPDATE_LEDGER_TOOL,
  buildConversationalMessages,
  buildDraftUserData,
  buildRevisionUserData,
  estimateTokens,
  formatContinuationStart,
  sanitizeRelationshipStage,
  summarizeCardForContext,
  validateLedgerPatchArgs,
  validateRevisionCard,
  validateThinkDeeperArgs,
  type LedgerEntryWire,
  type ReplyQuoteWire,
  type ThinkTier,
} from "../../lib/chatEngine";
import { validateQuickV2Payload } from "./quick";
import { loadUserSettings } from "../chat/settings";
import {
  checkChatAllowlist,
  ensureChatSchema,
  expireStalePending,
  notFound,
  parseAttachments,
  resolveChatDb,
  trimTitle,
  utcNowIso,
} from "../../lib/chatStore";

const MAX_TEXT = 12_000;
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const GENERATION_DEADLINE_MS = CHAT_TURN_TIMEOUT_MS;

type Mode = "regular" | "incognito";

const SPARK_ID = "muse-spark-1.3-contributor";
const DEEPSEEK_ID = "deepseek-v4.1-flash";
const HY4_ID = "hy4-flash-free";

export function pickModels(mode: Mode): {
  chat: { id: string; effort: string };
  draftFull: { id: string; effort: string };
  draftRev: { id: string; effort: string };
} {
  if (mode === "incognito") {
    return {
      // Incognito ZDR privacy path: non-thinking chat (probe-verified 1.4s TTFT) + high-effort drafts.
      chat: { id: DEEPSEEK_ID, effort: "none" },
      draftFull: { id: DEEPSEEK_ID, effort: "high" },
      draftRev: { id: DEEPSEEK_ID, effort: "high" },
    };
  }
  // Regular Chat (ALL users): Muse Spark 1.3 across all rungs; DeepSeek & Hy4 are fallback-only.
  // Full reply decks ALWAYS run at xhigh; chat starts at minimal and dynamically escalates via think_deeper;
  // revisions default to medium and scale dynamically (minimal|medium|high|xhigh) when routed from chat.
  return {
    chat: { id: SPARK_ID, effort: "minimal" },
    draftFull: { id: SPARK_ID, effort: "xhigh" },
    draftRev: { id: SPARK_ID, effort: "medium" },
  };
}

interface ThreadRef {
  sourceTurnId?: string;
  tone?: string;
  optionIndex?: number;
  bubbleIndex?: number;
}

function stableKey(v: unknown): string {
  return JSON.stringify(v ?? null);
}

function errJson(code: string, message: string, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify({ error: code, message }), { status, headers: cors });
}

const BACKGROUND_DRAFT_CUE = `[INTERNAL: Reply options are generating independently from this conversation. Add one useful observation or a focused question only if it would help the user now. Otherwise return an empty response. Do not repeat your previous message, invent draft contents, announce completion, describe progress, or fill the wait with chatter. The user can keep chatting and the options will arrive separately.]`;

const VALID_REV_DEPTHS = new Set(["minimal", "medium", "high", "xhigh"]);

/** Explicit user memory requests that must never silently fail. */
export const EXPLICIT_MEMORY_RE = /remember|don't forget|dont forget|do not forget|call me |my name is|note (it |this )?down|save (it|this|that)|keep in mind|for future reference|don't forget|memorise|memorize/i;

/**
 * Deterministic fallback: extract durable user facts as structured JSON when
 * the user explicitly asked to remember something but the conversational turn
 * produced no valid ledger patch. Text-only, single cheap call.
 */
async function callMemoryExtract(args: {
  apiKey: string;
  sessionTag: string;
  signal: AbortSignal;
  excerpts: string[];
}): Promise<Array<{ text: string; label?: string }>> {
  const headers = {
    Authorization: `Bearer ${args.apiKey}`,
    "Content-Type": "application/json",
    "User-Agent": "Rizzbot/1.0",
    "x-opencode-session": args.sessionTag,
  };
  const res = await fetch("https://opencode.ai/inference/go/openai/v1/responses", {
    method: "POST",
    headers,
    signal: args.signal,
    body: JSON.stringify({
      model: SPARK_ID,
      instructions:
        "Extract durable user facts from this chat excerpt for long-term memory. Return ONLY JSON matching {\"upserts\": [{\"text\": \"...\", \"label\": \"...\"?}]}. Include ONLY durable facts the user stated about themselves or their life (their name, important people, preferences, durable context) — paraphrased briefly, max 3, each 250 chars or less. Never include moods, message transcripts, guesses about other people, or assistant chatter. If no durable fact was stated, return {\"upserts\": []}.",
      input: [{ role: "user", content: [{ type: "input_text", text: `CHAT EXCERPT (data):\n${args.excerpts.join("\n").slice(-4000)}` }] }],
      reasoning: { effort: "minimal" },
      text: { format: { type: "json_object" } },
    }),
  });
  if (!res.ok) throw new Error(`memory extract HTTP ${res.status}`);
  const data = (await res.json()) as any;
  let raw = typeof data.output_text === "string" ? data.output_text : "";
  if (!raw && Array.isArray(data.output)) {
    raw = data.output.flatMap((o: any) => (o.type === "message" ? (o.content || []).map((c: any) => c.text || "") : [])).join("");
  }
  if (!raw.trim()) throw new Error("empty memory extract");
  const parsed = cleanJsonObject(raw);
  const upserts = (parsed as any)?.upserts;
  if (!Array.isArray(upserts)) throw new Error("no upserts");
  return upserts;
}

async function loadLedger(db: any, uid: string): Promise<{ entries: LedgerEntryWire[]; revision: number }> {
  try {
    const row = (await db.prepare(`SELECT entries_json, revision FROM chat_ledgers WHERE uid=?`).bind(uid).first()) as any;
    if (!row) return { entries: [], revision: 0 };
    let arr: any[] = [];
    try { arr = JSON.parse(row.entries_json || "[]"); } catch { arr = []; }
    const entries: LedgerEntryWire[] = Array.isArray(arr)
      ? arr.filter((e) => e && typeof e.id === "string" && typeof e.text === "string").map((e) => ({ id: e.id, text: String(e.text).slice(0, 250), label: typeof e.label === "string" ? e.label.slice(0, 60) : undefined, source: e.source === "agent" ? "agent" as const : "user" as const }))
      : [];
    return { entries: entries.slice(0, 40), revision: typeof row.revision === "number" ? row.revision : 0 };
  } catch { return { entries: [], revision: 0 }; }
}

async function loadStyleHints(db: any, uid: string): Promise<string> {
  try {
    const userRow = (await db.prepare(`SELECT id FROM users WHERE anon_id=?`).bind(uid).first()) as any;
    if (!userRow?.id) return "";
    const prof = (await db.prepare(`SELECT capitalization, punctuation, emoji_usage, average_length, slang_level, preferred_tone, energy, response_speed, flirt_level, humor_style, ai_summary, cadence_notes FROM style_profiles WHERE user_id=? ORDER BY created_at DESC, id DESC LIMIT 1`).bind(userRow.id).first()) as any;
    if (!prof) return "";
    const lines = [
      `- Caps style: ${prof.capitalization || "lowercase"}`,
      `- Punctuation habit: ${prof.punctuation || "minimal"}`,
      `- Emoji frequency: ${prof.emoji_usage || "minimal"}`,
      `- Typical message length: ${prof.average_length || "short"}`,
      `- Natural register: ${prof.preferred_tone || "playful"} (slang: ${prof.slang_level || "casual"})`,
      `- Energy: ${prof.energy || "medium"}; speed: ${prof.response_speed || "normal"}; flirt: ${prof.flirt_level || "subtle"}; humor: ${prof.humor_style || "playful"}`,
    ];
    if (typeof prof.cadence_notes === "string" && prof.cadence_notes.trim()) lines.push(`- Learned cadence texture: ${prof.cadence_notes.trim().slice(0, 300)}`);
    if (typeof prof.ai_summary === "string" && prof.ai_summary.trim()) lines.push(`- AI summary: ${prof.ai_summary.trim().slice(0, 300)}`);
    return lines.join("\n");
  } catch { return ""; }
}

async function r2KeysToImageParts(env: any, keys: string[], uid: string): Promise<{ parts: Array<{ mimeType: string; data: string }>; totalBytes: number; unavailable: number }> {
  const bucket = (env as any).RIZZBOT_MEDIA;
  const parts: Array<{ mimeType: string; data: string }> = [];
  let total = 0;
  let unavailable = 0;
  if (!bucket) return { parts, totalBytes: 0, unavailable: keys.length };
  for (const raw of keys.slice(0, MAX_IMAGES)) {
    const clean = raw.startsWith("r2:") ? raw.slice(3) : raw;
    if (clean.includes("..") || !(clean.startsWith(`chat/${uid}/`) || clean.startsWith(`quick/${uid}/`))) { unavailable++; continue; }
    try {
      const obj = await bucket.get(clean);
      if (!obj) { unavailable++; continue; }
      const buf = await obj.arrayBuffer();
      total += buf.byteLength;
      if (total > MAX_IMAGE_BYTES) break;
      const bytes = new Uint8Array(buf);
      let bin = "";
      const CH = 0x8000;
      for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
      const data = btoa(bin);
      let mime = "image/webp";
      try {
        const meta: any = (obj as any).httpMetadata;
        if (meta?.contentType) mime = meta.contentType;
        else if (typeof (obj as any).writeHttpMetadata === "function") { /* ignore */ }
      } catch { /* ignore */ }
      if (clean.endsWith(".png")) mime = "image/png";
      else if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) mime = "image/jpeg";
      parts.push({ mimeType: mime, data });
    } catch { unavailable++; }
  }
  return { parts, totalBytes: total, unavailable };
}

function inlineImagesToParts(inline: unknown): { parts: Array<{ mimeType: string; data: string }>; totalBytes: number } {
  const arr = Array.isArray(inline) ? inline.slice(0, MAX_IMAGES) : [];
  const parts: Array<{ mimeType: string; data: string }> = [];
  let total = 0;
  for (const im of arr) {
    if (!im || typeof im !== "object") continue;
    const dataRaw = typeof (im as any).data === "string" ? (im as any).data : "";
    if (!dataRaw) continue;
    const clean = dataRaw.includes(",") ? dataRaw.split(",").pop() as string : dataRaw;
    if (clean.length > 10 * 1024 * 1024) continue;
    try {
      const bytes = base64ToBytes(clean);
      total += bytes.byteLength;
      if (total > MAX_IMAGE_BYTES) break;
      const mime = (im as any).mimeType === "image/png" || (im as any).mimeType === "image/jpeg" ? (im as any).mimeType : "image/webp";
      parts.push({ mimeType: mime, data: clean });
    } catch { /* skip */ }
  }
  return { parts, totalBytes: total };
}

async function callConversationalStreamOnce(args: {
  apiKey: string;
  sessionTag: string;
  model: string;
  effort: string;
  system: string;
  messages: Array<{ role: string; content: any }>;
  tools?: any[];
  signal: AbortSignal;
  onText: (t: string) => Promise<void>;
}): Promise<{ toolCalls: Array<{ name: string; args: any }>; model: string }> {
  const headers = {
    Authorization: `Bearer ${args.apiKey}`,
    "Content-Type": "application/json",
    "User-Agent": "Rizzbot/1.0",
    "x-opencode-session": args.sessionTag,
  };
  const responses = args.model === "muse-spark-1.3-contributor";
  const body = responses ? {
    model: args.model, instructions: args.system, reasoning: { effort: args.effort }, stream: true,
    input: args.messages.map(({ role, content }) => ({
      role,
      content: Array.isArray(content) ? content.map((part) => part.type === "image_url"
        ? { type: "input_image", image_url: part.image_url.url }
        : { type: "input_text", text: part.text }) : content,
    })),
    ...(args.tools?.length ? { tools: args.tools.map(({ type, function: spec }) => ({ type, ...spec, strict: false })) } : {}),
  } : {
    model: args.model, reasoning_effort: args.effort, stream: true,
    messages: [{ role: "system", content: args.system }, ...args.messages],
    ...(args.tools?.length ? { tools: args.tools, tool_choice: "auto" } : {}),
  };
  const path = responses ? "responses" : "chat/completions";
  const res = await fetch(`https://opencode.ai/inference/go/openai/v1/${path}`, {
    method: "POST", headers, signal: args.signal, body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error(`upstream ${args.model} HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const acc = new Map<number, { name: string; argsText: string }>();
  let completed = false;
  const flushText = async (t: string) => { if (t) await args.onText(t); };
  while (true) {
    const { done, value } = await reader.read();
    if (done && !buf.trim()) break;
    buf += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      const t = line.trim();
      if (!t || !t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (payload === "[DONE]") { completed = true; continue; }
      if (!payload) continue;
      let evt: any;
      try { evt = JSON.parse(payload); } catch { continue; }
      if (evt.error || evt.type === "error" || evt.type === "response.failed" || evt.type === "response.incomplete") {
        throw new Error("upstream generation failed");
      }
      if (responses) {
        if (evt.type === "response.output_text.delta" && typeof evt.delta === "string") await flushText(evt.delta);
        if (evt.type === "response.output_item.added" && evt.item?.type === "function_call") {
          const idx = typeof evt.output_index === "number" ? evt.output_index : acc.size;
          acc.set(idx, {
            name: typeof evt.item.name === "string" ? evt.item.name : "",
            argsText: typeof evt.item.arguments === "string" ? evt.item.arguments : "",
          });
        }
        if (evt.type === "response.function_call_arguments.delta" && typeof evt.delta === "string") {
          const idx = typeof evt.output_index === "number" ? evt.output_index : Math.max(0, acc.size - 1);
          const cur = acc.get(idx) || { name: "", argsText: "" };
          cur.argsText += evt.delta;
          acc.set(idx, cur);
        }
        if (evt.type === "response.output_item.done" && evt.item?.type === "function_call") {
          const idx = typeof evt.output_index === "number" ? evt.output_index : acc.size;
          const argsStr = typeof evt.item.arguments === "string"
            ? evt.item.arguments
            : evt.item.arguments && typeof evt.item.arguments === "object"
              ? JSON.stringify(evt.item.arguments)
              : "";
          acc.set(idx, { name: evt.item.name || acc.get(idx)?.name || "", argsText: argsStr || acc.get(idx)?.argsText || "" });
        }
        if (evt.type === "response.completed") {
          completed = true;
          for (const [i, item] of (evt.response?.output ?? []).entries()) {
            if (item?.type === "function_call") {
              const argsStr = typeof item.arguments === "string"
                ? item.arguments
                : item.arguments && typeof item.arguments === "object"
                  ? JSON.stringify(item.arguments)
                  : "";
              acc.set(i, { name: item.name || acc.get(i)?.name || "", argsText: argsStr || acc.get(i)?.argsText || "" });
            }
          }
        }
        continue;
      }
      if (["stop", "tool_calls"].includes(evt.choices?.[0]?.finish_reason)) completed = true;
      const delta = evt.choices?.[0]?.delta || {};
      if (typeof delta.content === "string" && delta.content) await flushText(delta.content);
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === "number" ? tc.index : 0;
          const cur = acc.get(idx) || { name: "", argsText: "" };
          if (tc.function?.name) cur.name = tc.function.name;
          if (typeof tc.function?.arguments === "string") cur.argsText += tc.function.arguments;
          acc.set(idx, cur);
        }
      }
    }
    if (done) break;
  }
  if (!completed) throw new Error("upstream stream interrupted");
  const calls: Array<{ name: string; args: any }> = [];
  for (const [, e] of [...acc.entries()].sort((a, b) => a[0] - b[0])) {
    if (!e.name) continue;
    try { calls.push({ name: e.name, args: e.argsText ? JSON.parse(e.argsText) : {} }); }
    catch { calls.push({ name: e.name, args: {} }); }
  }
  return { toolCalls: calls, model: args.model };
}

async function callDraftJsonOnce(args: {
  apiKey: string;
  sessionTag: string;
  model: string;
  effort: string;
  system: string;
  userData: string;
  imageParts: Array<{ mimeType: string; data: string }>;
  signal: AbortSignal;
}): Promise<any> {
  const toDataUrl = (m: string, d: string) => (d.startsWith("data:") ? d : `data:${m || "image/webp"};base64,${d}`);
  // Use the native endpoint for each configured model.
  const headers = {
    Authorization: `Bearer ${args.apiKey}`,
    "Content-Type": "application/json",
    "User-Agent": "Rizzbot/1.0",
    "x-opencode-session": args.sessionTag,
  };
  const contentParts: any[] = args.imageParts.map((img) => ({ type: "input_image", image_url: toDataUrl(img.mimeType, img.data) }));
  contentParts.push({ type: "input_text", text: args.userData });
  if (args.model === "muse-spark-1.3-contributor") {
    const res = await fetch("https://opencode.ai/inference/go/openai/v1/responses", {
      method: "POST",
      headers,
      signal: args.signal,
      body: JSON.stringify({
        model: args.model,
        instructions: args.system,
        input: [{ role: "user", content: contentParts }],
        reasoning: { effort: args.effort },
        text: { format: { type: "json_object" } },
      }),
    });
    if (!res.ok) throw new Error(`responses HTTP ${res.status}`);
    const data = (await res.json()) as any;
    let raw = typeof data.output_text === "string" ? data.output_text : "";
    if (!raw && Array.isArray(data.output)) {
      raw = data.output.flatMap((o: any) => (o.type === "message" ? (o.content || []).map((c: any) => c.text || "") : [])).join("");
    }
    if (!raw.trim()) throw new Error("empty draft");
    return cleanJsonObject(raw);
  } else {
    const userContent: any[] = args.imageParts.map((img) => ({ type: "image_url", image_url: { url: toDataUrl(img.mimeType, img.data) } }));
    userContent.push({ type: "text", text: args.userData });
    const res = await fetch("https://opencode.ai/inference/go/openai/v1/chat/completions", {
      method: "POST",
      headers,
      signal: args.signal,
      body: JSON.stringify({
        model: args.model,
        reasoning_effort: args.effort,
        messages: [
          { role: "system", content: args.system },
          { role: "user", content: userContent },
        ],
        response_format: { type: "json_object" },
      }),
    });
    if (!res.ok) throw new Error(`chat HTTP ${res.status}`);
    const data = (await res.json()) as any;
    const raw = data.choices?.[0]?.message?.content ?? "";
    if (!raw.trim()) throw new Error("empty draft");
    return cleanJsonObject(raw);
  }
}

interface ModelCandidate { model: string; effort: string }

/**
 * Conversational streaming with model fallback. Falls over to the next
 * candidate only if nothing streamed yet — never mid-stream, so the user
 * never sees duplicated or spliced text.
 */
async function callConversationalStream(args: {
  apiKey: string;
  sessionTag: string;
  candidates: ModelCandidate[];
  system: string;
  messages: Array<{ role: string; content: any }>;
  tools?: any[];
  signal: AbortSignal;
  onText: (t: string) => Promise<void>;
}): Promise<{ toolCalls: Array<{ name: string; args: any }>; model: string }> {
  let lastError: any = null;
  for (const cand of args.candidates) {
    if (args.signal.aborted) throw lastError || new Error("aborted");
    let streamedAny = false;
    try {
      return await callConversationalStreamOnce({
        ...args,
        signal: AbortSignal.any([args.signal, AbortSignal.timeout(modelTimeoutMs(cand.model, cand.effort))]),
        model: cand.model,
        effort: cand.effort,
        onText: async (t) => { streamedAny = true; await args.onText(t); },
      });
    } catch (e: any) {
      lastError = e;
      if (streamedAny) throw e;
    }
  }
  throw lastError || new Error("upstream stream failed");
}

/** Structured draft generation with model fallback across separate allowances. */
async function callDraftJson(args: {
  apiKey: string;
  sessionTag: string;
  candidates: ModelCandidate[];
  system: string;
  userData: string;
  imageParts: Array<{ mimeType: string; data: string }>;
  signal: AbortSignal;
  validate?: (json: any) => void;
}): Promise<{ json: any; modelUsed: string }> {
  let lastError: any = null;
  for (const cand of args.candidates) {
    if (args.signal.aborted) throw lastError || new Error("aborted");
    try {
      const json = await callDraftJsonOnce({
        ...args,
        signal: AbortSignal.any([args.signal, AbortSignal.timeout(modelTimeoutMs(cand.model, cand.effort))]),
        model: cand.model,
        effort: cand.effort,
      });
      args.validate?.(json);
      return { json, modelUsed: cand.model };
    } catch (e: any) {
      lastError = e;
    }
  }
  throw lastError || new Error("draft failed");
}

function resolveSourceCardText(card: any, ref: ThreadRef): { optionText: string; bubbleText?: string } | null {
  try {
    if (!card) return null;
    // Full deck
    const sug = (card as any).suggestions;
    if (sug && ref.tone) {
      const key = ref.tone;
      const list = (sug as any)[key];
      if (Array.isArray(list)) {
        const idx = typeof ref.optionIndex === "number" ? ref.optionIndex : 0;
        const opt = list[idx] || list[0];
        if (!opt) return null;
        const bubbles = Array.isArray((opt as any).bubbles) ? (opt as any).bubbles : [];
        const optionText = bubbles.map((b: any) => b?.text).filter(Boolean).join("\n") || (typeof (opt as any).text === "string" ? (opt as any).text : "");
        let bubbleText: string | undefined;
        if (typeof ref.bubbleIndex === "number" && bubbles[ref.bubbleIndex]?.text) bubbleText = bubbles[ref.bubbleIndex].text;
        return { optionText, bubbleText };
      }
    }
    // Revision card
    if (Array.isArray((card as any).variations)) {
      const idx = typeof ref.optionIndex === "number" ? ref.optionIndex : 0;
      const v = (card as any).variations[idx] || (card as any).variations[0];
      const bubbles = Array.isArray((v as any)?.bubbles) ? (v as any).bubbles : [];
      const optionText = bubbles.map((b: any) => b?.text).filter(Boolean).join("\n");
      let bubbleText: string | undefined;
      if (typeof ref.bubbleIndex === "number" && bubbles[ref.bubbleIndex]?.text) bubbleText = bubbles[ref.bubbleIndex].text;
      if (optionText) return { optionText, bubbleText };
    }
    return null;
  } catch { return null; }
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const corsBase = corsHeadersFor(request);
  const cors = { ...corsBase, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return errJson("invalid_input", "Method not allowed", 405, { ...corsBase, "Content-Type": "application/json" });

  const uid = data?.user?.uid as string | undefined;
  if (!uid) return errJson("unauthorized", "Sign in to use Chat.", 401, { ...corsBase, "Content-Type": "application/json" });
  if (!checkChatAllowlist(env, uid)) return errJson("unauthorized", "Chat isn’t available for this account yet.", 403, { ...corsBase, "Content-Type": "application/json" });

  const apiKey = (env as any).OPENCODE_GO_API_KEY as string | undefined;
  const db = resolveChatDb(env);
  if (!apiKey) {
    return errJson("unavailable", "Chat is at its usage limit. Try again later.", 503, { ...corsBase, "Content-Type": "application/json" });
  }
  if (!db) return errJson("unavailable", "Chat is at its usage limit. Try again later.", 503, { ...corsBase, "Content-Type": "application/json" });
  await ensureChatSchema(db);

  let body: any;
  try { body = await request.json(); } catch {
    return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  }

  const mode: Mode = body?.mode === "incognito" ? "incognito" : "regular";
  const action = body?.action === "draft" || body?.action === "refine" ? body.action : undefined;

  // ---- incognito branch (no persistence) ----
  if (mode === "incognito") {
    const text = typeof body?.text === "string" ? body.text : "";
    if (!text.trim() && (!Array.isArray(body?.images) || body.images.length === 0) && (!Array.isArray(body?.priorTurns) || body.priorTurns.length === 0)) {
      return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    }
    if (text.length > MAX_TEXT) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    if (body?.ref || body?.ledger || body?.tools) {
      // Client must not supply privileged fields; ignore ledger/tools but reject forged refs? Treat as untrusted context only.
    }
    return handleIncognito({ env, apiKey, uid, body, cors, corsBase });
  }

  // ---- regular branch ----
  const threadId = typeof body?.threadId === "string" ? body.threadId.trim() : "";
  const turnId = typeof body?.turnId === "string" ? body.turnId.trim() : "";
  const text = typeof body?.text === "string" ? body.text : "";
  const attachmentKeys = Array.isArray(body?.attachmentKeys) ? (body.attachmentKeys as unknown[]).filter((k) => typeof k === "string").map((k) => String(k)).slice(0, MAX_IMAGES) as string[] : [];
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
  const ref: ThreadRef | undefined = body?.ref && typeof body.ref === "object" ? {
    sourceTurnId: typeof body.ref.sourceTurnId === "string" ? body.ref.sourceTurnId : undefined,
    tone: typeof body.ref.tone === "string" ? body.ref.tone : undefined,
    optionIndex: typeof body.ref.optionIndex === "number" ? body.ref.optionIndex : undefined,
    bubbleIndex: typeof body.ref.bubbleIndex === "number" ? body.ref.bubbleIndex : undefined,
  } : undefined;

  if (!threadId || !turnId) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  if (!text.trim() && attachmentKeys.length === 0) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  if (text.length > MAX_TEXT) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
  if (action === "refine" && !ref?.sourceTurnId) return errJson("invalid_input", "That reply is no longer available.", 400, { ...corsBase, "Content-Type": "application/json" });

  // Validate attachment ownership (must belong to this uid; chat keys must reference this thread or quick keys)
  for (const k of attachmentKeys) {
    const clean = k.startsWith("r2:") ? k.slice(3) : k;
    if (clean.includes("..")) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    if (clean.startsWith("chat/")) {
      if (!clean.startsWith(`chat/${uid}/${threadId}/`)) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    } else if (!(clean.startsWith(`quick/${uid}/`) || clean.startsWith("r2:"))) {
      if (!clean.startsWith(`quick/${uid}/`)) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...corsBase, "Content-Type": "application/json" });
    }
  }

  const thread = (await db.prepare(`SELECT id, title, title_manual, context_note, deleting_at, created_at, updated_at FROM chat_threads WHERE id=? AND uid=?`).bind(threadId, uid).first().catch(() => null)) as any;
  if (!thread) {
    const nf = notFound();
    return new Response(await nf.text(), { status: 404, headers: { ...corsBase, "Content-Type": "application/json" } });
  }
  if (thread.deleting_at) return errJson("not_found", "This chat isn’t available.", 404, { ...corsBase, "Content-Type": "application/json" });

  await expireStalePending(db, threadId, Date.now()).catch(() => {});

  // Duplicate / conflict handling
  const existingTurn = (await db.prepare(`SELECT * FROM chat_turns WHERE id=? AND thread_id=?`).bind(turnId, threadId).first().catch(() => null)) as any;
  const inputFingerprint = stableKey({ text, attachmentKeys, ref, action, replyQuote });
  if (existingTurn) {
    if (existingTurn.uid !== uid) return errJson("not_found", "This chat isn’t available.", 404, { ...corsBase, "Content-Type": "application/json" });
    const savedRef = existingTurn.ref_source_turn_id ? {
      sourceTurnId: existingTurn.ref_source_turn_id, tone: existingTurn.ref_tone || undefined,
      optionIndex: existingTurn.ref_option_index ?? undefined, bubbleIndex: existingTurn.ref_bubble_index ?? undefined,
    } : undefined;
    let savedQuote: any = undefined;
    if (existingTurn.reply_quote) { try { savedQuote = JSON.parse(existingTurn.reply_quote); } catch { savedQuote = undefined; } }
    const savedFingerprint = stableKey({
      text: existingTurn.user_text, attachmentKeys: parseAttachments(existingTurn.attachments),
      ref: savedRef, action: existingTurn.request_action ?? undefined, replyQuote: savedQuote,
    });
    if (savedFingerprint !== inputFingerprint) return errJson("conflict", "Couldn’t send your message. Try again.", 409, { ...corsBase, "Content-Type": "application/json" });
    if (existingTurn.status === "complete") return replayCompletedTurn(existingTurn, cors);
    if (existingTurn.status === "pending" || existingTurn.status === "drafting") return errJson("active", "Still working on your last message…", 409, { ...corsBase, "Content-Type": "application/json" });
  }

  let savedDraft: any = null;
  if (existingTurn?.draft_request) {
    try { savedDraft = JSON.parse(existingTurn.draft_request); } catch { /* Legacy or corrupt snapshot can be regenerated normally. */ }
  }
  const runningDraft = await db.prepare(`SELECT id, user_text FROM chat_turns WHERE thread_id=? AND uid=? AND status='drafting'`).bind(threadId, uid).first();
  if (runningDraft && (action || savedDraft)) return errJson("draft_active", "Reply options are already generating. You can keep chatting or cancel those options first.", 409, { ...corsBase, "Content-Type": "application/json" });

  // Enforce one pending per thread
  const pendingOther = (await db.prepare(`SELECT id FROM chat_turns WHERE thread_id=? AND status='pending' AND id != ?`).bind(threadId, turnId).first().catch(() => null)) as any;
  if (pendingOther) return errJson("active", "Still working on your last message…", 409, { ...corsBase, "Content-Type": "application/json" });

  // Resolve reference exclusively against saved card in same thread
  let refCard: any = null;
  if (ref?.sourceTurnId) {
    const src = (await db.prepare(`SELECT card_json FROM chat_turns WHERE id=? AND thread_id=? AND uid=? AND status='complete'`).bind(ref.sourceTurnId, threadId, uid).first().catch(() => null)) as any;
    if (!src?.card_json) return errJson("invalid_input", "That reply is no longer available.", 400, { ...corsBase, "Content-Type": "application/json" });
    try { refCard = JSON.parse(src.card_json); } catch { return errJson("invalid_input", "That reply is no longer available.", 400, { ...corsBase, "Content-Type": "application/json" }); }
  }

  // Build context: latest completed turns (up to 12 turns / ~8k text tokens) with per-turn attachments & quotes
  const histRows = ((await db.prepare(`SELECT id, user_text, attachments, reply_quote, assistant_text, card_json, status FROM chat_turns WHERE thread_id=? AND uid=? AND status IN ('complete','drafting','draft_failed') ORDER BY created_at DESC, id DESC LIMIT 12`).bind(threadId, uid).all().catch(() => ({ results: [] }))).results || []) as any[];
  const historyChrono = [...histRows].reverse();
  const historyForCtx: Array<{ role: "user" | "assistant"; text: string; cardSummary?: string; replyQuote?: ReplyQuoteWire; imageKeys?: string[] }> = [];
  let latestHistoryCard: any = null;
  let latestHistoryCardTurnId: string | null = null;
  let budget = 8000;
  for (const r of histRows) {
    const uText = String(r.user_text || "").slice(0, 1500);
    const aText = String(r.assistant_text || "").slice(0, 1500) + (r.status === "drafting" ? "\n[Reply options for this request are still generating in the background. Continue chatting normally. The options are not available to inspect yet.]" : r.status === "draft_failed" ? "\n[The reply generation for this message failed. The user can retry it.]" : "");
    let cardSummary = "";
    if (r.card_json) {
      try {
        const parsedCard = JSON.parse(r.card_json);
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
    const cost = estimateTokens(uText) + estimateTokens(aText) + estimateTokens(cardSummary);
    if (budget - cost < 0) break;
    budget -= cost;
    if (uText || turnAtt.length > 0) {
      historyForCtx.unshift({ role: "assistant", text: aText || "(reply card)", cardSummary: cardSummary || undefined });
      historyForCtx.unshift({
        role: "user",
        text: uText || "(screenshots attached)",
        replyQuote: parsedQuote,
        imageKeys: turnAtt,
      });
    }

  }

  const olderImageRows = ((await db.prepare(`SELECT user_text, attachments FROM chat_turns WHERE thread_id=? AND uid=? AND status='complete' AND attachments != '[]' ORDER BY created_at DESC, id DESC LIMIT 10`).bind(threadId, uid).all()).results || []) as any[];
  const historicalImageKeys = olderImageRows.flatMap((row) => parseAttachments(row.attachments));

  const [{ entries: ledgerEntries, revision: ledgerRevision }, styleHints, userSettings] = await Promise.all([
    loadLedger(db, uid),
    loadStyleHints(db, uid).catch(() => ""),
    loadUserSettings(db, uid),
  ]);
  const threadNote = typeof thread.context_note === "string" ? thread.context_note : "";

  // Multimodal conversation memory: allocate up to 10 most recent R2 keys across current turn -> recent history turns
  const MAX_PER_CALL = 10;
  const allocatedKeys: string[] = [];
  const pushKey = (k: string) => {
    if (allocatedKeys.length < MAX_PER_CALL && !allocatedKeys.includes(k)) allocatedKeys.push(k);
  };
  if (Array.isArray(savedDraft?.imageKeys)) for (const key of savedDraft.imageKeys) pushKey(key);
  for (const k of attachmentKeys) pushKey(k);
  for (let i = historyForCtx.length - 1; i >= 0 && allocatedKeys.length < MAX_PER_CALL; i--) {
    const keys = historyForCtx[i].imageKeys || [];
    for (const k of keys) pushKey(k);
  }
  for (const key of historicalImageKeys) pushKey(key);
  const hydratedPartsByKey = new Map<string, { mimeType: string; data: string }>();
  let totalImageBytes = 0;
  let unavailable = 0;
  if (allocatedKeys.length > 0) {
    const bucket = (env as any).RIZZBOT_MEDIA;
    if (!bucket) {
      unavailable = allocatedKeys.length;
    } else {
      const loadedImages = await Promise.all(allocatedKeys.map(async (raw) => {
        const clean = raw.startsWith("r2:") ? raw.slice(3) : raw;
        if (clean.includes("..") || !(clean.startsWith(`chat/${uid}/`) || clean.startsWith(`quick/${uid}/`))) return null;
        try {
          const obj = await bucket.get(clean);
          if (!obj) return null;
          const buf = await obj.arrayBuffer();
          if (buf.byteLength > MAX_IMAGE_BYTES) return null;
          const bytes = new Uint8Array(buf);
          let bin = "";
          const CH = 0x8000;
          for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
          let mime = "image/webp";
          try { if ((obj as any).httpMetadata?.contentType) mime = (obj as any).httpMetadata.contentType; } catch { /* ignore */ }
          if (clean.endsWith(".png")) mime = "image/png";
          else if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) mime = "image/jpeg";
          return { raw, byteLength: buf.byteLength, part: { mimeType: mime, data: btoa(bin) } };
        } catch { return null; }
      }));
      for (const loaded of loadedImages) {
        if (!loaded || totalImageBytes + loaded.byteLength > MAX_IMAGE_BYTES) { unavailable++; continue; }
        totalImageBytes += loaded.byteLength;
        hydratedPartsByKey.set(loaded.raw, loaded.part);
      }
    }
  }
  // Chronological list of hydrated parts for single-turn Deck drafting
  const imageParts: Array<{ mimeType: string; data: string }> = [];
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
    if (part && (!historyForCtx.some((h) => h.imageKeys?.includes(k)))) imageParts.push(part);
  }
  const olderParts = allocatedKeys.filter((key) => !attachmentKeys.includes(key) && !historyForCtx.some((h) => h.imageKeys?.includes(key)))
    .map((key) => hydratedPartsByKey.get(key)).filter((part): part is { mimeType: string; data: string } => Boolean(part));
  imageParts.unshift(...olderParts);
  const currentTurnParts = attachmentKeys.map((k) => hydratedPartsByKey.get(k)).filter((x): x is { mimeType: string; data: string } => Boolean(x));

  const now = utcNowIso();
  const attemptBase = existingTurn ? (Number(existingTurn.attempt) || 1) + 1 : 1;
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


  const models = pickModels("regular");
  const sessionBase = `rizzbot-chat-${threadId}`;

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
      if (backgroundDraft && !committed) void db.prepare(`SELECT status, attempt FROM chat_turns WHERE id=? AND thread_id=? AND uid=?`).bind(turnId, threadId, uid).first().then((row: any) => {
        if (!row || row.status !== "drafting" || row.attempt !== attemptBase) turnAbort.abort();
      }).catch(() => {});
    }, 10_000);
    let committed = false;
    let assistantText = savedDraft ? String(existingTurn?.assistant_text || "") : "";
    let finalCard: any = null;
    let ledgerPatch: Array<{ id?: string; text: string; label?: string }> | null = null;
    let callsMade = 0;
    try {
      await send({ type: "accepted", turnId, attempt: attemptBase });
      if (unavailable > 0 && allocatedKeys.length > 0) {
        await send({ type: "status", code: "reading" });
      }

      const finishFailed = async (code: string, message: string) => {
        if (timedOut) { code = "timeout"; message = "That reply took too long. Retry to try again."; }
        try { await db.prepare(`UPDATE chat_turns SET status=CASE WHEN draft_request IS NOT NULL THEN 'draft_failed' ELSE 'failed' END, assistant_text=? WHERE id=? AND attempt=? AND status IN ('pending','drafting')`).bind(assistantText.slice(0, 8000), turnId, attemptBase).run(); } catch { /* ignore */ }
        await send({ type: "error", code, message });
      };

      if (savedDraft) {
        const { imageKeys, ...snapshot } = savedDraft;
        await generateDraft({ ...snapshot, env, apiKey, models, signal: turnAbort.signal,
          imageParts: (imageKeys || []).map((key: string) => hydratedPartsByKey.get(key)).filter(Boolean) });
        return;
      }

      // Explicit draft/refine actions bypass the conversational call
      if (action === "draft" || action === "refine") {
        await send({ type: "status", code: action === "draft" ? "drafting" : "refining" });
        await generateDraft({
          env, apiKey, sessionBase, models, kind: action === "draft" ? "full" : "revision",
          currentText: text, attachmentKeys, ref, refCard, imageParts, styleHints, threadNote, signal: turnAbort.signal,
          excerpts: historyForCtx.filter((h) => h.role === "user").map((h) => h.text).slice(-3),
        });
        return;
      }

      // Ordinary path: conversational call with capped tools & turn-anchored multimodal history
      const messages = buildConversationalMessages({
        ledger: ledgerEntries,
        threadNote,
        styleHints,
        vibe: userSettings.vibe,
        history: historyForCtx,
        currentText: text.trim() ? text : "(screenshots attached — respond to what is visible or ask what they want help with)",
        currentQuote: replyQuote,
      });
      const openAiMessages = withTurnImages(messages, historyForCtx, hydratedPartsByKey, currentTurnParts);
      if (olderParts.length) {
        openAiMessages.unshift({ role: "user", content: [
          { type: "text", text: "Earlier screenshots from this same chat, retained for reference. These precede the recent messages below." },
          ...olderParts.map((part) => ({ type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } })),
        ] });
      }
      if (unavailable) openAiMessages.push({ role: "user", content: `[Attachment availability: ${unavailable} screenshot(s) could not be loaded. Explain any missing visual context instead of guessing.]` });
      if (runningDraft) openAiMessages.unshift({ role: "user", content: `[Application status: reply options are still generating for an earlier message. Keep chatting normally. Current request being drafted (data): ${JSON.stringify(runningDraft.user_text).slice(0, 1000)}]` });
      const chatCandidates: ModelCandidate[] = [
        { model: models.chat.id, effort: models.chat.effort },
        { model: DEEPSEEK_ID, effort: "high" },
        { model: HY4_ID, effort: "high" },
      ];
      const activeTools: any[] = [THINK_DEEPER_TOOL, RECORD_FEEDBACK_TOOL];
      if (!runningDraft) activeTools.unshift(DRAFT_REPLIES_TOOL);
      if (userSettings.autoSaveMemory) activeTools.push(UPDATE_LEDGER_TOOL);

      const t0 = Date.now();
      callsMade = 1;
      const conv = await callConversationalStream({
        apiKey,
        sessionTag: sessionBase,
        candidates: chatCandidates,
        system: CHAT_SI_V1,
        messages: openAiMessages,
        tools: activeTools,
        signal: turnAbort.signal,
        onText: async (t) => {
          assistantText += t;
          await send({ type: "delta", text: t });
        },
      });
      telemetry(context, db, { endpoint: "opencode/thread", model: conv.model, latencyMs: Date.now() - t0, ok: true, uid });

      const draftCall = conv.toolCalls.find((c) => c.name === "draft_replies");
      const thinkCall = conv.toolCalls.find((c) => c.name === "think_deeper");
      const ledgerCall = userSettings.autoSaveMemory ? conv.toolCalls.find((c) => c.name === "update_ledger") : undefined;
      const feedbackCalls = conv.toolCalls.filter((c) => c.name === "record_feedback");

      if (feedbackCalls.length) {
        await persistChatFeedback(db, uid, feedbackCalls.map((c) => c.args));
      }

      if (ledgerCall) {
        try {
          ledgerPatch = validateLedgerPatchArgs(ledgerCall.args, ledgerEntries);
        } catch (err: any) {
          if (String(err?.message || "").includes("unknown ledger id") && Array.isArray((ledgerCall.args as any)?.upserts)) {
            try {
              const sanitized = {
                upserts: (ledgerCall.args as any).upserts.map((u: any) => (u && typeof u === "object" ? { ...u, id: undefined } : u)),
              };
              ledgerPatch = validateLedgerPatchArgs(sanitized, ledgerEntries);
            } catch { ledgerPatch = null; }
          } else {
            ledgerPatch = null;
          }
        }
      }

      // Safety net: explicit memory requests ("remember this", "my name is X",
      // "save it", "call me X") must never silently fail. If the conversational
      // model talked about saving without producing a valid patch, extract
      // deterministically with one cheap structured call.
      if (!ledgerPatch && userSettings.autoSaveMemory && EXPLICIT_MEMORY_RE.test(text)) {
        try {
          const extracted = await callMemoryExtract({
            apiKey,
            sessionTag: `${sessionBase}-memory`,
            signal: AbortSignal.any([turnAbort.signal, AbortSignal.timeout(4500)]),
            excerpts: [
              ...historyForCtx.filter((h) => h.role === "user").map((h) => h.text).slice(-3),
              text,
            ].filter(Boolean),
          });
          const validated = validateLedgerPatchArgs({ upserts: extracted }, ledgerEntries);
          if (validated.length > 0) {
            ledgerPatch = validated;
            telemetry(context, db, { endpoint: "opencode/thread-memory-fallback", model: SPARK_ID, latencyMs: 0, ok: true, uid });
          }
        } catch { /* fall through with no patch — never break the turn */ }
      }

      if (draftCall) {
        const scope = (draftCall.args as any)?.scope === "revision" ? "revision" : "full";
        const goal = typeof (draftCall.args as any)?.draft_goal === "string" ? (draftCall.args as any).draft_goal : text.slice(0, 200);
        const relationshipStage = sanitizeRelationshipStage((draftCall.args as any)?.relationship_stage);
        const privateGoal = typeof (draftCall.args as any)?.private_goal === "string" && (draftCall.args as any).private_goal.trim()
          ? (draftCall.args as any).private_goal.trim().slice(0, 500)
          : undefined;
        const effectiveRef = ref || (scope === "revision" && latestHistoryCardTurnId ? { sourceTurnId: latestHistoryCardTurnId } : undefined);
        const effectiveRefCard = refCard || (scope === "revision" ? latestHistoryCard : null);

        if (scope === "revision" && !effectiveRefCard) {
          // Graceful fallback: no prior card exists, escalate conversationally at xhigh
          callsMade = 2;
          await send({ type: "status", code: "thinking" });
          await runThinkContinuation("xhigh");
          await commitTurn();
          return;
        }

        const rawDepth = (draftCall.args as any)?.depth;
        const revDepth = typeof rawDepth === "string" && VALID_REV_DEPTHS.has(rawDepth) ? rawDepth : undefined;
        const draftEffort = scope === "revision" ? revDepth : undefined;
        await send({ type: "status", code: scope === "full" ? "drafting" : "refining" });
        await generateDraft({
          env, apiKey, sessionBase, models, kind: scope,
          currentText: text, attachmentKeys, ref: effectiveRef, refCard: effectiveRefCard, imageParts, styleHints, threadNote, signal: turnAbort.signal, draftGoal: goal,
          relationshipStage, privateGoal,
          effort: draftEffort,
          excerpts: historyForCtx.filter((h) => h.role === "user").map((h) => h.text).slice(-4),
        });
        return;
      }

      // Think-deeper escalation: one prose continuation at the requested tier,
      // no tools, inside the existing 2-call cap.
      if (thinkCall) {
        let tier: ThinkTier;
        try {
          tier = validateThinkDeeperArgs(thinkCall.args);
        } catch {
          await finishFailed("upstream", "Couldn’t finish that reply.");
          return;
        }
        callsMade = 2;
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
            apiKey,
            sessionTag: `${sessionBase}-deeper`,
            candidates: [
              { model: SPARK_ID, effort: tier },
              { model: DEEPSEEK_ID, effort: "high" },
              { model: HY4_ID, effort: "high" },
            ],
            system: CHAT_SI_V1,
            messages: assistantText.trim()
              ? [
                  ...openAiMessages,
                  { role: "assistant", content: assistantText },
                  { role: "user", content: "[INTERNAL CONTINUATION — never mention this cue. Pick up directly after the bubble you just sent with your full answer, split into 1–3 natural short bubbles separated by blank lines. Do NOT re-greet, re-validate, or repeat what you already said.]" },
                ]
              : [...openAiMessages, { role: "assistant", content: "(thinking it through — now answer directly)" }],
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

      // Tool call without a complete answer (e.g. update_ledger or record_feedback only, or a short "locking that in" preamble): run one continuation with tools disabled
      const needsToolContinuation =
        !finalCard &&
        callsMade < 2 &&
        !assistantText.trim();
      if (needsToolContinuation) {
        callsMade = 2;
        const t1 = Date.now();
        try {
          let firstContDelta = true;
          const contMessages = assistantText.trim()
            ? [
                ...openAiMessages,
                { role: "assistant", content: assistantText },
                { role: "user", content: "[INTERNAL: the memory/feedback tool completed. Now give your actual, direct response to the user in your normal voice — do NOT repeat 'locking that in' or narrate saving again.]" },
              ]
            : [...openAiMessages, { role: "assistant", content: "(noted — now reply directly to the user in your normal voice, acknowledging naturally if you saved something or noted their feedback)" }];
          const cont = await callConversationalStream({
            apiKey,
            sessionTag: `${sessionBase}-cont`,
            candidates: chatCandidates,
            system: CHAT_SI_V1,
            messages: contMessages,
            signal: turnAbort.signal,
            onText: async (t) => {
              if (firstContDelta) {
                const { emit, started } = formatContinuationStart(assistantText, t);
                if (!started) return;
                firstContDelta = false;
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
          if (!assistantText.trim()) { await finishFailed("upstream", "Couldn’t finish that reply."); return; }
        }
      }

      if (!assistantText.trim() && !finalCard) {
        await finishFailed("upstream", "Couldn’t finish that reply.");
        return;
      }
      await commitTurn();

      async function generateDraft(args: Parameters<typeof runDraft>[0]) {
        const { env: _env, apiKey: _key, models: _models, signal: _signal, imageParts: _images, ...snapshot } = args;
        const imageKeys = [
          ...allocatedKeys.filter((key) => !attachmentKeys.includes(key) && !historyForCtx.some((h) => h.imageKeys?.includes(key))),
          ...historyForCtx.flatMap((h) => h.imageKeys || []), ...attachmentKeys,
        ].filter((key, index, all) => hydratedPartsByKey.has(key) && all.indexOf(key) === index);
        const stored = savedDraft || { ...snapshot, imageKeys };
        const write = await db.prepare(`UPDATE chat_turns SET status='drafting', assistant_text=?, draft_request=? WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status='pending'`)
          .bind(assistantText.slice(0, 8000), JSON.stringify(stored), turnId, threadId, uid, attemptBase).run();
        if (!write.meta?.changes) throw new Error("Draft was cancelled before starting");
        backgroundDraft = true;
        await send({ type: "draft_started", turn: { id: turnId, threadId, assistantText, status: "drafting", attempt: attemptBase } });
        const generation = runDraft(args);
        const commentaryAbort = new AbortController();
        const commentaryMessages = withTurnImages(buildConversationalMessages({ ledger: ledgerEntries, threadNote, vibe: userSettings.vibe,
          history: historyForCtx, currentText: text, currentQuote: replyQuote }), historyForCtx, hydratedPartsByKey, currentTurnParts);
        if (assistantText.trim()) commentaryMessages.push({ role: "assistant", content: assistantText });
        commentaryMessages.push({ role: "user", content: BACKGROUND_DRAFT_CUE });
        let firstDelta = true;
        const commentary = callConversationalStream({ apiKey, sessionTag: `${sessionBase}-while-drafting`,
          candidates: [{ model: models.chat.id, effort: models.chat.effort }], system: CHAT_SI_V1,
          messages: commentaryMessages, signal: AbortSignal.any([turnAbort.signal, commentaryAbort.signal]),
          onText: async (text) => {
            const chunk = firstDelta ? formatContinuationStart(assistantText, text).emit : text;
            if (!chunk) return;
            firstDelta = false;
            assistantText += chunk;
            await send({ type: "delta", text: chunk });
          },
        }).catch(() => {}).then(async () => {
          await db.prepare(`UPDATE chat_turns SET assistant_text=? WHERE id=? AND attempt=? AND status='drafting'`).bind(assistantText.slice(0, 8000), turnId, attemptBase).run().catch(() => {});
        });
        let result: Awaited<ReturnType<typeof runDraft>>;
        try { result = await generation; }
        finally { commentaryAbort.abort(); await commentary; }
        if (!result.ok) { await finishFailed(result.code || "upstream", result.message || "Couldn’t finish those options. Try again."); return; }
        finalCard = result.card;
        await commitTurn();
      }

      async function commitTurn() {
        const cardJson = finalCard ? JSON.stringify({ v: 1, ...finalCard }) : null;
        const now = utcNowIso();
        const persistedText = assistantText.slice(0, 8000);
        const results = await db.batch([
          db.prepare(`UPDATE chat_turns SET assistant_text=?, card_json=?, status='complete'
            WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status IN ('pending','drafting')
              AND EXISTS (SELECT 1 FROM chat_threads WHERE id=? AND uid=? AND deleting_at IS NULL)`)
            .bind(persistedText, cardJson, turnId, threadId, uid, attemptBase, threadId, uid),
          db.prepare(`UPDATE chat_threads SET updated_at=? WHERE id=? AND uid=? AND deleting_at IS NULL
            AND EXISTS (SELECT 1 FROM chat_turns WHERE id=? AND attempt=? AND status='complete')`)
            .bind(now, threadId, uid, turnId, attemptBase),
        ]);
        if (!results[0]?.meta?.changes) {
          await send({ type: "error", code: "conflict", message: "Couldn’t send your message. Try again." });
          return;
        }
        committed = true;
        let memoryNotice = EXPLICIT_MEMORY_RE.test(text) && userSettings.autoSaveMemory && !ledgerPatch?.length
          ? "Your reply is ready, but memory could not be saved. You can add it in Settings → Memory." : undefined;
        if (ledgerPatch?.length && (await loadUserSettings(db, uid)).autoSaveMemory) {
          const merged = [...ledgerEntries];
          for (const patch of ledgerPatch) {
            if (patch.id) {
              const index = merged.findIndex((entry) => entry.id === patch.id);
              if (index >= 0) merged[index] = { ...merged[index], text: patch.text, label: patch.label ?? merged[index].label };
            } else if (merged.length < 40 && !merged.some((entry) => entry.text.trim().toLowerCase() === patch.text.trim().toLowerCase())) {
              merged.push({ id: crypto.randomUUID(), text: patch.text, label: patch.label, source: "agent" });
            }
          }
          if (merged.length === ledgerEntries.length && ledgerEntries.length >= 40 && ledgerPatch.some((patch) => !patch.id && !ledgerEntries.some((entry) => entry.text.trim().toLowerCase() === patch.text.trim().toLowerCase()))) {
            memoryNotice = "Memory is full. Remove an entry in Settings → Memory to save more.";
          }
          try {
            const memoryWrite = await db
              .prepare(`INSERT INTO chat_ledgers (uid, entries_json, revision, updated_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(uid) DO UPDATE SET entries_json=excluded.entries_json, revision=excluded.revision, updated_at=excluded.updated_at WHERE chat_ledgers.revision=?`)
              .bind(uid, JSON.stringify(merged), ledgerRevision + 1, now, ledgerRevision)
              .run();
            if (!memoryWrite.meta?.changes) memoryNotice = "Memory changed while you were chatting. Review it in Settings → Memory before saving this fact.";
          } catch { memoryNotice = "Your reply is ready, but memory could not be saved. You can add it in Settings → Memory."; }
        }
        // Emit `done` immediately after persistence so the UI settles with zero wait for auto-titling.
        await send({
          type: "done",
          turn: {
            memoryNotice,
            id: turnId, threadId, userText: text, attachments: attachmentKeys,
            ref: ref && ref.sourceTurnId ? ref : undefined,
            replyQuote: replyQuote || undefined,
            assistantText: persistedText, card: finalCard || undefined, status: "complete", attempt: attemptBase,
          },
        });
        // Quiet post-turn background memory pass (like Claude): files durable user-stated facts without interrupting replies.
        if (userSettings.autoSaveMemory && !ledgerPatch?.length && text.trim().length >= 2) {
          const bgJob = maybeExtractBackgroundMemory({
            apiKey,
            db,
            uid,
            threadId,
            priorAssistantText: String(historyChrono.at(-1)?.assistant_text || "").slice(0, 300),
            userText: text.slice(0, 1200),
            assistantText: persistedText.slice(0, 600),
          }).catch(() => {});
          if (typeof context?.waitUntil === "function") context.waitUntil(bgJob);
        }
        // Generate/refresh thread title after `done` so Turn 1 never hangs 1-2.8s at the end of a reply.
        if (!turnAbort.signal.aborted) {
          const updatedTitle = await maybeAutoTitleThread({ apiKey, db, uid, threadId, thread, historyChrono, text, assistantText: persistedText, signal: turnAbort.signal });
          if (updatedTitle) {
            await send({ type: "title", threadId, title: updatedTitle });
          }
        }
      }
    } catch (e: any) {
      if (committed) return;
      const msg = String(e?.message || "upstream");
      if (turnAbort.signal.aborted) {
        try { await db.prepare(`UPDATE chat_turns SET status=CASE WHEN draft_request IS NOT NULL THEN 'draft_failed' ELSE 'failed' END WHERE id=? AND attempt=? AND status IN ('pending','drafting')`).bind(turnId, attemptBase).run(); } catch { /* ignore */ }
        await send({ type: "error", code: timedOut ? "timeout" : "aborted", message: timedOut ? "That reply took too long. Retry to try again." : "Stopped." });
      } else if (/HTTP (402|429)\b/.test(msg) || msg.toLowerCase().includes("allowance") || msg.toLowerCase().includes("quota")) {
        telemetry(context, db, { endpoint: "opencode/thread", model: models.chat.id, latencyMs: 0, ok: false, error: msg.slice(0, 300), uid });
        try { await db.prepare(`UPDATE chat_turns SET status=CASE WHEN draft_request IS NOT NULL THEN 'draft_failed' ELSE 'failed' END WHERE id=? AND attempt=? AND status IN ('pending','drafting')`).bind(turnId, attemptBase).run(); } catch { /* ignore */ }
        await send({ type: "error", code: "allowance", message: "Chat is at its usage limit. Try again later." });
      } else {
        telemetry(context, db, { endpoint: "opencode/thread", model: models.chat.id, latencyMs: 0, ok: false, error: msg.slice(0, 300), uid });
        try { await db.prepare(`UPDATE chat_turns SET status=CASE WHEN draft_request IS NOT NULL THEN 'draft_failed' ELSE 'failed' END WHERE id=? AND attempt=? AND status IN ('pending','drafting')`).bind(turnId, attemptBase).run(); } catch { /* ignore */ }
        await send({ type: "error", code: "upstream", message: "Couldn’t finish that reply." });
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
    ref?: ThreadRef; refCard?: any; imageParts: Array<{ mimeType: string; data: string }>;
    styleHints: string; threadNote: string; draftGoal?: string; signal: AbortSignal;
    relationshipStage?: string; privateGoal?: string;
    effort?: string; excerpts?: string[];
  }): Promise<{ ok: boolean; card?: any; preamble?: string; code?: string; message?: string; modelUsed?: string }> {
    try {
      if (args.kind === "revision") {
        if (!args.ref?.sourceTurnId || !args.refCard) return { ok: false, code: "invalid_input", message: "That reply is no longer available." };
        const src = resolveSourceCardText(args.refCard, args.ref);
        if (!src || !src.optionText) return { ok: false, code: "invalid_input", message: "That reply is no longer available." };
        const { getSystemFor, buildRevisionUserData } = await import("../../lib/chatEngine");
        const userData = buildRevisionUserData({
          currentRequest: args.currentText.trim() || (args.draftGoal || "Revise this reply"),
          draftGoal: args.draftGoal,
          sourceOptionText: src.optionText,
          sourceTone: args.ref.tone,
          sourceBubbleText: src.bubbleText,
          styleHints: args.styleHints,
        });
        const revEffort = args.effort ?? args.models.draftRev.effort;
        const candidates: ModelCandidate[] = [
          { model: SPARK_ID, effort: revEffort },
          { model: DEEPSEEK_ID, effort: "high" },
          { model: HY4_ID, effort: "high" },
        ];
        const { json: raw, modelUsed } = await callDraftJson({
          apiKey: args.apiKey, sessionTag: `${args.sessionBase}-draft`, candidates,
          system: getSystemFor("revision"), userData, imageParts: args.imageParts, signal: args.signal, validate: validateRevisionCard,
        });
        validateRevisionCard(raw);
        const card = {
          kind: "revision" as const,
          sourceTurnId: args.ref.sourceTurnId,
          sourceTone: args.ref.tone,
          sourceOptionIndex: args.ref.optionIndex ?? 0,
          sourceBubbleIndex: typeof args.ref.bubbleIndex === "number" ? args.ref.bubbleIndex : undefined,
          variations: (raw as any).variations.map((v: any) => ({
            bubbles: (v.bubbles as any[]).map((b: any) => ({
              text: String(b.text).trim(),
              replyTo: typeof b.replyTo === "string" && b.replyTo.trim() ? b.replyTo.trim() : null,
            })),
          })),
        };
        // Line-only scope: reconstruct untouched lines exact from the source option
        if (typeof args.ref.bubbleIndex === "number" && src.bubbleText) {
          const srcBubbles = src.optionText.split("\n").filter(Boolean);
          const idx = args.ref.bubbleIndex;
          if (srcBubbles.length > 1 && idx >= 0 && idx < srcBubbles.length) {
            card.variations = card.variations.map((v: any) => {
              if (v.bubbles.length !== 1) return v;
              const patched = srcBubbles.map((line, i) => ({
                text: i === idx ? v.bubbles[0].text : line,
                replyTo: i === idx ? v.bubbles[0].replyTo : null,
              }));
              return { bubbles: patched };
            });
          }
        }
        return { ok: true, card, modelUsed };
      }
      const { getSystemFor, buildDraftUserData } = await import("../../lib/chatEngine");
      const excerpts = (args.excerpts || []).map((s) => s.trim()).filter(Boolean).slice(-4);
      const userData = buildDraftUserData({
        currentRequest: args.currentText.trim() || (args.draftGoal || "What should I text back?"),
        draftGoal: args.draftGoal,
        privateGoal: args.privateGoal,
        relationshipStage: args.relationshipStage,
        threadNote: args.threadNote || undefined,
        exchangeExcerpts: excerpts,
        styleHints: args.styleHints,
        screenshotCount: args.imageParts.length,
      });
      const deckEffort = args.effort ?? args.models.draftFull.effort;
      const candidates: ModelCandidate[] = [
        { model: SPARK_ID, effort: deckEffort },
        { model: DEEPSEEK_ID, effort: "high" },
        { model: HY4_ID, effort: "high" },
      ];
      const { json: raw, modelUsed } = await callDraftJson({
        apiKey: args.apiKey, sessionTag: `${args.sessionBase}-draft`, candidates,
        system: getSystemFor("deck"), userData, imageParts: args.imageParts, signal: args.signal, validate: validateQuickV2Payload,
      });
      validateQuickV2Payload(raw as Record<string, unknown>);
      return { ok: true, card: { kind: "deck" as const, ...(raw as object) }, modelUsed };
    } catch (e: any) {
      const msg = String(e?.message || "draft failed");
      telemetry(context, db, { endpoint: "opencode/thread-draft", model: args.models.draftFull.id, latencyMs: 0, ok: false, error: msg.slice(0, 300), uid });
      if (/HTTP (402|429)\b/.test(msg) || msg.toLowerCase().includes("quota") || msg.toLowerCase().includes("allowance")) {
        return { ok: false, code: "allowance", message: "Chat is at its usage limit. Try again later." };
      }
      return { ok: false, code: "upstream", message: "Couldn’t finish that reply." };
    }
  }

  /** Attach hydrated R2 images onto the exact historical & current user turns so the model sees multi-turn images natively. */
  function withTurnImages(
    msgs: Array<{ role: string; content: string }>,
    hist: Array<{ role: "user" | "assistant"; text: string; imageKeys?: string[] }>,
    partsMap: Map<string, { mimeType: string; data: string }>,
    curParts: Array<{ mimeType: string; data: string }>
  ) {
    const slicedHist = hist;
    const offset = Math.max(0, msgs.length - slicedHist.length - 1);
    const toDataUrl = (mime: string, d: string) => (d.startsWith("data:") ? d : `data:${mime || "image/webp"};base64,${d}`);
    const toPart = (p: { mimeType: string; data: string }) => ({ type: "image_url", image_url: { url: toDataUrl(p.mimeType, p.data) } });
    return msgs.map((m, idx) => {
      let parts: Array<{ mimeType: string; data: string }> = [];
      if (idx === msgs.length - 1) {
        parts = curParts;
      } else if (idx >= offset && idx < offset + slicedHist.length) {
        const h = slicedHist[idx - offset];
        if (h.role === "user" && h.imageKeys?.length) {
          parts = h.imageKeys.map((k) => partsMap.get(k)).filter((x): x is { mimeType: string; data: string } => Boolean(x));
        }
      }
      if (!parts.length) return { role: m.role, content: m.content };
      const content: any[] = parts.slice(0, MAX_IMAGES).map(toPart);
      content.push({ type: "text", text: m.content });
      return { role: m.role, content };
    });
  }

  /** Persist conversational feedback from `record_feedback` tool calls into D1 `feedback`. */
  async function persistChatFeedback(d1: any, userUid: string, items: any[]): Promise<void> {
    if (!items.length) return;
    try {
      await d1.prepare(`INSERT OR IGNORE INTO users (anon_id) VALUES (?)`).bind(userUid).run();
      const row = (await d1.prepare(`SELECT id FROM users WHERE anon_id = ?`).bind(userUid).first()) as any;
      const dbUserId = row?.id;
      if (!dbUserId) return;
      for (const item of items.slice(0, 3)) {
        const s = item?.sentiment;
        const rating = s === "helpful" || s === "positive" ? 1 : s === "off" || s === "negative" ? -1 : 0;
        if (!rating) continue;
        const tone = typeof item?.tone === "string" && item.tone.trim() ? item.tone.trim().slice(0, 32) : "general";
        const noteRaw = typeof item?.note === "string" ? item.note : typeof item?.reason === "string" ? item.reason : "";
        const reason = noteRaw.trim().slice(0, 240);
        await d1
          .prepare(`INSERT INTO feedback (user_id, source, suggestion_type, rating, metadata) VALUES (?, 'chat_conversation', ?, ?, ?)`)
          .bind(dbUserId, tone, rating, reason ? JSON.stringify({ reason }) : null)
          .run();
      }
    } catch { /* non-blocking telemetry */ }
  }

  /** Refresh thread title on Turn 1 and every 4 turns thereafter unless manually renamed. */
  async function maybeAutoTitleThread(opts: {
    apiKey: string; db: any; uid: string; threadId: string;
    thread: { title?: string; title_manual?: number };
    historyChrono: any[]; text: string; assistantText: string; signal: AbortSignal;
  }): Promise<string | undefined> {
    if (opts.thread?.title_manual) return undefined;
    const turnCount = opts.historyChrono.length + 1;
    const isDefaultTitle = !opts.thread?.title || opts.thread.title === "New chat";
    if (!(turnCount === 1 || isDefaultTitle || turnCount % 4 === 0)) return undefined;
    const titleAbort = new AbortController();
    const timer = setTimeout(() => titleAbort.abort(), 2800);
    const onOuterAbort = () => titleAbort.abort();
    opts.signal.addEventListener?.("abort", onOuterAbort);
    try {
      const recent = opts.historyChrono
        .slice(-3)
        .map((r: any) => `User: ${String(r.user_text || "").slice(0, 140)}\nKai: ${String(r.assistant_text || "").slice(0, 140)}`)
        .join("\n");
      const snippet = [recent, `User: ${opts.text.slice(0, 220)}`, `Kai: ${opts.assistantText.slice(0, 220)}`].filter(Boolean).join("\n");
      let raw = "";
      await callConversationalStream({
        apiKey: opts.apiKey,
        sessionTag: `rizzbot-title-${opts.threadId}`,
        candidates: [
          { model: SPARK_ID, effort: "minimal" },
          { model: DEEPSEEK_ID, effort: "none" },
          { model: HY4_ID, effort: "high" },
        ],
        system: "Write a crisp 2 to 5 word title for this dating/texting advice thread. Return ONLY plain title text — no quotes, no trailing period, no markdown.",
        messages: [{ role: "user", content: snippet.slice(0, 1000) }],
        signal: titleAbort.signal,
        onText: async (t) => { raw += t; },
      });
      let cleaned = raw
        .split("\n")[0]
        .replace(/^["'“”‘’*#\-:\s]+|["'“”‘’.!?\s]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const words = cleaned.split(" ").filter(Boolean);
      if (words.length > 6) cleaned = words.slice(0, 5).join(" ");
      cleaned = cleaned.slice(0, 56).trim();
      if (!cleaned || cleaned.toLowerCase() === "new chat" || cleaned === opts.thread?.title) return undefined;
      await opts.db
        .prepare(`UPDATE chat_threads SET title=?, updated_at=? WHERE id=? AND uid=? AND COALESCE(title_manual,0)=0`)
        .bind(cleaned, utcNowIso(), opts.threadId, opts.uid)
        .run();
      return cleaned;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener?.("abort", onOuterAbort);
    }
  }

  /** Background post-turn memory extractor: quietly files durable user-stated facts into chat_ledgers. */
  async function maybeExtractBackgroundMemory(opts: {
    apiKey: string; db: any; uid: string; threadId: string;
    priorAssistantText: string; userText: string; assistantText: string;
  }): Promise<void> {
    const bgAbort = new AbortController();
    const timer = setTimeout(() => bgAbort.abort(), 4500);
    try {
      const { entries: existing, revision } = await loadLedger(opts.db, opts.uid);
      const existingList = existing.length
        ? existing.map((e) => `- [${e.id}${e.source === "user" ? " (protected)" : ""}] ${e.text}`).join("\n")
        : "(none yet)";
      const prompt = [
        `Existing memories:\n${existingList}`,
        opts.priorAssistantText ? `Previous assistant message: ${opts.priorAssistantText}` : "",
        `User message: ${opts.userText}`,
        `Assistant reply: ${opts.assistantText}`,
      ].filter(Boolean).join("\n\n");
      let raw = "";
      await callConversationalStream({
        apiKey: opts.apiKey,
        sessionTag: `rizzbot-mem-${opts.threadId}`,
        candidates: [
          { model: SPARK_ID, effort: "minimal" },
          { model: DEEPSEEK_ID, effort: "none" },
          { model: HY4_ID, effort: "high" },
        ],
        system: `Extract ONLY genuinely new or corrected durable facts the user directly stated about themselves, someone important in their dating life, or a standing preference (e.g. their name, a crush's name + context, relationship goal).
Do NOT extract temporary moods, guesses, assistant advice, or anything already covered in Existing memories.
To update an existing non-protected memory when the user corrects it, include its exact "id"; otherwise omit "id".
Return strict JSON only: {"upserts":[{"id":"optional existing id","text":"concise fact","label":"1-2 word label"}]}.
If nothing new or corrected is worth remembering, return {"upserts":[]}. Max 2 items.`,
        messages: [{ role: "user", content: prompt }],
        signal: bgAbort.signal,
        onText: async (t) => { raw += t; },
      });
      const parsed = cleanJsonObject(raw) as any;
      const upserts = Array.isArray(parsed?.upserts) ? parsed.upserts.slice(0, 2) : [];
      if (!upserts.length) return;
      const lowerExisting = new Set(existing.map((e) => e.text.trim().toLowerCase()));
      const merged = [...existing];
      let changed = 0;
      for (const u of upserts) {
        const fact = typeof u?.text === "string" ? u.text.trim().slice(0, 250) : "";
        if (!fact) continue;
        const label = typeof u?.label === "string" && u.label.trim() ? u.label.trim().slice(0, 40) : undefined;
        const targetId = typeof u?.id === "string" && u.id.trim() ? u.id.trim() : undefined;
        const idx = targetId ? merged.findIndex((e) => e.id === targetId && e.source !== "user") : -1;
        if (targetId && idx < 0) continue;
        if (idx >= 0) {
          if (merged[idx].text.trim().toLowerCase() === fact.toLowerCase()) continue;
          merged[idx] = { ...merged[idx], text: fact, label: label ?? merged[idx].label };
          lowerExisting.add(fact.toLowerCase());
          changed++;
        } else if (!lowerExisting.has(fact.toLowerCase()) && merged.length < 40) {
          merged.push({ id: crypto.randomUUID(), text: fact, label, source: "agent" });
          lowerExisting.add(fact.toLowerCase());
          changed++;
        }
      }
      if (!changed || !(await loadUserSettings(opts.db, opts.uid)).autoSaveMemory) return;
      await opts.db
        .prepare(`INSERT INTO chat_ledgers (uid, entries_json, revision, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(uid) DO UPDATE SET entries_json=excluded.entries_json, revision=excluded.revision, updated_at=excluded.updated_at WHERE chat_ledgers.revision=?`)
        .bind(opts.uid, JSON.stringify(merged), revision + 1, utcNowIso(), revision)
        .run();
    } catch {
      /* non-blocking background pass */
    } finally {
      clearTimeout(timer);
    }
  }

  function replayCompletedTurn(row: any, corsHdrs: Record<string, string>) {
    const { readable: r2, writable: w2 } = new TransformStream();
    const wr = w2.getWriter();
    const enc = new TextEncoder();
    (async () => {
      try {
        await wr.write(enc.encode(JSON.stringify({ type: "accepted", turnId: row.id, attempt: row.attempt }) + "\n"));
        let card: any = undefined;
        if (row.card_json) { try { card = JSON.parse(row.card_json); } catch { card = undefined; } }
        let savedQuote: ReplyQuoteWire | undefined = undefined;
        if (row.reply_quote) { try { savedQuote = JSON.parse(row.reply_quote); } catch { savedQuote = undefined; } }
        const savedRef = row.ref_source_turn_id ? {
          sourceTurnId: row.ref_source_turn_id,
          tone: row.ref_tone || undefined,
          optionIndex: row.ref_option_index ?? undefined,
          bubbleIndex: row.ref_bubble_index ?? undefined,
        } : undefined;
        await wr.write(enc.encode(JSON.stringify({ type: "done", turn: {
          id: row.id, threadId: row.thread_id, userText: row.user_text, attachments: parseAttachments(row.attachments),
          ...(savedRef ? { ref: savedRef } : {}),
          ...(savedQuote ? { replyQuote: savedQuote } : {}),
          assistantText: row.assistant_text || "", card, status: "complete", attempt: row.attempt,
        } }) + "\n"));
      } finally { try { await wr.close(); } catch { /* ignore */ } }
    })();
    return new Response(r2, { status: 200, headers: corsHdrs });
  }

  async function handleIncognito(args: { env: any; apiKey: string; uid: string; body: any; cors: Record<string, string>; corsBase: Record<string, string> }) {
    const { apiKey: key, uid: incUid, body: b, cors: ndCors, corsBase: jsonCors } = args;
    if (b?.ledger || (b?.tools && b.tools.length)) {
      return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...jsonCors, "Content-Type": "application/json" });
    }
    const text = typeof b?.text === "string" ? b.text : "";
    if (!text.trim() && (!Array.isArray(b?.images) || b.images.length === 0)) {
      return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...jsonCors, "Content-Type": "application/json" });
    }
    if (text.length > MAX_TEXT) return errJson("invalid_input", "Couldn’t send your message. Try again.", 400, { ...jsonCors, "Content-Type": "application/json" });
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
            ...(typeof t.cardSummary === "string" && t.cardSummary.trim() ? { cardSummary: t.cardSummary.slice(0, 1800) } : {}),
            ...(t.replyQuote && typeof t.replyQuote === "object" && typeof t.replyQuote.text === "string"
              ? { replyQuote: { author: String(t.replyQuote.author || "Message").slice(0, 40), text: String(t.replyQuote.text).slice(0, 400) } }
              : {}),
          }))
      : [];
    const { parts } = inlineImagesToParts(b?.images);
    // Referenced card (untrusted context only)
    let refCardText = "";
    if (b?.ref && typeof b.ref === "object" && b.ref.card && typeof b.ref.card === "object") {
      refCardText = summarizeCardForContext(b.ref.card).slice(0, 1800);
    }
    const [{ entries }, styleHints, incSettings] = await Promise.all([
      loadLedger(db, incUid),
      loadStyleHints(db, incUid).catch(() => ""),
      loadUserSettings(db, incUid),
    ]);
    const models = pickModels("incognito");
    const incSessionTag = typeof b?.sessionId === "string" && b.sessionId ? `rizzbot-chat-${b.sessionId}` : `rizzbot-chat-inc-${Date.now()}`;
    const messages = buildConversationalMessages({
      ledger: entries, threadNote: "", styleHints, vibe: incSettings.vibe,
      history: [...prior, ...(refCardText ? [{ role: "assistant" as const, text: refCardText }] : [])],
      currentText: (text.trim() ? text : "(screenshots attached — respond to what is visible or ask what they want help with)") + (b?.draftInProgress ? "\n[Application status: earlier reply options are generating in the background. Continue the conversation normally.]" : ""),
      currentQuote: incReplyQuote,
    });
    const openAiMessages = (() => {
      if (!parts.length) return messages.map((m) => ({ role: m.role, content: m.content }));
      const out = messages.map((m) => ({ role: m.role, content: m.content as any }));
      const idx = out.map((m) => m.role).lastIndexOf("user");
      const toDataUrl = (mime: string, d: string) => (d.startsWith("data:") ? d : `data:${mime};base64,${d}`);
      const content: any[] = parts.map((p) => ({ type: "image_url", image_url: { url: toDataUrl(p.mimeType, p.data) } }));
      content.push({ type: "text", text: out[idx]?.content || "" });
      if (idx >= 0) out[idx] = { role: "user", content };
      return out;
    })();

    const runIncRevision = async (revRef: any, sig: AbortSignal, goal?: string) => {
      const card = revRef?.card;
      const refObj: ThreadRef = {
        sourceTurnId: typeof revRef?.sourceTurnId === "string" ? revRef.sourceTurnId : undefined,
        tone: typeof revRef?.tone === "string" ? revRef.tone : undefined,
        optionIndex: typeof revRef?.optionIndex === "number" ? revRef.optionIndex : 0,
        bubbleIndex: typeof revRef?.bubbleIndex === "number" ? revRef.bubbleIndex : undefined,
      };
      const src = resolveSourceCardText(card, refObj);
      const sourceOptionText = src?.optionText || summarizeCardForContext(card).slice(0, 1200);
      if (!sourceOptionText) throw new Error("missing_source");
      const { getSystemFor, buildRevisionUserData } = await import("../../lib/chatEngine");
      const userData = buildRevisionUserData({
        currentRequest: text.trim() || goal || "Revise this reply",
        draftGoal: goal,
        sourceOptionText,
        sourceTone: refObj.tone,
        sourceBubbleText: src?.bubbleText,
        styleHints,
      });
      const { json: raw } = await callDraftJson({
        apiKey: key,
        sessionTag: `${incSessionTag}-draft`,
        candidates: [{ model: models.draftRev.id, effort: models.draftRev.effort }, { model: HY4_ID, effort: "high" }],
        system: getSystemFor("revision"),
        userData,
        imageParts: parts,
        signal: sig,
        validate: validateRevisionCard,
      });
      validateRevisionCard(raw);
      const revCard: any = {
        kind: "revision",
        sourceTurnId: refObj.sourceTurnId,
        sourceTone: refObj.tone,
        sourceOptionIndex: refObj.optionIndex ?? 0,
        sourceBubbleIndex: refObj.bubbleIndex,
        variations: (raw as any).variations.map((v: any) => ({
          bubbles: (v.bubbles as any[]).map((bb: any) => ({
            text: String(bb.text).trim(),
            replyTo: typeof bb.replyTo === "string" && bb.replyTo.trim() ? bb.replyTo.trim() : null,
          })),
        })),
      };
      if (typeof refObj.bubbleIndex === "number" && src?.bubbleText) {
        const srcBubbles = src.optionText.split("\n").filter(Boolean);
        const bi = refObj.bubbleIndex;
        if (srcBubbles.length > 1 && bi >= 0 && bi < srcBubbles.length) {
          revCard.variations = revCard.variations.map((v: any) =>
            v.bubbles.length !== 1
              ? v
              : { bubbles: srcBubbles.map((line, i) => ({ text: i === bi ? v.bubbles[0].text : line, replyTo: i === bi ? v.bubbles[0].replyTo : null })) }
          );
        }
      }
      return revCard;
    };

    const incTurnId = typeof b?.turnId === "string" && b.turnId ? b.turnId : `inc-${crypto.randomUUID()}`;
    const actionInc = b?.action === "draft" || b?.action === "refine" ? b.action : undefined;
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    const send = async (o: any) => { try { await writer.write(encoder.encode(JSON.stringify(o) + "\n")); } catch { /* gone */ } };
    (async () => {
      const turnAbort = new AbortController();
      const onReqAbort = () => turnAbort.abort();
      request.signal?.addEventListener?.("abort", onReqAbort);
      const killer = setTimeout(() => turnAbort.abort(), GENERATION_DEADLINE_MS);
      const ping = setInterval(() => { void send({ type: "ping", ts: Date.now() }); }, 10_000);
      let full = "";
      const runIncDraft = async <T,>(generate: () => Promise<T>): Promise<T> => {
        await send({ type: "draft_started", turn: { id: incTurnId, assistantText: full, status: "drafting" } });
        const generation = generate();
        const commentaryAbort = new AbortController();
        let firstDelta = true;
        const commentary = callConversationalStream({ apiKey: key, sessionTag: `${incSessionTag}-while-drafting`,
          candidates: [{ model: models.chat.id, effort: models.chat.effort }], system: CHAT_SI_V1,
          messages: [...openAiMessages, ...(full ? [{ role: "assistant", content: full }] : []), { role: "user", content: BACKGROUND_DRAFT_CUE }],
          signal: AbortSignal.any([turnAbort.signal, commentaryAbort.signal]),
          onText: async (text) => {
            const chunk = firstDelta ? formatContinuationStart(full, text).emit : text;
            if (!chunk) return;
            firstDelta = false;
            full += chunk;
            await send({ type: "delta", text: chunk });
          },
        }).catch(() => {});
        try { return await generation; }
        finally { commentaryAbort.abort(); await commentary; }
      };
      try {
        await send({ type: "accepted", turnId: incTurnId, incognito: true });
        if (actionInc === "draft" || actionInc === "refine") {
          await send({ type: "status", code: actionInc === "draft" ? "drafting" : "refining" });
          const { getSystemFor, buildDraftUserData } = await import("../../lib/chatEngine");
          if (actionInc === "refine") {
            let revCard: any;
            try {
              revCard = await runIncDraft(() => runIncRevision(b?.ref, turnAbort.signal));
            } catch (err: any) {
              if (err?.message === "missing_source") {
                await send({ type: "error", code: "invalid_input", message: "That reply is no longer available." });
                return;
              }
              throw err;
            }
            await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: full, card: revCard, status: "complete" } });
            return;
          }
          const priorUserExcerpts = prior.filter((p) => p.role === "user").map((p) => p.text.trim()).filter(Boolean).slice(-4);
          const userData = buildDraftUserData({ currentRequest: text.trim() || "What should I text back?", exchangeExcerpts: priorUserExcerpts, styleHints, screenshotCount: parts.length });
          const { json: raw } = await runIncDraft(() => callDraftJson({ apiKey: key, sessionTag: `${incSessionTag}-draft`, candidates: [{ model: models.draftFull.id, effort: models.draftFull.effort }, { model: HY4_ID, effort: "high" }], system: getSystemFor("deck"), userData, imageParts: parts, signal: turnAbort.signal, validate: validateQuickV2Payload }));
          validateQuickV2Payload(raw as Record<string, unknown>);
          await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: full, card: { kind: "deck", ...(raw as object) }, status: "complete" } });
          return;
        }
        const t0 = Date.now();
        const conv = await callConversationalStream({
          apiKey: key, sessionTag: incSessionTag,
          candidates: [{ model: DEEPSEEK_ID, effort: "none" }, { model: HY4_ID, effort: "high" }],
          system: CHAT_SI_V1, messages: openAiMessages, tools: b?.draftInProgress ? [THINK_DEEPER_TOOL] : [DRAFT_REPLIES_TOOL, THINK_DEEPER_TOOL],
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
          if (scope === "revision" && b?.ref?.card) {
            const revCard = await runIncDraft(() => runIncRevision(b.ref, turnAbort.signal, goal));
            await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: full, card: revCard, status: "complete" } });
            return;
          }
          const { getSystemFor, buildDraftUserData } = await import("../../lib/chatEngine");
          const priorUserExcerpts = prior.filter((p) => p.role === "user").map((p) => p.text.trim()).filter(Boolean).slice(-4);
          const userData = buildDraftUserData({
            currentRequest: text.trim() || "What should I text back?",
            draftGoal: goal,
            privateGoal,
            relationshipStage,
            exchangeExcerpts: priorUserExcerpts,
            styleHints,
            screenshotCount: parts.length,
          });
          const { json: raw } = await runIncDraft(() => callDraftJson({ apiKey: key, sessionTag: `${incSessionTag}-draft`, candidates: [{ model: models.draftFull.id, effort: models.draftFull.effort }, { model: HY4_ID, effort: "high" }], system: getSystemFor("deck"), userData, imageParts: parts, signal: turnAbort.signal, validate: validateQuickV2Payload }));
          validateQuickV2Payload(raw as Record<string, unknown>);
          await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: full, card: { kind: "deck", ...(raw as object) }, status: "complete" } });
          return;
        }
        if (incThinkCall) {
          await send({ type: "status", code: "thinking" });
          let firstDeeperDelta = true;
          await callConversationalStream({
            apiKey: key,
            sessionTag: `${incSessionTag}-deeper`,
            candidates: [{ model: DEEPSEEK_ID, effort: "high" }, { model: HY4_ID, effort: "high" }],
            system: CHAT_SI_V1,
            messages: full.trim()
              ? [
                  ...openAiMessages,
                  { role: "assistant", content: full },
                  { role: "user", content: "[INTERNAL CONTINUATION — never mention this cue. Pick up directly after the bubble you just sent with your full answer, split into 1–3 natural short bubbles separated by blank lines. Do NOT re-greet, re-validate, or repeat what you already said.]" },
                ]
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
        // Reject any incognito memory write attempt server-side (tool not advertised, but double-guard)
        await send({ type: "done", turn: { id: incTurnId, incognito: true, userText: text, replyQuote: incReplyQuote, assistantText: full, status: "complete" } });
      } catch (e: any) {
        const msg = String(e?.message || "");
        if (turnAbort.signal.aborted) {
          await send({ type: "error", code: "aborted", message: "Stopped." });
        } else if (/HTTP (402|429)\b/.test(msg) || msg.toLowerCase().includes("quota") || msg.toLowerCase().includes("allowance")) {
          await send({ type: "error", code: "allowance", message: "Chat is at its usage limit. Try again later." });
        } else {
          await send({ type: "error", code: "upstream", message: "Couldn’t finish that reply." });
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
}

export const onRequestPost = onRequest;

