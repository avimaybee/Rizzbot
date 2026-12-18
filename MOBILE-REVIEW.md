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

A preview is best effort. It adds one Ember high request only on an eligible regular screenshot draft. It has an eight-second budget and can decline. The full deck still uses Ember max with DeepSeek high fallback. A successful preview is stored in the pending snapshot to support follow-ups, then merged into the final choices with duplicate removal. The completed turn releases the snapshot. A late preview cannot replace a completed result. Incognito stays on DeepSeek high. Quick retains its separate structured analysis for people who want to specify a relationship stage or check a draft.

## Evidence and limits

- A read-only review of 209 completed regular Chat turns found 10 with attachments and 4 with cards. The small sample showed repeated commentary, overreading ordinary exchanges, and a correction about the last sender. These counts do not measure satisfaction. No private messages are included here.
- Two local handler runs using one fictional screenshot, in-memory database and a live model returned previews at 4.17 and 3.78 seconds. Full sets arrived at 17.96 and 12.97 seconds. These runs exclude browser upload, production Worker transit and mobile network delays. The prompts were tuned between runs. This is a smoke test, not a percentile or a guarantee.
- Streaming the first group from one max-effort request saved only 0.27 seconds in a separate run. Most of the wait happened before visible output. This is why only the most time-sensitive path uses an additional call.
- Some alternatives still echo the same thought or infer more disappointment than the screenshot establishes. Test at least a neutral interaction, a clear boundary, a correction, a multi-person story, Hinglish, and overlapping screenshots before changing models. Judge the sender, factual accuracy, tone and distinctness independently of speed.
- Mobile Chromium emulation covered narrow layouts, paste, immediate copy, opening the full set, selecting a specific option, and conversation routing. Check native iOS paste, Android multi-select, dictation, screen readers, back gestures, and resuming after background suspension on real devices.

## Current interaction contracts

- Chat opens directly on the tone picker and one copyable bubble. The picker only shows populated groups. All replies opens the full set, and the bubble menu offers More like this. Preview and final options use the same component.
- Near the start of a conversation, scrolling automatically loads up to 30 earlier turns. The server cursor points to the oldest row, using the ID to break timestamp ties. The browser anchors the existing transcript and only counts pending replies as new arrivals.
- Sharing images to an installed app on supporting platforms uses an in-memory, single-use service worker handoff. Have the user signed in first. The files expire after a minute or when the worker goes away. Nothing sends until the user taps Send.
- Explicit stops and clear changes to a running draft cancel the original. A style correction starts a new generation. A speaker correction goes to Chat. Other questions leave the draft running. This narrow recognition is intentionally conservative.
- The thread note holds the most recent confirmed send. Confirmed edits can also teach the existing voice profile when automatic learning is on. Incognito disables this feedback. The dated D1 ledger keeps its existing capacity and source references. Person tags help limit unrelated context, but cannot distinguish two people with the same name by themselves.
- Run `npm test` for deterministic checks. For an optional live comparison, `bun --env-file=.dev.vars tests/kai-eval.ts --full` sends 40 fictional text fixtures to the configured models. Without the flag it uses ten. The output is JSON Lines. Compare blinded outputs on sender, facts, naturalness and sendability. This harness tests the prompts directly and omits tools and media transport.

The design reference was [Vercel’s design guide](https://vercel.com/design.md). This application borrows its emphasis on the primary task, hierarchy, and evidence while keeping Kai’s own visual identity.
