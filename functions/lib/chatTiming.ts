import { DEEPSEEK_MODEL_ID, EMBER_MODEL_ID } from "./chatModels";

// A turn can contain a fast routing call plus a higher-reasoning continuation.
export const CHAT_TURN_TIMEOUT_MS = 240_000;
export const CHAT_STALE_AFTER_MS = CHAT_TURN_TIMEOUT_MS + 30_000;

export function modelTimeoutMs(model: string, effort: string): number {
  if (model === EMBER_MODEL_ID) {
    if (effort === "max" || effort === "xhigh") return 90_000;
    if (effort === "high" || effort === "medium") return 60_000;
    return 45_000;
  }
  if (model === DEEPSEEK_MODEL_ID) {
    if (effort === "max") return 120_000; // guarded; DeepSeek max is never selected
    if (effort === "high") return 75_000;
    return 45_000;
  }
  if (effort === "max") return 120_000;
  if (effort === "high") return 75_000;
  return 45_000;
}
