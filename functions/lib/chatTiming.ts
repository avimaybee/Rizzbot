// A turn can contain a routing call, high-reasoning generation, and a fallback.
export const CHAT_TURN_TIMEOUT_MS = 240_000;
export const CHAT_STALE_AFTER_MS = CHAT_TURN_TIMEOUT_MS + 30_000;

export function modelTimeoutMs(model: string, effort: string): number {
  if (model === "muse-spark-1.3-contributor") {
    if (effort === "xhigh" || effort === "high") return 120_000;
    if (effort === "medium") return 90_000;
    return 45_000;
  }
  return effort === "none" ? 30_000 : 75_000;
}
