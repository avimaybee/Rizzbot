import { authenticatedFetch } from "./authHeaders";
import {
  QuickAdviceResponse,
  UserStyleProfile,
} from '../types';
import { getAuthHeaders } from './authHeaders';
import { normalizeQuickAdviceResponse } from './quickAdvice';
import { getPromptBias } from './feedbackService';

export interface QuickImageAttachment {
  mimeType: string;
  data: string;
}

export interface QuickModelStatus {
  model: string;
  effort: string;
  attempt: number;
}

export const QUICK_PROMPT_LIMIT = 24_000;

const FRIENDLY_NETWORK_ERROR = "Connection hiccup — check your internet and try again.";
const FRIENDLY_TIMEOUT_ERROR = "That took too long — check your connection and try again.";

function quickErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || "";
  return typeof error === "string" ? error : "";
}

/** Map raw fetch/network failures to calm, human copy while preserving aborts. */
export function toFriendlyQuickError(error: unknown, signal?: AbortSignal): Error {
  const name = error && typeof error === "object" ? (error as { name?: string }).name : "";
  if (signal?.aborted || name === "AbortError") {
    return error instanceof Error ? error : new DOMException("Aborted", "AbortError");
  }
  const raw = quickErrorMessage(error);
  const lower = raw.toLowerCase();
  if (name === "TimeoutError" || /timed?\s*out|timeout|took too long/.test(lower)) {
    return new Error(FRIENDLY_TIMEOUT_ERROR);
  }
  if (
    error instanceof TypeError ||
    /failed to fetch|load failed|networkerror|network request failed|fetch failed|offline|internet connection|err_internet_disconnected|err_network/.test(lower) ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  ) {
    return new Error(FRIENDLY_NETWORK_ERROR);
  }
  if (error instanceof Error) return error;
  return new Error("Couldn’t finish the analysis. Please try again.");
}

export interface QuickPromptRequest {
  theirMessage?: string;
  goal?: string;
  yourDraft?: string;
  context?: string;
  userStyle?: UserStyleProfile | null;
  screenshots?: string[];
  userId?: string;
}

export function buildQuickPromptFromRequest(req: QuickPromptRequest): string {
  const images = Array.isArray(req.screenshots) ? req.screenshots.slice(0, 10) : [];
  const bias = req.userId ? getPromptBias(req.userId) : '';
  return buildQuickModePrompt({
    inputText: req.theirMessage || '',
    goalText: req.goal ?? '',
    stage: req.context,
    userDraft: req.yourDraft,
    styleProfile: req.userStyle,
    imageCount: images.length,
    feedbackContext: bias,
  });
}

export function formatAbstractStyleHints(
  profile?: UserStyleProfile | null
): string {
  if (!profile) {
    return 'No saved profile yet — infer the user\'s natural texting cadence directly from their own messages visible in the screenshots.';
  }

  const lines: string[] = [
    `- Caps style: ${profile.capitalization || 'lowercase'}`,
    `- Punctuation habit: ${profile.punctuation || 'minimal'}`,
    `- Emoji frequency: ${profile.emojiUsage || 'minimal'}`,
    `- Typical message length: ${profile.averageLength || 'short'}`,
    `- Natural register: ${profile.preferredTone || 'playful'} (slang: ${profile.slangLevel || 'casual'})`,
    `- Energy level: ${profile.energy || 'medium'}; response speed: ${profile.responseSpeed || 'normal'}; flirt: ${profile.flirtLevel || 'subtle'}; humor: ${profile.humorStyle || 'playful'}`,
  ];

  const cadenceNotes = (profile as UserStyleProfile & { cadenceNotes?: string }).cadenceNotes;
  if (typeof cadenceNotes === 'string' && cadenceNotes.trim().length > 0) {
    lines.push(`- Learned cadence texture: ${cadenceNotes.trim()}`);
  }
  if (profile.aiSummary && profile.aiSummary.trim()) {
    lines.push(`- AI summary: ${profile.aiSummary.trim().slice(0, 300)}`);
  }

  return lines.join('\n');
}

export function buildQuickModePrompt(params: {
  inputText: string;
  goalText?: string;
  stage?: string;
  userDraft?: string;
  styleProfile?: UserStyleProfile | null;
  imageCount: number;
  feedbackContext?: string;
}): string {
  const { inputText, goalText, stage, userDraft, styleProfile, imageCount, feedbackContext } = params;
  const trimmedInput = (inputText || '').trim();
  const trimmedDraft = userDraft?.trim() || '';
  const hasSeparateGoal = goalText !== undefined;
  const trimmedGoal = (goalText ?? '').trim();
  const isDefaultPlaceholder =
    trimmedInput === 'Analyze the conversation screenshot';

  const sections: string[] = [
    `RELATIONSHIP STAGE: ${stage || 'talking'}`,
    `ATTACHED SCREENSHOTS: ${imageCount}`,
  ];

  if (imageCount > 0) {
    if (hasSeparateGoal) {
      if (trimmedInput && !isDefaultPlaceholder) {
        sections.push(`THEIR MESSAGE / CONVERSATION CONTEXT:\n${trimmedInput}`);
      }
      if (trimmedGoal) {
        sections.push(
          `USER'S PRIVATE GOAL / DIRECTION (BEHIND-THE-SCENES COACHING ONLY — NEVER RECITE OR CONFESS THIS WORDING TO THE OTHER PERSON):\n${trimmedGoal}`
        );
      } else {
        sections.push(
          `USER'S PRIVATE GOAL / DIRECTION: None specified — read the screenshot thread carefully and craft the sharpest replies for every unreplied topic.`
        );
      }
    } else if (trimmedInput && !isDefaultPlaceholder) {
      // Legacy positional callers passed the private goal as the first argument.
      sections.push(
        `USER'S PRIVATE GOAL / DIRECTION (BEHIND-THE-SCENES COACHING ONLY — NEVER RECITE OR CONFESS THIS WORDING TO THE OTHER PERSON):\n${trimmedInput}`
      );
    } else {
      sections.push(
        `USER'S PRIVATE GOAL / DIRECTION: None specified — read the screenshot thread carefully and craft the sharpest replies for every unreplied topic.`
      );
    }
  } else {
    sections.push(`THEIR MESSAGE / CONVERSATION CONTEXT:\n${trimmedInput}`);
    if (hasSeparateGoal && trimmedGoal) {
      sections.push(
        `USER'S PRIVATE GOAL / DIRECTION (BEHIND-THE-SCENES COACHING ONLY — NEVER RECITE OR CONFESS THIS WORDING TO THE OTHER PERSON):\n${trimmedGoal}`
      );
    }
  }

  if (trimmedDraft) {
    sections.push(
      `USER'S TENTATIVE DRAFT TO CRITIQUE & IMPROVE (critique this honestly in the summary field and outperform it across the 5 tabs):\n"${trimmedDraft}"`
    );
  }

  sections.push(
    `USER'S ABSTRACT TEXTING CADENCE (use primarily for the yourStyle tab; always prioritize their real messages visible in the screenshot first, and NEVER copy literal catchphrases):\n${formatAbstractStyleHints(styleProfile)}`
  );

  if (feedbackContext && feedbackContext.trim()) {
    sections.push(feedbackContext.trim());
  }

  return sections.join('\n\n');
}

function toImageAttachment(screenshot: string): QuickImageAttachment {
  const mimeMatch = screenshot.match(/^data:([^;]+);base64,/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/png';
  const data = screenshot.replace(/^data:image\/(png|jpeg|jpg|webp);base64,/, '');
  return { mimeType, data };
}

async function postQuickNDJSON(
  prompt: string,
  images: QuickImageAttachment[],
  onStatus?: (status: QuickModelStatus) => void,
  signal?: AbortSignal
): Promise<QuickAdviceResponse> {
  const authHeaders = await getAuthHeaders();
  let response: Response;
  try {
    response = await authenticatedFetch('/api/opencode/quick', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ prompt, images }),
      signal,
    });
  } catch (error) {
    throw toFriendlyQuickError(error, signal);
  }

  if (!response.ok) {
    let bodyMessage = "";
    try {
      const data = (await response.json()) as { error?: unknown; message?: unknown };
      const candidate =
        typeof data?.error === "string" ? data.error :
        typeof data?.message === "string" ? data.message : "";
      if (candidate.trim()) bodyMessage = candidate.trim().slice(0, 240);
    } catch {
      // Keep the status-based friendly copy below.
    }
    const message = response.status === 401 ? "Sign in again to use Quick Mode."
      : response.status === 429 ? "You’ve sent several requests. Wait a moment and try again."
      : response.status === 413
        ? (bodyMessage && !/payload too large/i.test(bodyMessage)
          ? bodyMessage
          : "That input is too large. Try fewer screenshots or shorter text.")
        : bodyMessage || "Couldn’t start the analysis. Please try again.";
    throw new Error(message);
  }

  if (!response.body) {
    throw new Error('Couldn’t finish the analysis. Please try again.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done && !buffer.trim()) break;
      buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });

      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf('\n');

        if (!line) continue;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        if (event.type === 'ping') {
          continue;
        }
        if (event.type === 'status' && onStatus) {
          onStatus({
            model: String(event.model || ''),
            effort: String(event.effort || ''),
            attempt: Number(event.attempt || 1),
          });
          continue;
        }
        if (event.type === 'error') {
          const serverMessage =
            typeof event.message === 'string' && event.message.trim()
              ? event.message.trim()
              : typeof event.error === 'string' && event.error.trim()
              ? event.error.trim()
              : '';
          throw new Error(event.code === 'allowance'
            ? 'The AI service is at its usage limit. Try again later.'
            : serverMessage || 'Couldn’t finish the analysis. Please try again.');
        }
        if (event.type === 'result') {
          const rawData = (event.data ?? {}) as Partial<QuickAdviceResponse>;
          return normalizeQuickAdviceResponse({
            ...rawData,
            modelUsed: typeof event.model === 'string' ? event.model : undefined,
            siVersion: typeof event.siVersion === 'string' ? event.siVersion : undefined,
          });
        }
      }
      if (done) break;
    }

    throw new Error('Connection interrupted before the analysis finished. Please try again.');
  } catch (error) {
    throw toFriendlyQuickError(error, signal);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * V2 Quick Advice entry point (Plan 010).
 * Accepts either the legacy QuickAdviceRequest object or the new
 * (inputText, image, stage, userDraft, styleProfile, extraImages, feedbackContext, onStatus) signature.
 */
export async function getQuickAdvice(
  inputOrRequest: string | {
    theirMessage?: string;
    goal?: string;
    yourDraft?: string;
    context?: string;
    userStyle?: UserStyleProfile | null;
    screenshots?: string[];
    userId?: string;
    signal?: AbortSignal;
  },
  image?: QuickImageAttachment | ((status: QuickModelStatus) => void),
  stage?: string,
  userDraft?: string,
  styleProfile?: UserStyleProfile | null,
  extraImages?: QuickImageAttachment[],
  feedbackContext?: string,
  onStatus?: (status: QuickModelStatus) => void
): Promise<QuickAdviceResponse> {
  // Legacy object form: getQuickAdvice({ theirMessage, yourDraft, context, userStyle, screenshots, userId })
  if (typeof inputOrRequest === 'object' && inputOrRequest !== null) {
    const req = inputOrRequest as {
      theirMessage?: string;
      goal?: string;
      yourDraft?: string;
      context?: string;
      userStyle?: UserStyleProfile | null;
      screenshots?: string[];
      userId?: string;
      signal?: AbortSignal;
    };
    const screenshots = Array.isArray(req.screenshots) ? req.screenshots : [];
    const images: QuickImageAttachment[] = screenshots.slice(0, 10).map(toImageAttachment);
    const prompt = buildQuickPromptFromRequest(req);
    // onStatus passed as 2nd arg in object form
    const statusCb = typeof image === 'function' ? (image as unknown as (s: QuickModelStatus) => void) : undefined;
    return postQuickNDJSON(prompt, images, statusCb, req.signal);
  }

  // New positional form
  const inputText = inputOrRequest as string;
  const singleImage = typeof image === 'function' ? undefined : image;
  const images: QuickImageAttachment[] = [
    ...(singleImage ? [singleImage] : []),
    ...(Array.isArray(extraImages) ? extraImages : []),
  ].slice(0, 10);

  if (!inputText.trim() && images.length === 0) {
    throw new Error('Provide a screenshot or message text to get replies.');
  }

  const prompt = buildQuickModePrompt({
    inputText,
    stage,
    userDraft,
    styleProfile: styleProfile ?? null,
    imageCount: images.length,
    feedbackContext,
  });

  return postQuickNDJSON(prompt, images, onStatus);
}
