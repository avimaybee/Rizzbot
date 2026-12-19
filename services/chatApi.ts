import { cacheAfterUpload } from "./mediaService";
import { authenticatedFetch } from "./authHeaders";
import { getAuthHeaders } from "./authHeaders";

export interface SentLogItem {
  text: string;
  originalText?: string;
  tone?: string;
  turnId?: string;
  sentAt?: string;
}

export interface ChatThreadSummary {
  id: string;
  title: string;
  context_note?: string;
  sentLog?: SentLogItem[];
  title_manual?: number;
  created_at: string;
  updated_at: string;
}

export interface ChatRef {
  sourceTurnId: string;
  tone?: string;
  optionIndex?: number;
  bubbleIndex?: number;
}

export interface ReplyQuote {
  author: string;
  text: string;
  turnId?: string;
  tone?: string;
  optionIndex?: number;
  bubbleIndex?: number;
}

export interface ChatSource {
  title: string;
  url: string;
}

export interface ChatTurnWire {
  action?: "draft" | "refine";
  id: string;
  threadId?: string;
  userText: string;
  attachments: string[];
  ref?: ChatRef;
  replyQuote?: ReplyQuote;
  sources?: ChatSource[];
  assistantText: string;
  card?: any;
  previewCard?: any;
  status: string;
  attempt?: number;
  createdAt?: string;
}

export interface AppSettingsWire {
  autoLearnVoice: boolean;
  autoSaveMemory: boolean;
  hapticsEnabled: boolean;
  memoryCount: number;
  memoryCap: number;
  threadCount: number;
}

async function authed(path: string, init?: RequestInit): Promise<Response> {
  const headers = await getAuthHeaders();
  return authenticatedFetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...headers,
      ...(init?.headers || {}),
    },
  });
}

function newUuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function newThreadId(): string { return newUuid(); }
export function newTurnId(): string { return newUuid(); }

async function fetchThreadListPage(cursor?: string): Promise<{ threads: ChatThreadSummary[]; nextCursor: string | null }> {
  const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const res = await authed(`/api/chat/threads${q}`);
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

interface Prefetched<T> {
  promise: Promise<T>;
  at: number;
}

const PREFETCH_TTL_MS = 15_000;
let prefetchedThreadList: Prefetched<{ threads: ChatThreadSummary[]; nextCursor: string | null }> | null = null;
const prefetchedThreads = new Map<string, Prefetched<{ thread: ChatThreadSummary; turns?: ChatTurnWire[]; nextCursor?: string | null }>>();

/** First call consumes a recent startup prefetch so the data fetch overlaps auth/chunk loading. */
export async function listThreads(cursor?: string | null): Promise<{ threads: ChatThreadSummary[]; nextCursor: string | null }> {
  if (!cursor && prefetchedThreadList) {
    const entry = prefetchedThreadList;
    prefetchedThreadList = null;
    if (Date.now() - entry.at <= PREFETCH_TTL_MS) return entry.promise;
  }
  return fetchThreadListPage(cursor || undefined);
}

export function prefetchThreadsPage(): void {
  if (prefetchedThreadList && Date.now() - prefetchedThreadList.at <= PREFETCH_TTL_MS) return;
  const promise = fetchThreadListPage();
  void promise.catch(() => {});
  prefetchedThreadList = { promise, at: Date.now() };
}

async function fetchThread(threadId: string, opts?: { cursor?: string | null; turnId?: string }): Promise<{ thread: ChatThreadSummary; turns?: ChatTurnWire[]; turn?: ChatTurnWire; nextCursor?: string | null }> {
  const params = new URLSearchParams();
  if (opts?.cursor) params.set("cursor", opts.cursor);
  if (opts?.turnId) params.set("turnId", opts.turnId);
  const q = params.toString() ? `?${params.toString()}` : "";
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}${q}`);
  if (res.status === 404) throw new Error("not_found");
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function getThread(threadId: string, opts?: { cursor?: string | null; turnId?: string }): Promise<{ thread: ChatThreadSummary; turns?: ChatTurnWire[]; turn?: ChatTurnWire; nextCursor?: string | null }> {
  if (!opts?.cursor && !opts?.turnId) {
    const prefetched = prefetchedThreads.get(threadId);
    if (prefetched) {
      prefetchedThreads.delete(threadId);
      if (Date.now() - prefetched.at <= PREFETCH_TTL_MS) return prefetched.promise;
    }
  }
  return fetchThread(threadId, opts);
}

/** Drop in-flight startup responses when signing out or switching accounts. */
export function clearPrefetchedChat(): void {
  prefetchedThreadList = null;
  prefetchedThreads.clear();
}

export function prefetchThread(threadId: string): void {
  if (!threadId) return;
  const existing = prefetchedThreads.get(threadId);
  if (existing && Date.now() - existing.at <= PREFETCH_TTL_MS) return;
  const promise = fetchThread(threadId);
  void promise.catch(() => {});
  prefetchedThreads.set(threadId, { promise, at: Date.now() });
}

/** Kick off the chat screen's startup requests as soon as the signed-in user is known. */
export function prefetchChatForCurrentRoute(): void {
  if (typeof window === "undefined") return;
  const path = window.location.pathname;
  if (path === "/" || path === "/chat" || path === "/chat/") {
    prefetchThreadsPage();
    return;
  }
  if (!path.startsWith("/chat/")) return;
  const raw = path.slice("/chat/".length).split("/")[0] || "";
  if (!raw || raw === "incognito") return;
  let threadId = raw;
  try { threadId = decodeURIComponent(raw); } catch { /* use raw segment */ }
  prefetchThreadsPage();
  prefetchThread(threadId);
}

export async function createThread(input: { id: string; title: string; initialText?: string }): Promise<{ thread: ChatThreadSummary }> {
  const res = await authed(`/api/chat/threads`, { method: "POST", body: JSON.stringify(input) });
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function renameThread(threadId: string, title: string): Promise<{ thread: ChatThreadSummary }> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}`, { method: "PATCH", body: JSON.stringify({ title }) });
  if (res.status === 404) throw new Error("not_found");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function updateThreadNote(threadId: string, contextNote: string): Promise<{ thread: ChatThreadSummary }> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}`, { method: "PATCH", body: JSON.stringify({ context_note: contextNote }) });
  if (res.status === 404) throw new Error("not_found");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function abortTurn(threadId: string, turnId: string): Promise<void> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}`, {
    method: "POST",
    body: JSON.stringify({ action: "abort_pending", turnId }),
  });
  if (!res.ok && res.status !== 404) throw new Error("unavailable");
}

export async function rewindThread(
  threadId: string,
  turnId: string,
  opts?: { keepAnchorMedia?: boolean }
): Promise<{ deletedTurnIds?: string[] }> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}`, {
    method: "POST",
    body: JSON.stringify({ action: "rewind_to", turnId, keepAnchorMedia: Boolean(opts?.keepAnchorMedia) }),
  });
  if (res.status === 404) throw new Error("not_found");
  if (res.status === 409) throw new Error("active");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function getAppSettings(): Promise<AppSettingsWire> {
  const res = await authed(`/api/chat/settings`);
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("unavailable");
  return normalizeSettingsResponse(await res.json());
}

export async function updateAppSettings(
  patch: Partial<Pick<AppSettingsWire, "autoLearnVoice" | "autoSaveMemory" | "hapticsEnabled">>
): Promise<AppSettingsWire> {
  const res = await authed(`/api/chat/settings`, { method: "PUT", body: JSON.stringify(patch) });
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("unavailable");
  return normalizeSettingsResponse(await res.json());
}

/** Server wraps settings as { settings, stats }; flatten to the wire shape the UI consumes. */
export function normalizeSettingsResponse(data: any): AppSettingsWire {
  const s = data?.settings ?? data ?? {};
  const stats = data?.stats ?? {};
  return {
    autoLearnVoice: s.autoLearnVoice !== false,
    autoSaveMemory: s.autoSaveMemory !== false,
    hapticsEnabled: s.hapticsEnabled !== false,
    memoryCount: typeof stats.memoryCount === "number" ? stats.memoryCount : typeof s.memoryCount === "number" ? s.memoryCount : 0,
    memoryCap: typeof stats.memoryCap === "number" ? stats.memoryCap : typeof s.memoryCap === "number" ? s.memoryCap : 40,
    threadCount: typeof stats.threadCount === "number" ? stats.threadCount : typeof s.threadCount === "number" ? s.threadCount : 0,
  };
}

export async function deleteAllChats(): Promise<void> {
  const res = await authed(`/api/chat/settings?scope=chats`, { method: "DELETE" });
  if (!res.ok) throw new Error("unavailable");
}

export async function clearVoiceSamples(): Promise<void> {
  const res = await authed(`/api/chat/settings?scope=voice_samples`, { method: "DELETE" });
  if (!res.ok) throw new Error("unavailable");
}

export async function deleteThread(threadId: string): Promise<void> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}`, { method: "DELETE" });
  if (res.status === 404) throw new Error("not_found");
  if (!res.ok) throw new Error("unavailable");
}

export async function uploadChatImages(threadId: string, turnId: string, images: Array<{ id?: string; data: string; mimeType: string }>): Promise<string[]> {
  const cache = cacheAfterUpload(images);
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}/media`, {
    method: "POST",
    body: JSON.stringify({ turnId, images }),
  });
  if (res.status === 404) throw new Error("not_found");
  if (!res.ok) {
    const err: any = await res.json().catch(() => ({}));
    throw new Error(err?.error || "unavailable");
  }
  const data = (await res.json()) as { keys?: string[] };
  if (!Array.isArray(data.keys) || data.keys.length !== images.length) throw new Error("incomplete_upload");
  cache(data.keys);
  return data.keys;
}

export type LedgerKind = "self" | "person" | "preference" | "event" | "shared" | "open";

export interface LedgerEntry {
  id: string;
  text: string;
  label?: string;
  person?: string;
  kind?: LedgerKind;
  source: "user" | "agent";
  createdAt?: string;
  updatedAt?: string;
  sourceThreadId?: string;
  sourceTurnId?: string;
}

export async function getLedger(): Promise<{ entries: LedgerEntry[]; revision: number; cap: number }> {
  const res = await authed(`/api/chat/ledger`);
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function patchLedger(body: {
  revision: number;
  op: "add" | "edit" | "delete" | "clear";
  id?: string;
  text?: string;
  label?: string;
  person?: string;
  kind?: LedgerKind | "";
}): Promise<{ entries: LedgerEntry[]; revision: number }> {
  const res = await authed(`/api/chat/ledger`, { method: "PATCH", body: JSON.stringify(body) });
  if (!res.ok) {
    const data: any = await res.json().catch(() => ({}));
    const code =
      res.status === 409
        ? (data?.error === "limit" ? "limit" : "conflict")
        : res.status === 404
          ? "not_found"
          : res.status === 401
            ? "unauthorized"
            : typeof data?.error === "string" && data.error
              ? data.error
              : "unavailable";
    const err: any = new Error(code);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return res.json();
}

export async function recordThreadSent(
  threadId: string,
  payload: { text: string; originalText?: string; tone?: string; turnId?: string },
): Promise<SentLogItem[]> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}`, {
    method: "POST",
    body: JSON.stringify({ action: "record_sent", ...payload }),
  });
  if (!res.ok) throw new Error("unavailable");
  const data = (await res.json()) as { sentLog?: SentLogItem[] };
  return Array.isArray(data.sentLog) ? data.sentLog : [];
}

export async function learnVoiceSamples(payload: {
  sampleTexts?: string[];
  images?: Array<{ data: string; mimeType: string }>;
}): Promise<{ updated: boolean; newMessages?: number; profile?: any; error?: string }> {
  const res = await authed(`/api/voice/learn`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ updated: false }));
  if (!res.ok) throw new Error((data as any)?.error || "unavailable");
  return data as any;
}

export async function removeVoiceSample(sample: string): Promise<{ updated: boolean; learnedSamples: string[]; sampleCount: number }> {
  const res = await authed(`/api/voice/learn`, {
    method: "POST",
    body: JSON.stringify({ removeSample: sample }),
  });
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export interface AdminHealthSummary {
  windowHours: number;
  endpoints: Array<{
    endpoint: string;
    model: string;
    total: number;
    ok: number;
    failed: number;
    p50Ms: number;
    p95Ms: number;
  }>;
  recentErrors: Array<{
    endpoint: string;
    model: string;
    latencyMs: number;
    error: string;
    createdAt: string;
  }>;
}

export async function getAdminHealth(): Promise<AdminHealthSummary | null> {
  const res = await authed(`/api/admin/health`);
  if (res.status === 401 || res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export function chatErrorCopy(code: string): string {
  switch (code) {
    case "allowance": return "Chat is at its usage limit. Try again later.";
    case "active": return "Still working on your last message…";
    case "conflict": return "Couldn’t send your message. Try again.";
    case "not_found": return "This chat isn’t available.";
    case "invalid_input": return "Couldn’t send your message. Try again.";
    case "unauthorized": return "Sign in to use Chat.";
    case "aborted": return "Stopped.";
    default: return "Couldn’t finish that reply.";
  }
}
