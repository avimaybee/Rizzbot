/**
 * Rizzbot's server-side model stack:
 * - Muse Ember 1.1 for regular chat, warm/dynamic deeper reads, full reply decks,
 *   Quick Mode, titles, memory extraction, and voice learning.
 * - DeepSeek V4.1 Flash 1214 for surgical reply-line tweaks, revisions, and all
 *   incognito (ZDR-only) traffic.
 */
export const EMBER_MODEL_ID = "muse-ember-1.1";
export const EMBER_MODEL_NAME = "Muse Ember 1.1";
export const DEEPSEEK_MODEL_ID = "deepseek-v4.1-flash";
export const DEEPSEEK_MODEL_NAME = "DeepSeek V4.1 Flash 1214";

export const EMBER_REASONING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type EmberReasoningLevel = (typeof EMBER_REASONING_LEVELS)[number];
export const EMBER_REASONING_LEVEL_SET: ReadonlySet<string> = new Set(EMBER_REASONING_LEVELS);

export const DEEPSEEK_REASONING_LEVELS = ["low", "high", "max"] as const;
export type DeepSeekReasoningLevel = (typeof DEEPSEEK_REASONING_LEVELS)[number];
export const DEEPSEEK_REASONING_LEVEL_SET: ReadonlySet<string> = new Set(DEEPSEEK_REASONING_LEVELS);

/** Union of reasoning levels accepted across both configured models. */
export type ModelReasoningLevel = EmberReasoningLevel;

export function isEmberModel(model: unknown): boolean {
  return model === EMBER_MODEL_ID;
}

export function isEmberReasoningLevel(value: unknown): value is EmberReasoningLevel {
  return typeof value === "string" && EMBER_REASONING_LEVEL_SET.has(value);
}

export function isDeepSeekReasoningLevel(value: unknown): value is DeepSeekReasoningLevel {
  return typeof value === "string" && DEEPSEEK_REASONING_LEVEL_SET.has(value);
}

export function normalizeReasoningLevelForModel(
  model: unknown,
  value: unknown,
  fallback: ModelReasoningLevel = "high",
): ModelReasoningLevel {
  if (isEmberModel(model)) {
    if (isEmberReasoningLevel(value)) return value;
  } else if (isDeepSeekReasoningLevel(value)) {
    return value;
  }
  return fallback;
}
