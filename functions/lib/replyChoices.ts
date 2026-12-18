import { textingPunctuation } from "./texting";
// Keep the wire format small; expand to the same shape as saved Quick decks for quoting and edits.
const groups = ["real", "yourStyle", "playful", "smooth", "bold"] as const;

export function previewChoices(raw: unknown) {
  if (!raw || typeof raw !== "object" || "pause" in raw || "outcome" in raw || !("real" in raw)) return;
  const lines = raw.real;
  if (!Array.isArray(lines) || !lines.length || lines.length > 3 ||
      !lines.every(line => typeof line === "string" && line.trim() && line.length <= 240)) return;
  return normalizeChoices(raw, ["real"]);
}

export function mergeChoices(first: ReturnType<typeof previewChoices>, deck: ReturnType<typeof normalizeChoices>) {
  if (!first) return deck;
  // Deduplication may already have emptied a group in the validated deck.
  const choices = { ...deck.suggestions, real: [...first.suggestions.real, ...deck.suggestions.real] };
  return normalizeChoices(choices, groups);
}

export function parseReplyChoices(raw: any) {
  if (raw?.outcome === "leave" || raw?.outcome === "clarify") {
    const message = typeof raw.message === "string" && raw.message.trim();
    return { outcome: raw.outcome, pause: message ? textingPunctuation(message.slice(0, 300)) :
      raw.outcome === "leave" ? "i’d leave it there" : "can you send a clearer crop of the last few messages?" };
  }
  if (raw?.outcome === "defer" || raw?.pause === "wait") throw new Error("Incomplete review");
  if (typeof raw?.pause === "string" && raw.pause.trim()) return { pause: raw.pause.trim().slice(0, 300) };
  return normalizeChoices(raw, groups);
}

function normalizeChoices(raw: any, keys: readonly string[]) {
  const seen = new Set<string>();
  const suggestions: Record<string, { bubbles: { text: string; replyTo: string | null }[] }[]> = {};
  for (const group of keys) {
    const options = raw?.suggestions?.[group] ?? raw?.[group] ?? [];
    if (!Array.isArray(options)) throw new Error("Missing reply group");
    suggestions[group] = [];
    for (const item of options.slice(0, 6)) {
      const lines = item?.bubbles ?? (Array.isArray(item) ? item : [item]);
      if (!Array.isArray(lines) || !lines.length) continue;
      const bubbles = lines.map(line => ({
        text: textingPunctuation(String(typeof line === "string" ? line : typeof line?.text === "string" ? line.text : "").trim()),
        replyTo: typeof line?.replyTo === "string" ? line.replyTo.trim() || null : null,
      }));
      if (bubbles.some(line => !line.text)) continue;
      // Preserve negation, emoji, quote targets and message boundaries. Only collapse
      // narrow paraphrases, never use bag-of-words similarity for short messages.
      const key = bubbles.map(({ text, replyTo }) => {
        const words = text.toLowerCase().replace(/[.!?,\s]+/g, " ").trim()
          .replace(/^(?:lol|ha(?:ha)+|fair|haha) (?=.{9})/, "")
          .replace(/^what time (.+?) were you thinking$/, "what time $1")
          .replace(/^(\w+) at what time$/, "what time $1");
        return JSON.stringify([replyTo, words || text]);
      }).join("\n");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      suggestions[group].push({ bubbles });
    }
  }
  if (!seen.size) throw new Error("Empty replies");
  return { kind: "deck" as const, suggestions };
}
