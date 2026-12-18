/**
 * Recovery for lazy-route chunk load failures (stale deploy, dropped network while
 * a tab was suspended, or an old service worker cache). One guarded reload fetches
 * the current shell + chunks instead of leaving the user on a dead-end error screen.
 */

const CHUNK_LOAD_ERROR_PATTERN =
  /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;

const RELOAD_GUARD_KEY = "rizzbot:chunk-reload-at";
const RELOAD_GUARD_MS = 15_000;

export interface RecoveryStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface RecoveryEnv {
  online?: boolean;
  now?: number;
  storage?: RecoveryStorage | null;
}

interface ResolvedRecoveryEnv {
  online: boolean;
  now: number;
  storage: RecoveryStorage | null;
}

function resolveEnv(env?: RecoveryEnv): ResolvedRecoveryEnv {
  let storage: RecoveryStorage | null = env?.storage ?? null;
  if (env?.storage === undefined) {
    try {
      storage = typeof sessionStorage === "undefined" ? null : sessionStorage;
    } catch {
      storage = null;
    }
  }
  return {
    online: env?.online ?? (typeof navigator === "undefined" ? true : navigator.onLine),
    now: env?.now ?? Date.now(),
    storage,
  };
}

export function isChunkLoadError(error: unknown): boolean {
  if (error instanceof Error) {
    return CHUNK_LOAD_ERROR_PATTERN.test(`${error.name} ${error.message}`);
  }
  if (error && typeof error === "object") {
    const candidate = error as { name?: unknown; message?: unknown };
    return CHUNK_LOAD_ERROR_PATTERN.test(`${String(candidate.name ?? "")} ${String(candidate.message ?? "")}`);
  }
  return CHUNK_LOAD_ERROR_PATTERN.test(String(error ?? ""));
}

/** True when a guarded one-shot reload is allowed right now. */
export function canAutoRecoverFromChunkError(env?: RecoveryEnv): boolean {
  const { online, now, storage } = resolveEnv(env);
  if (!online) return false;
  try {
    if (!storage) return false;
    const raw = storage.getItem(RELOAD_GUARD_KEY);
    const last = raw ? Number(raw) : 0;
    if (Number.isFinite(last) && last > 0 && now - last < RELOAD_GUARD_MS) return false;
    return true;
  } catch {
    // If the guard cannot be persisted, stay on the error screen instead of risking a loop.
    return false;
  }
}

/** Claim the one-shot reload slot; returns false if another reload already happened recently. */
export function claimChunkRecovery(env?: RecoveryEnv): boolean {
  const { online, now, storage } = resolveEnv(env);
  if (!online) return false;
  try {
    if (!storage) return false;
    const raw = storage.getItem(RELOAD_GUARD_KEY);
    const last = raw ? Number(raw) : 0;
    if (Number.isFinite(last) && last > 0 && now - last < RELOAD_GUARD_MS) return false;
    storage.setItem(RELOAD_GUARD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}
