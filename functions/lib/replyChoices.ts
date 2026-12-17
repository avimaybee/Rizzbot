// Keep the wire format small; expand to the same shape as saved Quick decks for quoting and edits.
const groups = ["real", "yourStyle", "playful", "smooth", "bold"] as const;

export function previewChoices(raw: unknown) {
  if (!raw || typeof raw !== "object" || "pause" in raw || !("real" in raw)) return;
  const lines = raw.real;
  if (!Array.isArray(lines) || lines.length > 3 ||
      !lines.every(line => typeof line === "string" && line.trim() && line.length <= 240)) return;
  return normalizeChoices(raw, ["real"]);
}

export function mergeChoices(first: ReturnType<typeof previewChoices>, deck: ReturnType<typeof normalizeChoices>) {
  if (!first) return deck;
  // Deduplication may already have emptied a group in the validated deck.
  const choices = { ...deck.suggestions, real: [...first.suggestions.real, ...deck.suggestions.real] };
  return normalizeChoices(choices, groups, true);
}

export function parseReplyChoices(raw: any) {
  if (typeof raw?.pause === "string" && raw.pause.trim()) return { pause: raw.pause.trim().slice(0, 300) };
  return normalizeChoices(raw, groups);
}

function normalizeChoices(raw: any, keys: readonly string[], allowEmpty = false) {
  const seen = new Set<string>();
  const suggestions: Record<string, { bubbles: { text: string; replyTo: string | null }[] }[]> = {};
  for (const group of keys) {
    const options = raw?.suggestions?.[group] ?? raw?.[group];
    if (!Array.isArray(options) || (!allowEmpty && !options.length)) throw new Error("Missing reply group");
    suggestions[group] = [];
    for (const item of options.slice(0, 6)) {
      const lines = item?.bubbles ?? (Array.isArray(item) ? item : [item]);
      if (!Array.isArray(lines) || !lines.length) continue;
      const bubbles = lines.map(line => ({
        text: String(typeof line === "string" ? line : typeof line?.text === "string" ? line.text : "").trim(),
        replyTo: typeof line?.replyTo === "string" ? line.replyTo.trim() || null : null,
      }));
      if (bubbles.some(line => !line.text)) continue;
      const key = bubbles.map(line => line.text).join(" ").toLowerCase().replace(/[.!?,\s]+/g, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      suggestions[group].push({ bubbles });
    }
  }
  if (!seen.size) throw new Error("Empty replies");
  return { kind: "deck" as const, suggestions };
}
