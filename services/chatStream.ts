import { authenticatedFetch } from "./authHeaders";
import { getAuthHeaders } from "./authHeaders";
import type { ChatRef, ChatSource, ReplyQuote } from "./chatApi";

export interface SendTurnInput {
  mode: "regular" | "incognito";
  threadId?: string;
  turnId?: string;
  text: string;
  attachmentKeys?: string[];
  ref?: ChatRef & { card?: any };
  replyQuote?: ReplyQuote;
  action?: "draft" | "refine";
  // incognito-only
  images?: Array<{ data: string; mimeType: string }>;
  priorTurns?: Array<{ role: "user" | "assistant"; text: string; createdAt?: string; cardSummary?: string; replyQuote?: ReplyQuote }>;
  sessionId?: string;
  draftInProgress?: boolean;
  currentImageCount?: number;
}

export interface StreamCallbacks {
  onAccepted?: (turnId: string) => void;
  onDraftPreview?: (card: unknown) => void;
  onDraftStarted?: (turn: any, reconnecting?: boolean) => void;
  onStatus?: (code: string, message: string) => void;
  onSources?: (sources: ChatSource[]) => void;
  onDelta?: (text: string) => void;
  onDone?: (turn: any, updatedTitle?: string) => void;
  onTitle?: (title: string) => void;
  onError?: (code: string, message: string) => void;
  signal?: AbortSignal;
}

/** NDJSON adapter: handles chunk-split UTF-8, multiple events per chunk, final line. */
export async function sendChatTurn(input: SendTurnInput, cb: StreamCallbacks): Promise<void> {
  const headers = await getAuthHeaders();
  const body: any =
    input.mode === "incognito"
      ? {
          mode: "incognito",
          text: input.text,
          images: input.images || [],
          priorTurns: input.priorTurns || [],
          sessionId: input.sessionId,
          turnId: input.turnId,
          draftInProgress: input.draftInProgress,
          currentImageCount: input.currentImageCount,
          ref: input.ref,
          replyQuote: input.replyQuote,
          action: input.action,
        }
      : {
          mode: "regular",
          threadId: input.threadId,
          turnId: input.turnId,
          text: input.text,
          attachmentKeys: input.attachmentKeys || [],
          ref: input.ref,
          replyQuote: input.replyQuote,
          action: input.action,
        };

  const res = await authenticatedFetch(`/api/opencode/thread`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: cb.signal,
  });

  const contentType = res.headers.get("content-type") || "";
  if (!res.ok || !res.body || !contentType.includes("ndjson")) {
    let code = "upstream";
    let message = "Couldn’t finish that reply.";
    try {
      const data: any = await res.json();
      code = data?.error || code;
      message = data?.message || message;
    } catch { /* keep defaults */ }
    if (res.status === 429) { code = "allowance"; message = "Chat is at its usage limit. Try again later."; }
    else if (res.status === 409) { if (code !== "draft_active") { code = dataCode(code); message = messageFor(code); } }
    else if (res.status === 401) { code = "unauthorized"; message = "Sign in to use Chat."; }
    else if (res.status === 404) { code = "not_found"; message = "This chat isn’t available."; }
    if (code === "active" && input.mode === "regular" && input.threadId && input.turnId) {
      const saved = await reconcileTurn(input.threadId, input.turnId).catch(() => null);
      if (saved?.status === "drafting") { cb.onDraftStarted?.(saved, true); return; }
      if (saved?.status === "complete") { cb.onDone?.(saved); return; }
      if (saved?.status === "pending") { cb.onError?.("active", "Still replying…"); return; }
      if (saved?.status === "stopped") { cb.onError?.("aborted", "Stopped."); return; }
      if (saved?.status === "failed" || saved?.status === "draft_failed" || saved?.status === "expired") {
        cb.onError?.(saved.status === "draft_failed" ? "upstream" : "interrupted", "Couldn't finish that reply.");
        return;
      }
    }
    cb.onError?.(code, message);
    return;
  }

  const recover = async (code: string, message: string) => {
    if (input.mode === "regular" && input.threadId && input.turnId && ["interrupted", "upstream", "active"].includes(code)) {
      try {
        const saved = await reconcileTurn(input.threadId, input.turnId);
        if (saved?.status === "complete") { cb.onDone?.(saved); return; }
        if (saved?.status === "drafting") { cb.onDraftStarted?.(saved, true); return; }
        if (saved?.status === "pending") { cb.onError?.("active", "Still replying…"); return; }
        if (saved?.status === "stopped") { cb.onError?.("aborted", "Stopped."); return; }
        if (saved?.status === "failed" || saved?.status === "draft_failed" || saved?.status === "expired") {
          cb.onError?.(saved.status === "draft_failed" ? "upstream" : "interrupted", "Couldn't finish that reply.");
          return;
        }
      } catch { /* Keep the original recoverable error. */ }
    }
    cb.onError?.(code, message);
  };
  // Error callbacks are synchronous. Await recovery after the reader settles.
  let streamError: { code: string; message: string } | null = null;
  try {
    await readChatStream(res.body, { ...cb, onError: (code, message) => { streamError = { code, message }; } });
  } catch (error) {
    if (cb.signal?.aborted) throw error;
    streamError = { code: "interrupted", message: "Connection interrupted. Retry to recover your reply." };
  }
  if (streamError) await recover(streamError.code, streamError.message);
}

export async function readChatStream(body: ReadableStream<Uint8Array>, cb: StreamCallbacks): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal = false;

  const handleLine = (line: string) => {
    if (!line.trim()) return;
    let evt: any;
    try { evt = JSON.parse(line); } catch { return; }
    if (terminal && evt.type !== "title") return;
    if (evt.type === "done" || evt.type === "error") terminal = true;
    if (evt.type === "accepted") cb.onAccepted?.(evt.turnId || "");
    else if (evt.type === "draft_preview" && evt.card?.suggestions) cb.onDraftPreview?.(evt.card);
    else if (evt.type === "draft_started") cb.onDraftStarted?.(evt.turn);
    else if (evt.type === "status") cb.onStatus?.(evt.code || "thinking", typeof evt.message === "string" ? evt.message : "");
    else if (evt.type === "sources" && Array.isArray(evt.sources)) cb.onSources?.(evt.sources);
    else if (evt.type === "delta" && typeof evt.text === "string") cb.onDelta?.(evt.text);
    else if (evt.type === "done") cb.onDone?.(evt.turn, typeof evt.updatedTitle === "string" ? evt.updatedTitle : undefined);
    else if (evt.type === "title" && typeof evt.title === "string" && evt.title.trim()) cb.onTitle?.(evt.title.trim());
    else if (evt.type === "error") {
      if (Array.isArray(evt.sources)) cb.onSources?.(evt.sources);
      cb.onError?.(evt.code || "upstream", evt.message || "Couldn't finish that reply.");
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
        idx = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
    if (!terminal) cb.onError?.("interrupted", "Connection interrupted. Retry to recover your reply.");
  } catch (error) {
    if (!terminal) throw error;
  } finally {
    reader.releaseLock();
  }
}

function dataCode(code: string): string {
  return code === "active" ? "active" : "conflict";
}

function messageFor(code: string): string {
  if (code === "active") return "Still working on your last message…";
  return "Couldn’t send your message. Try again.";
}

export async function reconcileTurn(threadId: string, turnId: string): Promise<any | null> {
  const headers = await getAuthHeaders();
  const res = await authenticatedFetch(`/api/chat/threads/${encodeURIComponent(threadId)}?turnId=${encodeURIComponent(turnId)}`, { headers });
  if (!res.ok) return null;
  const data: any = await res.json().catch(() => null);
  return data?.turn || null;
}

/**
 * Reattach to a durable server-side turn that is still running (or just
 * finished). The returned NDJSON stream replays buffered events and then
 * continues live, so page navigations and reloads never lose a reply.
 */
export async function resumeChatTurn(threadId: string, turnId: string, cb: StreamCallbacks): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await authenticatedFetch(
    `/api/opencode/turn?threadId=${encodeURIComponent(threadId)}&turnId=${encodeURIComponent(turnId)}`,
    { headers, signal: cb.signal }
  );
  const contentType = res.headers.get("content-type") || "";
  if (!res.ok || !res.body || !contentType.includes("ndjson")) {
    let code = "unavailable";
    let message = "Couldn’t reconnect to that reply.";
    try {
      const data: any = await res.json();
      code = data?.error || code;
      message = data?.message || message;
    } catch { /* keep defaults */ }
    if (res.status === 401) code = "unauthorized";
    if (res.status === 404) code = "not_found";
    cb.onError?.(code, message);
    return;
  }
  let streamError: { code: string; message: string } | null = null;
  try {
    await readChatStream(res.body, {
      ...cb,
      onError: (code, message) => { streamError = { code, message }; },
    });
  } catch (error) {
    if (cb.signal?.aborted) throw error;
    streamError = { code: "interrupted", message: "Connection interrupted. Reconnecting…" };
  }
  if (streamError) cb.onError?.(streamError.code, streamError.message);
}

export function parseNdjsonLines(raw: string): any[] {
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
