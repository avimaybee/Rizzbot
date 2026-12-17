# Kai on a phone

The most important measure is time to a reply you would actually send. A model finishing a long response is a different milestone. For guidance, the equivalent test is whether Kai gets the sender and timeline right, changes its take when corrected, and knows when to leave the conversation alone.

## The two paths

| Situation | Expected experience |
| --- | --- |
| Fresh chat, one screenshot, no text | Send once. Copy an early option or keep chatting while the rest arrive. |
| Screenshot plus a clear direction such as “keep it casual” | Draft directly. Free-form or ambiguous messages go to the conversational model with its tools. |
| Screenshot plus “am I reading this wrong?” | Answer the question. Avoid unsolicited drafts. |
| Several screenshots without text in regular Chat | Read them together in order at max reasoning, without a separate routing pass. |
| “Make the second one shorter” during a preview | Use the visible choices in the current thread. Keep the original draft job independent. |
| User asks about something already saved | Recall it without treating the question as permission to write it again. |
| Last text is the user's or the screenshot is unclear | Pause instead of inventing the other side. A direct request for a follow-up can change this. |

A preview is best effort. It adds one Ember high request only on an eligible fresh regular screenshot draft. It has an eight-second budget and can decline. The full deck still uses Ember max with DeepSeek high fallback. A successful preview is stored in the pending snapshot to support follow-ups, then merged into the final choices with duplicate removal. The completed turn releases the snapshot. A late preview cannot replace a completed result. Incognito stays on DeepSeek high. Quick retains its separate structured analysis for people who want to specify a relationship stage or check a draft.

## Evidence and limits

- A read-only review of 209 completed regular Chat turns found 10 with attachments and 4 with cards. The small sample showed repeated commentary, overreading ordinary exchanges, and a correction about the last sender. These counts do not measure satisfaction. No private messages are included here.
- Two local handler runs using one fictional screenshot, in-memory database and a live model returned previews at 4.17 and 3.78 seconds. Full sets arrived at 17.96 and 12.97 seconds. These runs exclude browser upload, production Worker transit and mobile network delays. The prompts were tuned between runs. This is a smoke test, not a percentile or a guarantee.
- Streaming the first group from one max-effort request saved only 0.27 seconds in a separate run. Most of the wait happened before visible output. This is why only the most time-sensitive path uses an additional call.
- Some alternatives still echo the same thought or infer more disappointment than the screenshot establishes. Test at least a neutral interaction, a clear boundary, a correction, a multi-person story, Hinglish, and overlapping screenshots before changing models. Judge the sender, factual accuracy, tone and distinctness independently of speed.
- Mobile Chromium emulation covered narrow layouts, paste, immediate copy, opening the full set, selecting a specific option, and conversation routing. Check native iOS paste, Android multi-select, dictation, screen readers, back gestures, and resuming after background suspension on real devices.

## Where to invest next

1. **Remember who, when and why.** Keep the small D1 ledger. Add optional source turn IDs and dates to new facts, with a link back to the originating message when it still exists. Allow one-tap correction from that view. Preserve manual edits, avoid matching people by name alone, and detach links when the thread is deleted. A vector store would add complexity without fixing ambiguous identity.
2. **Let users anchor a correction.** If Kai gets the sender wrong, let the user point at a screenshot and say “this side is me.” Carry the correction forward for that conversation. A short thread note is enough to start.
3. **Measure useful results.** Compare time to first visible option, fallback rate and time to first copy, keeping message text out of metrics. A copy is evidence of interest, never proof it was sent. Keep full-deck timing separate. Check whether the extra preview request earns its cost before extending it.
4. **Keep advanced controls contextual.** Add a local edit-before-copy action inside an opened reply if wording corrections recur. Preserve a single composer. Avoid permanent generation sliders, a separate activity dashboard, or new tabs without evidence someone needs them.

The design reference was [Vercel’s design guide](https://vercel.com/design.md). This application borrows its emphasis on the primary task, hierarchy, and evidence while keeping Kai’s own visual identity.
