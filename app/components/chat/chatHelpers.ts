import type { ChatTurnWire } from "../../../services/chatApi";
import type { ComposerAttachment } from "./ChatComposer";

export type UiTurn = ChatTurnWire & {
  localKey: string;
  failedCode?: string;
  failedMessage?: string;
  localImages?: ComposerAttachment[];
  draftStartedAt?: number;
  previewCard?: unknown;
  pendingUpload?: ComposerAttachment[];
};

export interface RefineSelection {
  sourceTurnId: string;
  tone?: string;
  optionIndex?: number;
  bubbleIndex?: number;
  label: string;
}

export interface BackgroundNotice {
  threadId: string | null;
  title: string;
  text: string;
  kind: "ready" | "error";
}

export interface LeaveConfirmState {
  kind: "leave" | "restart";
  onConfirm: () => void;
}

export interface QuickSeedState {
  headline?: string;
  summary?: string;
  suggestions?: string[];
}

const NON_RETRYABLE_FAILURE_CODES = new Set([
  "draft_active",
  "invalid_input",
  "unauthorized",
  "not_found",
]);

export function isRetryableFailure(code?: string): boolean {
  return !code || !NON_RETRYABLE_FAILURE_CODES.has(code);
}

export function failedCopyFor(turn: UiTurn): string {
  if (turn.failedMessage) return turn.failedMessage;
  if (turn.failedCode === "allowance") return "Chat is at its usage limit. Try again later.";
  if (turn.failedCode === "aborted") return "Stopped.";
  if (turn.failedCode === "draft_active") return "Options are still generating. Wait for them or cancel them first.";
  if (turn.failedCode === "invalid_input") return "That message couldn’t be sent. Edit it and try again.";
  if (turn.failedCode === "timeout") return "That reply took too long. Try again.";
  if (turn.failedCode === "interrupted") return "Connection interrupted. Retry to recover your reply.";
  if (turn.failedCode === "upload") return "Couldn’t upload those images.";
  if (turn.failedCode === "not_found") return "This chat isn’t available.";
  if (turn.failedCode === "search_unavailable") return "Web search is unavailable right now. Try again in a moment.";
  if (turn.failedCode === "search_answer_failed") return "Search worked, but I couldn't finish the answer. Retry to try again.";
  if (turn.failedCode === "search_invalid") return "Couldn't run that search. Try again.";
  if (turn.failedCode === "search_failed") return "Web search failed. Try again in a moment.";
  if (turn.failedCode === "unauthorized") return "Sign in to use Chat.";
  return "Couldn’t finish that reply.";
}

export function backgroundFailureText(code: string, message: string): string {
  if (code === "allowance") return "Chat is at its usage limit. Try again later.";
  if (code === "unauthorized") return "Sign in to use Chat.";
  if (code === "not_found") return "This chat isn’t available.";
  if (message && /option/i.test(message)) return message;
  if (code === "interrupted") return "Connection interrupted. Open the chat to retry your options.";
  return "Couldn’t finish those options.";
}

export function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Normalize wire/cached turns into the local UI shape shared by fresh loads and cache reads. */
export function normalizeWireTurns(wireTurns?: ChatTurnWire[]): UiTurn[] {
  return (wireTurns || []).map((t) => (
    t.status === "stopped"
      ? { ...t, status: "failed", failedCode: "aborted", failedMessage: "Stopped.", localKey: t.id }
      : { ...t, status: t.status === "expired" ? "failed" : t.status, localKey: t.id }
  ));
}

export function splitAssistantBubbles(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Drop an unfinished trailing bubble from a stopped stream; keep only completed bubbles. */
export function completeBubbleText(raw: string): string {
  if (!raw || !/\n{2,}/.test(raw)) return "";
  const parts = raw.split(/\n{2,}/);
  if (parts.length < 2) return "";
  return parts.slice(0, -1).map((part) => part.trim()).filter(Boolean).join("\n\n");
}

// Human-ish typing pause before each follow-up bubble lands (first bubble is never delayed).
const BUBBLE_TYPING_MIN_MS = 90;
const BUBBLE_TYPING_MAX_MS = 240;

export function bubbleLandingDelayMs(text: string): number {
  const chars = text.replace(/\s+/g, " ").trim().length;
  return Math.min(BUBBLE_TYPING_MAX_MS, Math.max(BUBBLE_TYPING_MIN_MS, 70 + chars * 2));
}

export function statusWhisperFor(code: string): string | null {
  if (code === "uploading") return "Uploading…";
  if (code === "thinking") return "Thinking…";
  if (code === "drafting") return "Writing options…";
  if (code === "refining") return "Reworking…";
  if (code === "searching") return "Searching the web...";
  if (code === "reading") return "Reading screenshots…";
  if (code === "reconnecting") return "Reconnecting…";
  return null;
}

export function humanStatusLabel(code: string): string {
  return statusWhisperFor(code) || "Thinking…";
}

/** Format a Quick Mode / Quick Archive handoff into a natural draft to talk through with Kai. */
export function formatQuickSeedDraft(seed: QuickSeedState): string {
  const lines: string[] = [];
  const headline = seed.headline?.trim();
  const summary = seed.summary?.trim();
  const suggestions = (seed.suggestions || []).map((s) => s.trim()).filter(Boolean).slice(0, 4);

  if (headline && headline !== "Quick scan") {
    lines.push(`From Quick Mode — "${headline}"`);
  } else {
    lines.push("From Quick Mode —");
  }
  if (summary) lines.push(summary);
  if (suggestions.length) {
    lines.push(`Options it gave:\n${suggestions.map((s) => `- ${s}`).join("\n")}`);
  }
  lines.push("What's your real read on this?");
  return lines.join("\n\n").slice(0, 1400);
}
