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

const MEMORY_STOPWORDS = new Set([
  "about", "after", "again", "also", "always", "another", "around", "asked", "asking", "back", "because", "been",
  "before", "being", "better", "between", "both", "called", "came", "cant", "come", "coming", "could", "didnt",
  "does", "doesnt", "doing", "done", "dont", "down", "else", "even", "ever", "feel", "feeling", "felt", "find",
  "first", "from", "getting", "give", "going", "good", "gonna", "great", "guess", "haha", "have", "having", "here",
  "hers", "herself", "himself", "honestly", "into", "just", "keep", "kinda", "know", "last", "later", "left", "less",
  "like", "liked", "line", "literally", "little", "lmao", "long", "look", "looking", "made", "make", "making", "many",
  "maybe", "mean", "meant", "message", "messages", "might", "more", "most", "much", "need", "never", "next", "nice",
  "night", "nothing", "okay", "once", "only", "other", "over", "part", "people", "person", "pretty", "probably",
  "really", "replied", "reply", "replying", "right", "said", "same", "saying", "says", "send", "sending", "sent",
  "should", "since", "some", "someone", "something", "still", "stop", "stuff", "sure", "take", "talk", "talked",
  "talking", "tell", "telling", "text", "texted", "texting", "texts", "than", "that", "thats", "their", "them",
  "then", "there", "these", "they", "thing", "things", "think", "thinking", "this", "though", "thought", "time",
  "today", "told", "tonight", "took", "tried", "trying", "turn", "very", "wait", "wanna", "want", "wanted", "wanting",
  "wasnt", "week", "well", "went", "were", "what", "whats", "when", "where", "which", "while", "will", "with",
  "without", "wont", "would", "yeah", "yesterday", "your", "youre",
]);

const SHORT_TOPIC_TOKENS = new Set(["ex", "gym", "dad", "mom", "mum", "sis", "bro", "dog", "cat", "car", "job", "uni", "bar"]);

function topicTokens(value: string): Set<string> {
  const tokens = words(value).trim().split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (const tok of tokens) {
    if ((tok.length >= 4 && !MEMORY_STOPWORDS.has(tok)) || SHORT_TOPIC_TOKENS.has(tok)) {
      out.add(tok);
    }
  }
  return out;
}

/** Whether this chat turn likely asks Kai to draft/rework sendable text (attach SENDABLE_VOICE only when needed). */
export function needsDraftVoice(text: string, hasImages: boolean, hasQuote: boolean): boolean {
  if (hasImages || hasQuote) return true;
  return /\b(?:give me|send me|write|rewrite|draft|suggest|shorten|rephrase|reword|tweak|make (?:it|that|this) (?:shorter|longer|warmer|drier|softer|bolder|colder|casual|playful|flirtier|funnier|chill|more|less)|one (?:line|text|message|reply)|what (?:do i|should i|can i|to) (?:say|reply|text|send|respond)|how (?:do i|should i) (?:reply|respond|text)|reply to|respond to|text back)\b/i.test(text);
}

/** Limit personal context to people the user has actually connected to this conversation
 * (by name, recent mention, active thread, or cross-chat topic overlap).
 * Explicit recall and maintenance still need all IDs. Never pass this ledger to a deck. */
export function relevantMemories(entries: LedgerEntryWire[], current: string, recent: string[], threadId?: string) {
  const now = mentioned(current);
  const named = entries.some(entry => entry.person && now(entry.person));
  const before = recent.slice(-4).reverse().map(mentioned).find(match => entries.some(e => e.person && match(e.person)));
  const people = new Set(entries.filter(e => threadId && e.sourceThreadId === threadId && e.person).map(e => e.person));

  // Cross-chat topic recall: if no explicit person is named, match meaningful
  // non-generic keywords in the current message against stored person/event profiles
  // so Kai automatically pulls the right person across fresh threads.
  const currentTopics = !named && !before ? topicTokens(current) : new Set<string>();
  const topicMatchedPeople = new Set<string>();
  const topicMatchedIds = new Set<string>();
  if (currentTopics.size > 0) {
    for (const entry of entries) {
      const entryTopics = topicTokens(`${entry.label || ""} ${entry.text}`);
      let overlap = 0;
      for (const tok of currentTopics) {
        if (entryTopics.has(tok)) {
          overlap++;
          break;
        }
      }
      if (overlap > 0) {
        topicMatchedIds.add(entry.id);
        if (entry.person) topicMatchedPeople.add(entry.person.toLowerCase());
      }
    }
  }

  return entries.filter(entry => {
    if (entry.person) {
      if (named) return now(entry.person);
      if (before) return before(entry.person);
      if (topicMatchedPeople.has(entry.person.toLowerCase())) return true;
      return people.size === 1 && !!threadId && entry.sourceThreadId === threadId;
    }
    if (entry.kind === "event" || entry.kind === "person" || entry.kind === "shared" || entry.kind === "open") {
      if (topicMatchedIds.has(entry.id)) return true;
      return !!threadId && entry.sourceThreadId === threadId;
    }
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
