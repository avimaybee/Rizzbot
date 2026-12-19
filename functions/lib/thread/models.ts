import { DEEPSEEK_MODEL_ID, EMBER_MODEL_ID, type ModelReasoningLevel } from "../chatModels";
import { modelTimeoutMs } from "../chatTiming";
import { cleanJsonObject } from "../json";
import { buildUserContent, requestModelRawText, streamModelReply, type ModelToolCall } from "../modelApi";
import { textingStream, toolAwareStream } from "../texting";
import { announcesAnalysis, isToolNarrationPreamble, type ThinkTier } from "../chatEngine";

export type Mode = "regular" | "incognito";

export interface PickedModel {
  id: string;
  effort: ModelReasoningLevel;
}

export interface ModelCandidate {
  model: string;
  effort: ModelReasoningLevel;
}

export interface ThreadRef {
  sourceTurnId?: string;
  tone?: string;
  optionIndex?: number;
  bubbleIndex?: number;
}

export function pickModels(mode: Mode): {
  chat: PickedModel;
  draftFull: PickedModel;
  draftRev: PickedModel;
} {
  // Hybrid stack: Ember drives regular chat, warm deeper reads, decks, and Quick.
  // DeepSeek handles surgical line tweaks/revisions, and all incognito (ZDR-only) traffic.
  if (mode === "incognito") {
    return {
      chat: { id: DEEPSEEK_MODEL_ID, effort: "high" },
      draftFull: { id: DEEPSEEK_MODEL_ID, effort: "high" },
      draftRev: { id: DEEPSEEK_MODEL_ID, effort: "high" },
    };
  }
  return {
    chat: { id: EMBER_MODEL_ID, effort: "minimal" },
    draftFull: { id: EMBER_MODEL_ID, effort: "max" },
    draftRev: { id: DEEPSEEK_MODEL_ID, effort: "high" },
  };
}

/** Full decks use Ember max with a DeepSeek high fallback; incognito stays ZDR-only on DeepSeek high. */
export function deckCandidates(primary: PickedModel): ModelCandidate[] {
  if (primary.id === EMBER_MODEL_ID) {
    return [
      { model: EMBER_MODEL_ID, effort: "max" },
      { model: DEEPSEEK_MODEL_ID, effort: "high" },
    ];
  }
  return [{ model: primary.id, effort: primary.effort }];
}

/** Warm dynamic reads stay on Ember; tweaking a specific reply line switches to DeepSeek high. */
export function thinkModelCandidate(tier: ThinkTier): ModelCandidate {
  if (tier === "line") return { model: DEEPSEEK_MODEL_ID, effort: "high" };
  return { model: EMBER_MODEL_ID, effort: tier === "max" ? "max" : "medium" };
}

export const exactWording = (request: string) =>
  /\b(?:verbatim|transcrib\w*|exact (?:text|wording|quote)|word for word|what exactly did|what did .+ say exactly)\b/i.test(request);

/**
 * Latency fast-path: when a regular text-only turn is clearly a substantive
 * relationship/emotional read with no drafting, web search, memory command,
 * or quote target, route straight to Ember medium/max in 1 call instead of
 * paying a 1.2s minimal router hop first.
 */
export function shouldFastPathDeepRead(args: {
  text: string;
  hasImages: boolean;
  hasQuote: boolean;
  hasRef: boolean;
  requestsSearch: boolean;
  explicitMemory: boolean;
  wantsDraft: boolean;
  recalling: boolean;
  runningDraft: boolean;
  corrected: boolean;
}): "medium" | "max" | null {
  if (
    args.hasImages ||
    args.hasQuote ||
    args.hasRef ||
    args.requestsSearch ||
    args.explicitMemory ||
    args.wantsDraft ||
    args.recalling ||
    args.runningDraft ||
    args.corrected
  ) {
    return null;
  }
  const clean = args.text.trim();
  if (clean.length < 130) return null;
  // Never fast-path if the user mentions searching/looking up current events or rating an earlier reply.
  if (/\b(?:latest|news|released|who is|what is|search|google|look up|worked|landed|too cheesy|too dry)\b/i.test(clean)) {
    return null;
  }
  const asksRead =
    /\b(?:what(?:'s| is) your (?:honest )?read|what do you (?:make of|think)|am i (?:overthinking|being|letting|crazy|stupid|delusional)|should i (?:just|even|stop|keep|tell|ask)|is (?:she|he|they) (?:losing interest|stringing|using|overreacting|into me)|mixed signals|honest take|weigh both sides)\b/i.test(clean);
  if (!asksRead) return null;
  return clean.length >= 220 || /\b(?:honest read|mixed signals|stringing|strung along|needs space|overreacting)\b/i.test(clean)
    ? "max"
    : "medium";
}

/**
 * Conversational stream for the requested model/reasoning level. Retries a
 * candidate only if nothing streamed yet, so the user never sees duplicated
 * or spliced text.
 */
export async function callConversationalStream(args: {
  apiKey: string;
  sessionTag: string;
  candidates: ModelCandidate[];
  system: string;
  messages: Array<{ role: string; content: any }>;
  tools?: any[];
  requireSearch?: boolean;
  signal: AbortSignal;
  verbatim?: boolean;
  onText: (t: string) => Promise<void>;
}): Promise<{ toolCalls: ModelToolCall[]; model: string }> {
  let lastError: any = null;
  for (const cand of args.candidates) {
    if (args.signal.aborted) throw lastError || new Error("aborted");
    let streamedAny = false;
    // Delay only the short opening while the router decides. A direct answer
    // always survives, even when it quotes something that sounds like filler.
    let opening = "";
    let buffering = Boolean(args.tools?.length);
    const emit = async (chunk: string) => {
      if (!buffering) return args.onText(chunk);
      opening += chunk;
      if (args.requireSearch || (opening.length <= 150 && !opening.includes("\n\n")) || announcesAnalysis(opening)) return;
      buffering = false;
      await args.onText(opening);
      opening = "";
    };
    const write = args.verbatim ? emit : textingStream(emit);
    const guarded = !args.verbatim && args.tools?.length
      ? toolAwareStream(args.tools.map((tool) => tool.function.name), write)
      : undefined;
    try {
      const result = await streamModelReply({
        apiKey: args.apiKey,
        sessionTag: args.sessionTag,
        model: cand.model,
        effort: cand.effort,
        system: args.system,
        messages: args.messages,
        tools: args.tools,
        signal: AbortSignal.any([args.signal, AbortSignal.timeout(modelTimeoutMs(cand.model, cand.effort))]),
        onText: async (t) => {
          streamedAny = true;
          await (guarded ?? write)(t);
        },
      });
      await guarded?.("", true);
      if (opening) {
        const calls = result.toolCalls;
        const missingSearch = args.requireSearch && !calls.some((c) => c.name === "search_web");
        const editing = calls.some((c) => c.name === "think_deeper" && c.args?.tier === "line");
        if (!missingSearch && !editing && !(calls.length && isToolNarrationPreamble(opening))) {
          await args.onText(opening);
        }
      }
      return result;
    } catch (e: any) {
      lastError = e;
      if (streamedAny) throw e;
    }
  }
  throw lastError || new Error("upstream stream failed");
}

/** Structured draft generation for the requested model/reasoning level. */
export async function callDraftJson(args: {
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
      const { text } = await requestModelRawText({
        apiKey: args.apiKey,
        sessionTag: args.sessionTag,
        model: cand.model,
        effort: cand.effort,
        system: args.system,
        userContent: buildUserContent(args.userData, args.imageParts),
        signal: AbortSignal.any([args.signal, AbortSignal.timeout(modelTimeoutMs(cand.model, cand.effort))]),
        responseFormatJson: true,
      });
      const json = cleanJsonObject(text);
      args.validate?.(json);
      return { json, modelUsed: cand.model };
    } catch (e: any) {
      lastError = e;
    }
  }
  throw lastError || new Error("draft failed");
}
