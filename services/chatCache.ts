import type { ChatThreadSummary, ChatTurnWire } from "./chatApi";

/**
 * Per-account, same-device startup cache for Chat.
 * The server stays the source of truth: reads only paint the last known state
 * immediately while the normal fresh fetch runs in the background.
 * Incognito never touches this module; sign-out calls clearUserChatCache(uid).
 */

const PREFIX = "rizzbot_chat_cache_v1:";
const MAX_THREAD_BYTES = 700_000;
const MAX_THREADS_PAGE_BYTES = 200_000;
export const CACHED_THREAD_LIMIT = 4;

export interface CachedThreadsPage {
  threads: ChatThreadSummary[];
  nextCursor: string | null;
}

export interface CachedThreadDetail {
  thread: ChatThreadSummary;
  turns: ChatTurnWire[];
  nextCursor: string | null;
}

interface ThreadIndexEntry {
  id: string;
  savedAt: number;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const threadsKey = (uid: string) => `${PREFIX}${uid}:threads`;
const threadKey = (uid: string, threadId: string) => `${PREFIX}${uid}:thread:${threadId}`;
const indexKey = (uid: string) => `${PREFIX}${uid}:thread-index`;

function readJson<T>(key: string): T | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function isThreadSummary(value: any): value is ChatThreadSummary {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof value.id === "string" &&
    typeof value.title === "string"
  );
}

export function readCachedThreads(uid: string): CachedThreadsPage | null {
  if (!uid) return null;
  const parsed = readJson<any>(threadsKey(uid));
  if (!parsed || !Array.isArray(parsed.threads)) return null;
  const threads = parsed.threads.filter(isThreadSummary);
  if (!threads.length && parsed.threads.length > 0) return null;
  const nextCursor = typeof parsed.nextCursor === "string" ? parsed.nextCursor : null;
  return { threads, nextCursor };
}

export function writeCachedThreads(uid: string, page: CachedThreadsPage): boolean {
  if (!uid) return false;
  const store = storage();
  if (!store) return false;
  const threads = (page.threads || []).filter(isThreadSummary).slice(0, 60);
  const payload: CachedThreadsPage = {
    threads,
    nextCursor: typeof page.nextCursor === "string" ? page.nextCursor : null,
  };
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_THREADS_PAGE_BYTES) return false;
    store.setItem(threadsKey(uid), serialized);
    return true;
  } catch {
    return false;
  }
}

function sanitizeTurn(turn: any): ChatTurnWire | null {
  if (!turn || typeof turn !== "object" || typeof turn.id !== "string") return null;
  const { pendingUpload: _pendingUpload, localImages: _localImages, localKey: _localKey, ...wire } = turn;
  return wire as ChatTurnWire;
}

export function readCachedThread(uid: string, threadId: string): CachedThreadDetail | null {
  if (!uid || !threadId) return null;
  const parsed = readJson<any>(threadKey(uid, threadId));
  if (!parsed || !isThreadSummary(parsed.thread) || !Array.isArray(parsed.turns)) return null;
  if (parsed.thread.id !== threadId) return null;
  const turns = parsed.turns
    .map((turn: any) => {
      if (!turn || typeof turn !== "object" || typeof turn.id !== "string") return null;
      return turn as ChatTurnWire;
    })
    .filter(Boolean) as ChatTurnWire[];
  const nextCursor = typeof parsed.nextCursor === "string" ? parsed.nextCursor : null;
  return { thread: parsed.thread, turns, nextCursor };
}

function readIndex(uid: string): ThreadIndexEntry[] {
  const parsed = readJson<any>(indexKey(uid));
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry: any) => entry && typeof entry.id === "string" && typeof entry.savedAt === "number"
  );
}

function pruneThreadCaches(uid: string, keepId: string): void {
  const store = storage();
  if (!store) return;
  const index = readIndex(uid).filter((entry) => entry.id !== keepId);
  try {
    while (index.length >= CACHED_THREAD_LIMIT) {
      const oldest = index.pop();
      if (oldest) store.removeItem(threadKey(uid, oldest.id));
    }
  } catch { /* ignore */ }
  try {
    store.setItem(indexKey(uid), JSON.stringify(index));
  } catch { /* ignore */ }
}

export function writeCachedThread(uid: string, threadId: string, detail: CachedThreadDetail): boolean {
  if (!uid || !threadId || !detail?.thread || detail.thread.id !== threadId) return false;
  const store = storage();
  if (!store) return false;
  const turns = (detail.turns || []).map(sanitizeTurn).filter(Boolean) as ChatTurnWire[];
  // Never snapshot an in-flight turn; a reload should reconnect to the live state.
  if (turns.some((turn: any) => turn.status === "pending" || turn.status === "drafting")) return false;
  const payload: CachedThreadDetail = {
    thread: detail.thread,
    turns,
    nextCursor: typeof detail.nextCursor === "string" ? detail.nextCursor : null,
  };
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_THREAD_BYTES) return false;
    pruneThreadCaches(uid, threadId);
    store.setItem(threadKey(uid, threadId), serialized);
    try {
      const index = readIndex(uid).filter((entry) => entry.id !== threadId);
      index.unshift({ id: threadId, savedAt: Date.now() });
      store.setItem(indexKey(uid), JSON.stringify(index.slice(0, CACHED_THREAD_LIMIT)));
    } catch { /* thread itself is cached; index is only for pruning */ }
    return true;
  } catch {
    return false;
  }
}

export function clearCachedThread(uid: string, threadId: string): void {
  if (!uid || !threadId) return;
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(threadKey(uid, threadId));
    const index = readIndex(uid).filter((entry) => entry.id !== threadId);
    store.setItem(indexKey(uid), JSON.stringify(index));
  } catch { /* ignore */ }
}

export function clearUserChatCache(uid: string): void {
  if (!uid) return;
  const store = storage();
  if (!store) return;
  try {
    const prefix = `${PREFIX}${uid}:`;
    const doomed: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key && key.startsWith(prefix)) doomed.push(key);
    }
    for (const key of doomed) store.removeItem(key);
  } catch { /* ignore */ }
}
