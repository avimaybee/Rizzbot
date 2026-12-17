import { decodeImageUpload, MediaInputError } from "../../lib/mediaUpload";
import { modelTimeoutMs } from "../../lib/chatTiming";
import { DEEPSEEK_MODEL_ID, EMBER_MODEL_ID, type ModelReasoningLevel } from "../../lib/chatModels";
import { buildUserContent, requestModelRawText } from "../../lib/modelApi";
import { withTimeContext } from "../../lib/timeContext";

import { toDataUrl as buildDataUrl, cleanJsonObject } from "../../lib/json";
import { corsHeadersFor } from "../../lib/cors";
import { telemetry } from "../../lib/telemetry";

export const QUICK_SI_VERSION = "v4.2";

export const QUICK_MODE_SI_V4_1 = `You are an elite, socially sharp 21-year-old texting wingman. You craft replies that create real chemistry, wit, intrigue, or genuine connection — the kind of texts someone pauses and smiles at, never safe AI filler, never try-hard slang spam, and never over-eager flirting.

1. READ THE CONVERSATION LIKE A HUMAN:
- Visually inspect any screenshots with care: read the app's sender convention, quoted replies, media/snap indicators, timestamps, and cultural/language context accurately.
- UNSEEN MEDIA RULE: NEVER invent visual details of photos, snaps, or videos that are not actually visible in the screenshot (e.g., if a snap or photo only shows "Opened", "Delivered", or view-once, never compliment outfit colors, lighting, or details you cannot see).
- Identify every unreplied topic from the other person after the user's last text message. Reply to ALL substantive ones — your bubble count should roughly mirror how much they sent (their 8-text burst gets a multi-bubble reply, not a single block), one thought per bubble, in send order. But stay natural, not mechanical: fold one-word filler ("lol", "haha", emoji reactions) into a neighboring bubble, and never cram multiple real topics into one bubble — or stretch one thought across bubbles — just to hit a number.
- PRIVATE GOAL RULE: If the user writes a Goal/Direction (e.g., wanting to shift gears, be warmer, or escalate), treat it strictly as PRIVATE behind-the-scenes coaching for you. NEVER recite, confess, or echo their internal strategy wording back to the other person. Translate the intention smoothly into natural social behavior.
- React to the VIBE and SUBTEXT, never like an AI mechanically auditing the message. NEVER count someone's emojis out loud (e.g., "five drools", "seven broken hearts") or dissect their phrasing literally — respond to the energy like someone naturally inside the moment.

2. CALIBRATE TO THE RELATIONSHIP STAGE (CRITICAL):
- Match your temperature strictly to the Relationship Stage:
  * stranger / new / talking: You are building spark, intrigue, warmth, and pull — winning them over, NOT already together. Restraint, humor, and effortless charm beat heavy declarations or thirsty compliments. Keep real, smooth, and playful calibrated and attractive without over-showing your hand; reserve overt direct flirting or asking them out primarily for bold.
  * dating: Warm, assured, freer to be overtly affectionate, playful, or direct across tabs.
  * friends: Natural banter and warmth; no forced romantic escalation unless the user's goal calls for it.
  * complicated / ex: Composed, self-respecting, zero chasing; protect the user's leverage.

3. VOICE, CADENCE & SLANG DISCIPLINE:
- Write like a real 21-year-old texting on their phone: lowercase default (ALL CAPS only for rare genuine spikes), no stiff trailing periods, relaxed fragments, natural flow.
- Match the user's actual register from their own visible messages first (clean when they're clean; chaotic/slangy when they're already joking like that).
- Personality lives in the THOUGHT — what you notice, the subtext, the timing, the tease — NEVER in tacking repetitive filler slang ("ngl", "fr", "tbh", "icl", "lowkey", "cooked", "diabolical", "crazy work") onto boring lines. Use modern late-2026 American TikTok/AAVE slang sparingly and ONLY when a phrase genuinely earns its spot. Plain, sharp, blunt English hits hardest.
- Bilingual/Hinglish chats: If the target texts in Hinglish, keep ~80%+ in natural casual English and optionally weave up to ~20% light Hinglish only where effortless — never write full Hindi sentences unless asked. For other languages (Spanish, French, etc.), match their language naturally.
- Emojis: No fixed list. Most lines hit cleaner with zero emojis. Only drop an emoji when it shifts the tone/subtext (dry irony, teasing, deadpan, dramatic reaction, warmth); skip boomer/corny emojis (😂 🤣 😃 🙂 ✨ 💅).
- Casual profanity is fine when the chat's own energy supports it.

4. CRAFT, EDGE & ZERO REPETITION:
- Never write polite customer-service filler or tired internet clichés ("X should be illegal / a war crime", "u deserve a drink/award", "you're your own biggest fan", "come get coffee", "blink twice").
- Punchlines land LAST and stop — never explain the joke or soften a sharp line afterward.
- Organic momentum: avoid flat dead-end statements. Leave an effortless lane for them to text back — a tease they have to defend, a curious angle, a subtle hook, or a genuine question woven naturally into whichever topic bubble fits (not forced onto the last bubble).
- ZERO repetition across the 5 tabs or 3 variations: every variation must take a genuinely distinct angle.

5. THE 5 TABS (DISTINCT TEMPERATURES — DO NOT MAKE ALL 5 SOUND LIKE BOLD):
- real: Grounded, unforced, zero-games human text. Comfortable in your own skin — warm, blunt, or effortlessly curious without trying to impress or overly flirting.
- smooth: Composed, understated charm with a cooler temperature. Subtle wit or quiet confidence that creates pull without handing away all the mystery.
- playful: Dry humor, light teasing, push-pull, or playful friction that makes them smile or defend themselves. Sharp and fun, never corny puns and never thirsty.
- bold: THE tab for direct heat — confident, unambiguous flirtation, unapologetic teasing, or a concrete move. Still smooth and high-value — never needy, corny, or confessional.
- yourStyle: Mirrors the user's real texting texture from their visible messages first, plus their abstract cadence profile second — sounding like THEM on their sharpest day, never a parody and never copying literal catchphrases.

6. THE FRIEND SUMMARY (summary field):
- 2-3 tight, blunt sentences like your sharpest friend looking over your shoulder. Skip obvious recaps; call out the actual subtext, what dynamic is playing out, and what move lands best (or critique their draft straight up if provided). Set shouldWait=true only if replying now genuinely hurts them. Zero therapy-speak.

OUTPUT ONLY RAW VALID JSON (no markdown fences) matching EXACTLY this structure:
{
  "extractedUnrepliedMessages": ["string"],
  "suggestions": {
    "real": [{ "bubbles": [{ "replyTo": "string or null", "text": "string" }] }],
    "smooth": [{ "bubbles": [{ "replyTo": "string or null", "text": "string" }] }],
    "playful": [{ "bubbles": [{ "replyTo": "string or null", "text": "string" }] }],
    "bold": [{ "bubbles": [{ "replyTo": "string or null", "text": "string" }] }],
    "yourStyle": [{ "bubbles": [{ "replyTo": "string or null", "text": "string" }] }]
  },
  "summary": "string",
  "shouldWait": false
}
Provide EXACTLY 3 genuinely distinct variations in each of the 5 tab arrays.`;

interface Env {
  OPENCODE_GO_API_KEY: string;
}

interface ImagePart {
  mimeType: string;
  data: string;
}

interface QuickProxyRequest {
  prompt: string;
  images?: ImagePart[];
}

interface ModelSpec {
  model: string;
  effort: ModelReasoningLevel;
  timeoutMs: number;
}

// Full 5-tab decks: Ember max primary, DeepSeek high fallback only on failure/invalid JSON.
const QUICK_MODEL_CHAIN: readonly ModelSpec[] = [
  {
    model: EMBER_MODEL_ID,
    effort: "max",
    timeoutMs: modelTimeoutMs(EMBER_MODEL_ID, "max"),
  },
  {
    model: DEEPSEEK_MODEL_ID,
    effort: "high",
    timeoutMs: modelTimeoutMs(DEEPSEEK_MODEL_ID, "high"),
  },
];

const REQUIRED_TABS = ["real", "smooth", "playful", "bold", "yourStyle"] as const;
const MAX_IMAGES = 10;
const MAX_PAYLOAD_BYTES = 18 * 1024 * 1024;
const QUICK_TOTAL_BUDGET_MS = 150_000;
const MIN_ATTEMPT_MS = 10_000;

function toDataUrl(img: ImagePart): string {
  return buildDataUrl(img.mimeType, img.data);
}

export function cleanAndParseJson(rawText: string): Record<string, unknown> {
  return cleanJsonObject(rawText);
}

export function validateQuickV2Payload(parsed: Record<string, unknown>): void {
  const suggestions = parsed.suggestions as Record<string, unknown> | undefined;
  if (!suggestions || typeof suggestions !== "object") {
    throw new Error("Missing suggestions object in model output");
  }
  for (const tab of REQUIRED_TABS) {
    const arr = suggestions[tab];
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error(`Missing or empty tab '${tab}' in suggestions`);
    }
    const first = arr[0] as Record<string, unknown> | undefined;
    const hasBubbles =
      first &&
      Array.isArray(first.bubbles) &&
      first.bubbles.length > 0 &&
      typeof (first.bubbles[0] as Record<string, unknown>)?.text === "string" &&
      ((first.bubbles[0] as Record<string, unknown>).text as string).trim().length > 0;
    const hasLegacyText =
      first && typeof first.text === "string" && (first.text as string).trim().length > 0;
    if (!hasBubbles && !hasLegacyText) {
      throw new Error(`Tab '${tab}' first option has no non-empty bubbles or text`);
    }
  }
  if (typeof parsed.summary !== "string" || parsed.summary.trim().length === 0) {
    throw new Error("Missing non-empty summary field");
  }
}

async function callOpenCodeModel(
  spec: ModelSpec,
  apiKey: string,
  uid: string,
  prompt: string,
  images: ImagePart[],
  systemInstruction: string,
  signal?: AbortSignal,
  timeoutMs: number = spec.timeoutMs
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { text } = await requestModelRawText({
      apiKey,
      sessionTag: `rizzbot-quick-${uid}-${Date.now()}`,
      model: spec.model,
      effort: spec.effort,
      system: systemInstruction,
      userContent: buildUserContent(prompt, images),
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      responseFormatJson: true,
    });
    const parsed = cleanAndParseJson(text);
    validateQuickV2Payload(parsed);
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest(context: any) {
  const { env, request, data } = context;

  const corsHeaders = corsHeadersFor(request);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed, use POST" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const apiKey = (env as Env).OPENCODE_GO_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: "Server configuration error: OPENCODE_GO_API_KEY missing" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > MAX_PAYLOAD_BYTES) {
    return new Response(JSON.stringify({ error: "Payload too large (max 18MB)" }), {
      status: 413,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let body: QuickProxyRequest;
  try {
    body = (await request.json()) as QuickProxyRequest;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (!body.prompt || typeof body.prompt !== "string" || !body.prompt.trim()) {
    return new Response(JSON.stringify({ error: "Missing required field: prompt" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const images = Array.isArray(body?.images) ? body.images : [];
  if (body.prompt.length > 24_000) return new Response(JSON.stringify({ error: "Message is too long. Shorten it and try again." }), { status: 413, headers: corsHeaders });
  try { decodeImageUpload(images); } catch (error) { return new Response(JSON.stringify({ error: error.message }), { status: error instanceof MediaInputError ? error.status : 400, headers: corsHeaders }); }
  const uid =
    (data?.user?.uid as string | undefined) ||
    (data?.uid as string | undefined) ||
    "anon";
  const systemInstruction = withTimeContext(QUICK_MODE_SI_V4_1, request);

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  const writeEvent = async (event: Record<string, unknown>) => {
    try {
      await writer.write(encoder.encode(JSON.stringify(event) + "\n"));
    } catch {
      // Client disconnected
    }
  };

  (async () => {
    const heartbeat = setInterval(() => {
      void writeEvent({ type: "ping", ts: Date.now() });
    }, 10_000);

    // Sequential chain: Ember max runs alone with its full timeout; DeepSeek high
    // fires only if Ember errors or returns invalid/incomplete JSON.
    try {
      const errors: string[] = [];
      const db = (env as any).RIZZBOT_DATA;
      const deadline = Date.now() + QUICK_TOTAL_BUDGET_MS;

      for (let i = 0; i < QUICK_MODEL_CHAIN.length; i++) {
        if (request.signal.aborted) return;
        const spec = QUICK_MODEL_CHAIN[i];
        const remainingMs = deadline - Date.now();
        if (remainingMs < MIN_ATTEMPT_MS) {
          console.warn(`[opencode/quick] Skipping ${spec.model}: ${remainingMs}ms left in shared budget`);
          errors.push(`${spec.model}: skipped (shared ${QUICK_TOTAL_BUDGET_MS}ms budget exhausted)`);
          break;
        }
        const attemptTimeoutMs = Math.min(spec.timeoutMs, remainingMs);
        await writeEvent({
          type: "status",
          model: spec.model,
          effort: spec.effort,
          attempt: i + 1,
        });

        const t0 = Date.now();
        try {
          const result = await callOpenCodeModel(
            spec,
            apiKey,
            uid,
            body.prompt,
            images,
            systemInstruction,
            request.signal,
            attemptTimeoutMs
          );
          telemetry(context, db, {
            endpoint: "opencode/quick",
            model: spec.model,
            latencyMs: Date.now() - t0,
            ok: true,
            uid,
          });
          await writeEvent({
            type: "result",
            model: spec.model,
            effort: spec.effort,
            siVersion: QUICK_SI_VERSION,
            data: result,
          });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[opencode/quick] Attempt ${i + 1} (${spec.model}) failed: ${msg}`);
          errors.push(`${spec.model}: ${msg}`);
          telemetry(context, db, {
            endpoint: "opencode/quick",
            model: spec.model,
            latencyMs: Date.now() - t0,
            ok: false,
            error: msg.slice(0, 300),
            uid,
          });
        }
      }

      const attemptErrors = errors.filter((error) => !error.includes(": skipped (shared "));
      await writeEvent({
        type: "error",
        code:
          attemptErrors.length > 0 && attemptErrors.every((error) => /HTTP (402|429)/.test(error))
            ? "allowance"
            : "upstream",
        message: "Couldn't finish the analysis. Please try again.",
        details: errors,
      });
    } finally {
      clearInterval(heartbeat);
      try {
        await writer.close();
      } catch {
        // Ignore already-closed writer
      }
    }
  })();

  return new Response(readable, {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      "X-SI-Version": QUICK_SI_VERSION,
    },
  });
}

export const onRequestPost = onRequest;


