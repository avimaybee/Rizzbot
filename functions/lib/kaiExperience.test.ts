import { textingStream, textingPunctuation } from "./texting";
import { withConfirmedSend } from "../../app/utils/sentContext";
import { mutualReferences } from "./turnIntent";
import { expect, test } from "bun:test";
import { applyLedgerPatch, buildConversationalMessages, finalizeRevisionVariations, mechanicalRevision, resolveRevisionSource } from "./chatEngine";
import { mergeChoices, previewChoices, parseReplyChoices } from "./replyChoices";
import { collectingScreenshots, relevantMemories, requestsWeb, senderCorrection, turnCapabilities } from "./turnIntent";
import { editingSelection, pendingDraftIntent, suggestsReplies } from "../../app/utils/replyIntent";
import { validateQuickV2Payload } from "../api/opencode/quick";
import { normalizeQuickAdviceResponse } from "../../services/quickAdvice";

test("sparse groups stay sparse, including unavailable Real", () => {
  const card = parseReplyChoices({ bold: [], playful: ["hey"] });
  if ("pause" in card) throw Error("expected a deck");
  expect(card.suggestions.real).toEqual([]);
  expect(card.suggestions.playful[0].bubbles[0].text).toBe("hey");
  expect(() => parseReplyChoices({ real: [""], bold: [] })).toThrow();
  expect(() => parseReplyChoices({ playful: "oops" })).toThrow();
});

test("preview stays in order and paraphrases collapse without changing meaning", () => {
  const preview = previewChoices({ real: ["what time sunday?", "i can go", "lol at least you made it"] });
  const deck = parseReplyChoices({
    real: ["Sunday at what time?", "what time sunday were you thinking?", "at least you made it"],
    bold: ["i can't go", { text: "i can go", replyTo: "Friday?" }, ["i can", "go"]],
  });
  if ("pause" in deck) throw Error("unexpected pause");
  const result = mergeChoices(preview, deck);
  expect(result.suggestions.real).toEqual(preview!.suggestions.real);
  expect(result.suggestions.bold.length).toBe(3);
});

test("no raw defer or wait leaks, final boundary takes precedence", () => {
  expect(previewChoices({ outcome: "defer", real: ["no"] })).toBeUndefined();
  expect(previewChoices({ real: [] })).toBeUndefined();
  expect(() => parseReplyChoices({ outcome: "defer" })).toThrow();
  expect(() => parseReplyChoices({ pause: "wait" })).toThrow();
  expect(parseReplyChoices({ outcome: "leave", message: "leave it", real: ["bad"] })).toEqual({ outcome: "leave", pause: "leave it" });
  expect(parseReplyChoices({ outcome: "clarify" })).toHaveProperty("pause");
});

test("Quick never fills absent choices with fabricated fallbacks", () => {
  for (const shouldWait of [true, false]) {
    const payload: any = { summary: "a short read", adaptive: true, shouldWait,
      suggestions: shouldWait ? {} : { playful: [{ bubbles: [{ text: "ok" }] }] } };
    validateQuickV2Payload(payload);
    const card = normalizeQuickAdviceResponse(payload);
    expect(card.suggestions.real).toEqual([]);
    expect(card.suggestions.bold).toEqual([]);
    expect(card.suggestions.playful?.length).toBe(shouldWait ? 0 : 1);
    expect(card.degraded).toBe(false);
  }
});

const source = { optionText: "first\nsounds good 😭", bubbles: [
  { text: "first", replyTo: "first quote" }, { text: "sounds good 😭", replyTo: "second quote" },
] };
test("local edit leaves all siblings verbatim, uncertain changes go to the editor", () => {
  expect(mechanicalRevision("drop the emoji", source, 1)?.[0].bubbles).toEqual([source.bubbles[0], { text: "sounds good", replyTo: "second quote" }]);
  expect(mechanicalRevision("drop the emoji", source)).toBeUndefined();
  expect(mechanicalRevision("remove the quote", source, 1)?.[0].bubbles[1].replyTo).toBeNull();
  expect(mechanicalRevision("unquote this and keep the exact text", source, 1)?.[0].bubbles[1].replyTo).toBeNull();
  expect(mechanicalRevision("drop the emoji and soften it", source, 1)).toBeUndefined();
  expect(resolveRevisionSource({ variations: [source] }, { optionIndex: 2 })).toBeNull();
});

test("explicit quote removal is distinct from preserve and replace", () => {
  const v = finalizeRevisionVariations([{ replyTo: null }, { removeQuote: true, replyTo: null }, { replyTo: "other" }]
    .map(fields => ({ bubbles: [{ text: "okay", ...fields }] })), source, 1);
  expect(v.map(item => item.bubbles[1].replyTo)).toEqual(["second quote", null, "other"]);
  for (const item of v) expect(item.bubbles[0]).toEqual(source.bubbles[0]);
});

for (const [text, expected] of [
  ["actually don't make it flirty we barely know each other", "replace"],
  ["keep it casual", "replace"], ["actually use Hinglish", "replace"],
  ["wait that's my message, not hers", "recheck"], ["nvm", "cancel"], ["stop generating", "cancel"],
  ["do you think she likes me?", "chat"], ["don't you think she's right?", "chat"],
  ["make the second one shorter", "chat"], ["cancel my dinner?", "chat"],
]) test("while drafting: " + text, () => expect(pendingDraftIntent(text)).toBe(expected));

test("single screenshot is automatic, reads and individual lines stay conversational", () => {
  expect(suggestsReplies("", 1, true)).toBe(true);
  expect(suggestsReplies("", 2, true)).toBe(false);
  expect(suggestsReplies("just one reply", 1, true)).toBe(false);
  expect(editingSelection("remove the emoji")).toBe(true);
  expect(editingSelection("why did you write this?")).toBe(false);
  expect(collectingScreenshots("", ["wait there's more", "", ""])).toBe(true);
  expect(collectingScreenshots("this was yesterday btw", ["wait there's more", ""])).toBe(true);
  expect(collectingScreenshots("", ["wait there's more", "this was yesterday btw"])).toBe(true);
  expect(collectingScreenshots("done", ["wait there's more"])).toBe(false);
  expect(collectingScreenshots("", ["wait there's more", "done"])).toBe(false);
});

test("runtime availability and voice stay scoped to the current task", () => {
  expect(turnCapabilities(1, 2, 3, "read only", [])).toContain("1 current images, 2 earlier images supplied, 3 unavailable");
  expect(requestsWeb("search the web for concerts")).toBe(true);
  expect(senderCorrection("wait that was my message not hers")).toBe(true);
  expect(senderCorrection("she said that, not me")).toBe(true);
  expect(senderCorrection("what was her message?")).toBe(false);
  expect(requestsWeb("she searched the web")).toBe(false);
  const input = { ledger: [], history: [], styleHints: "short, dry" };
  expect(JSON.stringify(buildConversationalMessages({ ...input, currentText: "give me one text" }))).toContain("short, dry");
  expect(JSON.stringify(buildConversationalMessages({ ...input, currentText: "bad day" }))).not.toContain("short, dry");
});

test("names select the right memories and corrections update provenance", () => {
  const entries = ["Sam", "Samantha"].map(person => ({ id: person, text: person + " is a friend", person, source: "agent" as const }));
  expect(relevantMemories(entries, "Samantha replied", ["Sam"])).toEqual([entries[1]]);
  expect(relevantMemories(entries, "she replied", [])).toEqual([]);
  expect(relevantMemories(entries, "she replied", ["Sam called"])).toEqual([entries[0]]);
  const updated = applyLedgerPatch([{ ...entries[0], sourceTurnId: "old" }], { deletes: [], upserts: [{ id: "Sam", text: "Sam and I are dating" }] }, { threadId: "abc", turnId: "new" });
  expect(updated.entries[0].sourceTurnId).toBe("new");
  expect(updated.entries.length).toBe(1);
});

test("shared references require an unambiguous recipient and matching scope", () => {
  const known = { id: "x", kind: "shared" as const, text: "our running joke", person: "Sam", sourceThreadId: "one", source: "agent" as const };
  const entries = [known, { ...known, person: "Pat", text: "other" }, { ...known, kind: "open" as const, text: "pending" }, { ...known, kind: undefined, text: "private" }];
  expect(mutualReferences(entries, "reply to Sam", "one")).toEqual([known.text]);
  for (const request of ["she replied", "reply to Samantha", "Sam mentioned Pat", "text Sam about Pat", "what did Sam say"]) {
    expect(mutualReferences(entries, request, "one")).toEqual([]);
  }
  expect(mutualReferences(entries, "reply to Sam", "two")).toEqual([]);
  expect(relevantMemories(entries, "she replied", [], "one")).toEqual([]);
  expect(relevantMemories(entries, "she replied", ["Sam", "Pat"], "one")).toEqual([entries[1]]);
  const changed = applyLedgerPatch([known], { deletes: [], upserts: [{ id: "x", text: "private correction" }] });
  expect(mutualReferences(changed.entries, "reply to Sam", "one")).toEqual([]);
});

test("local voice examples respect the note budget and learning setting", () => {
  const history = ["one", "two", "three", "four", "four"].reduce((note, text) => withConfirmedSend(note, text, true), "handwritten");
  expect(history).toBe('handwritten\nLast sent: "four"\nEarlier sent: "three"\nEarlier sent: "two"');
  expect(withConfirmedSend(history, "five", false)).toBe('handwritten\nLast sent: "five"');
  const full = withConfirmedSend("x".repeat(470) + '\nLast sent: "older example"', "new", true);
  expect(full.length).toBeLessThanOrEqual(500);
  expect(full).toContain("x".repeat(470));
});

test("streamed separators survive arbitrary chunk boundaries without losing bubble breaks", async () => {
  const raw = "nice — how did it go?\n\nreally? — tell me more";
  const expected = "nice, how did it go?\n\nreally? tell me more";
  expect(textingPunctuation(raw)).toBe(expected);
  for (let size = 1; size <= raw.length; size++) {
    let result = "";
    const push = textingStream(async text => { result += text; });
    for (let i = 0; i < raw.length; i += size) await push(raw.slice(i, i + size));
    expect(result).toBe(expected);
  }
});

test("clean authored text without changing quoted messages or untouched siblings", () => {
  const bubble = {text:"hey — thanks",replyTo:"yes — no"};
  const deck = previewChoices({real:["hey — thanks"]});
  expect(deck?.suggestions.real[0].bubbles[0].text).toBe("hey, thanks");
  const edited = finalizeRevisionVariations([{bubbles:[bubble]}], {...source, bubbles:[bubble,bubble]}, 1);
  expect(edited[0].bubbles).toEqual([bubble,{text:"hey, thanks",replyTo:"yes — no"}]);
});
