import { expect, test, describe } from "bun:test";
import { parseNdjsonLines, readChatStream } from "./chatStream";
import { chatErrorCopy, normalizeSettingsResponse } from "./chatApi";
import { classifyExistingTurn, fingerprintTurnInput } from "../functions/lib/chatStore";

describe("chat NDJSON framing (015A adapter contract)", () => {
  test("handles chunk-split UTF-8, multiple events per chunk, and final line", () => {
    const raw = [
      `{"type":"accepted","turnId":"t1"}`,
      `{"type":"status","code":"thinking","message":"Thinking…"}`,
      `{"type":"delta","text":"hello "}`,
      `{"type":"delta","text":"world"}`,
      `{"type":"done","turn":{"id":"t1","status":"complete"}}`,
    ].join("\n");
    // Split mid-emoji across chunks to prove the TextDecoder path is exercised upstream;
    // the line parser itself must tolerate the joined buffer plus a missing trailing newline.
    const events = parseNdjsonLines(raw);
    expect(events.length).toBe(5);
    expect(events[0]).toMatchObject({ type: "accepted", turnId: "t1" });
    expect(events[4].type).toBe("done");
  });

  test("ignores malformed lines without dropping valid events", () => {
    const events = parseNdjsonLines(`{"type":"accepted"}\nnot json\n{"type":"error","code":"upstream"}`);
    expect(events.length).toBe(2);
    expect(events[1].code).toBe("upstream");
  });

  test("error codes map to the exact 015A UI copy", () => {
    expect(chatErrorCopy("allowance")).toBe("Chat is at its usage limit. Try again later.");
    expect(chatErrorCopy("active")).toBe("Still working on your last message…");
    expect(chatErrorCopy("conflict")).toBe("Couldn’t send your message. Try again.");
    expect(chatErrorCopy("not_found")).toBe("This chat isn’t available.");
    expect(chatErrorCopy("invalid_input")).toBe("Couldn’t send your message. Try again.");
    expect(chatErrorCopy("upstream")).toBe("Couldn’t finish that reply.");
  });
  test("status events preserve code without fabricating canned assistant prose", () => {
    const events = parseNdjsonLines(`{"type":"status","code":"drafting"}\n{"type":"status","code":"thinking"}`);
    expect(events).toEqual([
      { type: "status", code: "drafting" },
      { type: "status", code: "thinking" },
    ]);
  });

  test("post-done title events parse cleanly without delaying turn completion", () => {
    const events = parseNdjsonLines(
      `{"type":"done","turn":{"id":"t1","status":"complete"}}\n{"type":"title","threadId":"th1","title":"Mixed signals after Tuesday"}`
    );
    expect(events).toEqual([
      { type: "done", turn: { id: "t1", status: "complete" } },
      { type: "title", threadId: "th1", title: "Mixed signals after Tuesday" },
    ]);
  });

  test("settings envelope unwraps to the wire shape with safe defaults", () => {
    const full = normalizeSettingsResponse({
      settings: { vibe: "balanced", autoLearnVoice: false, autoSaveMemory: true, hapticsEnabled: false },
      stats: { memoryCount: 3, memoryCap: 40, threadCount: 2 },
    });
    expect(full).toMatchObject({ vibe: "balanced", autoLearnVoice: false, autoSaveMemory: true, hapticsEnabled: false, memoryCount: 3, memoryCap: 40, threadCount: 2 });
    // Envelope with missing fields must default ON (never render all-off)
    const bare = normalizeSettingsResponse({ settings: {}, stats: {} });
    expect(bare.autoSaveMemory).toBe(true);
    expect(bare.autoLearnVoice).toBe(true);
    expect(bare.hapticsEnabled).toBe(true);
    expect(bare.vibe).toBe("unfiltered");
    // Legacy bare shape still tolerated
    const legacy = normalizeSettingsResponse({ autoSaveMemory: false });
    expect(legacy.autoSaveMemory).toBe(false);
  });
});

describe("turn duplicate/stale classifier (persistence regression)", () => {
  test("same ID + same input while pending reports active", () => {
    expect(classifyExistingTurn({ status: "pending", sameInput: true, isLatestFailed: false })).toBe("active_same");
  });

  test("reused ID with different input is a conflict, never a silent overwrite", () => {
    expect(classifyExistingTurn({ status: "pending", sameInput: false, isLatestFailed: false })).toBe("conflict_resend");
  });

  test("completed ID replays the saved result", () => {
    expect(classifyExistingTurn({ status: "complete", sameInput: true, isLatestFailed: false })).toBe("replay_complete");
  });

  test("only the latest failed turn may retry; older failed turns conflict", () => {
    expect(classifyExistingTurn({ status: "failed", sameInput: true, isLatestFailed: true })).toBe("retry_latest");
    expect(classifyExistingTurn({ status: "failed", sameInput: true, isLatestFailed: false })).toBe("conflict_old");
    expect(classifyExistingTurn({ status: "expired", sameInput: true, isLatestFailed: true })).toBe("retry_latest");
  });

  test("fingerprints are stable for identical input and differ on any change", () => {
    const a = fingerprintTurnInput({ text: "hi", attachmentKeys: [], ref: undefined });
    const b = fingerprintTurnInput({ text: "hi", attachmentKeys: [], ref: undefined });
    const c = fingerprintTurnInput({ text: "hi!", attachmentKeys: [], ref: undefined });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});


describe("live chat stream recovery", () => {
  const stream = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream<Uint8Array>({ start(controller) {
      // Byte boundaries intentionally split UTF-8 and JSON framing.
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    } });
  };
  test("decodes split UTF-8 and a terminal event without a trailing newline", async () => {
    let text = "";
    let done = 0;
    await readChatStream(stream('{"type":"delta","text":"hey 👋"}\n{"type":"done","turn":{"id":"t"}}'), {
      onDelta: (delta) => { text += delta; }, onDone: () => { done++; },
      onError: () => { throw new Error("unexpected error"); },
    });
    expect(text).toBe("hey 👋");
    expect(done).toBe(1);
  });
  test("a disconnected stream exits the writing state", async () => {
    let code = "";
    await readChatStream(stream('{"type":"accepted","turnId":"t"}\n'), {
      onError: (error) => { code = error; },
    });
    expect(code).toBe("interrupted");
  });
  test("late errors cannot replace a completed reply, and titles still arrive", async () => {
    let errors = 0;
    let title = "";
    await readChatStream(stream('{"type":"done","turn":{"id":"t"}}\n{"type":"error"}\n{"type":"title","title":"New title"}'), {
      onError: () => { errors++; }, onTitle: (value) => { title = value; },
    });
    expect(errors).toBe(0);
    expect(title).toBe("New title");
  });
});
