import type { LedgerEntryWire } from "./chatEngine";

// Only intercept unambiguous controls. Let Kai read questions and ordinary conversation.
export function collectingScreenshots(text: string, previous: string[]) {
  const waiting = /^(?:wait[, ]+)?(?:there['’]?s more|more coming|i['’]?m (?:still )?(?:sending|uploading) more|(?:don['’]?t|do not) (?:reply|answer|respond)(?: yet| until i['’]?m done)?|let me finish)[. !]*$/i;
  // Timestamp captions during an explicit multi-upload are evidence, not a request.
  const caption = /^(?:(?:this|that|these) (?:was|is|were|are) )?(?:from )?(?:yesterday|last night|today|this morning|last week|the next day)(?: btw)?[.!]*$/i;
  if (text.trim() && !caption.test(text.trim())) return waiting.test(text.trim());
  const last = previous.slice().reverse().find(t => t.trim() && !caption.test(t.trim()) && t !== "(screenshots attached)");
  return !!last && waiting.test(last.trim());
}

export const requestsWeb = (s: string) => /^(?:kai[, ]+)?(?:please |can you |could you )?(?:search (?:the )?(?:web|internet|online)|look .+ up online|google |look up |web search )/i.test(s.trim());

export function turnCapabilities(current: number, earlier: number, missing: number, memory: string, tools: string[]) {
  return "\nApplication state for this turn: " + current + " current images, " + earlier +
    " earlier images supplied, " + missing + " unavailable. Text summaries are not originals. Memory: " +
    memory + ". Available tools: " + (tools.join(", ") || "none") +
    ". Never claim a lookup or change without a successful result. Never infer content from absent images.";
}

/** Limit personal context to people the user has actually connected to this conversation.
 * Explicit recall and maintenance still need all IDs. Never pass this ledger to a deck. */
export function relevantMemories(entries: LedgerEntryWire[], current: string, recent: string[], threadId?: string) {
  const now = mentioned(current);
  const named = entries.some(entry => entry.person && now(entry.person));
  const before = recent.slice(-4).reverse().map(mentioned).find(match => entries.some(e => e.person && match(e.person)));
  const people = new Set(entries.filter(e => threadId && e.sourceThreadId === threadId && e.person).map(e => e.person));
  return entries.filter(entry => {
    if (entry.person) {
      if (named) return now(entry.person);
      if (before) return before(entry.person);
      return people.size === 1 && !!threadId && entry.sourceThreadId === threadId;
    }
    if (entry.kind === "event" || entry.kind === "person" || entry.kind === "shared" || entry.kind === "open") return !!threadId && entry.sourceThreadId === threadId;
    return true;
  });
}

export function senderCorrection(text: string) {
  return /\b(?:that(?:['’]?s| was)|this (?:is|was)|it was) (?:my|her|his|their) (?:message|text|reply)\b|\b(?:i|she|he|they) (?:wrote|sent|said) that[ ,]+not\b/i.test(text);
}

export const CORRECTION_GUIDANCE = "\nThe user just clarified message ownership. Use their correction as the best evidence. Answer the specific speaker question first, in one short sentence. If the user provides a line and identifies it as theirs, attribute the line to the user even without an image. Do not change, negate or add to the supplied words. If only the speaker is known, distinguish that from any missing exact wording.";

const words = (value: string) => " " + value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
const mentioned = (value: string) => {
  const context = words(value);
  return (person: string) => words(person).length > 2 && context.includes(words(person));
};

// Only explicit recipient requests can bring mutual references into a deck.
export function mutualReferences(entries: LedgerEntryWire[], request: string, threadId: string) {
  const match = mentioned(request);
  const names = new Set(entries.flatMap(e => e.person && match(e.person) ? [words(e.person)] : []));
  if (names.size !== 1) return [];
  const [name] = names;
  if (!["reply to", "message to", "text", "respond to", "reply for"].some(prefix => words(request).startsWith(" " + prefix + name))) return [];
  return entries.filter(e => e.kind === "shared" && e.person && words(e.person) === name &&
    (e.sourceThreadId === threadId || (!e.sourceThreadId && e.source === "user")))
    .sort((a,b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0,2).map(e => e.text);
}
