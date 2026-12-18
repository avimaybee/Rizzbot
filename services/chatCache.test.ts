import { beforeEach, describe, expect, test } from "bun:test";
import "../tests/setup";
import {
  CACHED_THREAD_LIMIT,
  clearCachedThread,
  clearUserChatCache,
  readCachedThread,
  readCachedThreads,
  writeCachedThread,
  writeCachedThreads,
  type CachedThreadDetail,
} from "./chatCache";

const thread = (id: string) => ({
  id,
  title: `Chat ${id}`,
  created_at: "2026-12-18T08:00:00.000Z",
  updated_at: "2026-12-18T08:30:00.000Z",
});

const detail = (id: string, overrides: Partial<CachedThreadDetail> = {}): CachedThreadDetail => ({
  thread: thread(id),
  turns: [
    {
      id: `turn-${id}`,
      userText: "hey",
      attachments: [],
      assistantText: "hi",
      status: "complete",
      attempt: 1,
      createdAt: "2026-12-18T08:30:00.000Z",
    },
  ],
  nextCursor: null,
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
});

describe("chat thread list cache", () => {
  test("round-trips threads and cursor per account", () => {
    expect(writeCachedThreads("u1", { threads: [thread("a"), thread("b")], nextCursor: "cursor-1" })).toBe(true);
    expect(readCachedThreads("u1")).toEqual({ threads: [thread("a"), thread("b")], nextCursor: "cursor-1" });
    expect(readCachedThreads("u2")).toBeNull();
  });

  test("rejects malformed cached json", () => {
    localStorage.setItem("rizzbot_chat_cache_v1:u1:threads", "{not json");
    expect(readCachedThreads("u1")).toBeNull();
  });
});

describe("chat thread cache", () => {
  test("round-trips a thread and strips local-only fields", () => {
    const messy = {
      ...detail("t1"),
      turns: [
        {
          ...detail("t1").turns[0],
          localKey: "tmp-local",
          localImages: [{ preview: "data:image/png;base64,aaaa" }],
          pendingUpload: [{ preview: "data:image/png;base64,bbbb" }],
        } as any,
      ],
    };
    expect(writeCachedThread("u1", "t1", messy)).toBe(true);
    const read = readCachedThread("u1", "t1");
    expect(read?.thread.title).toBe("Chat t1");
    expect(read?.turns).toHaveLength(1);
    const turn = read?.turns[0] as any;
    expect(turn.localKey).toBeUndefined();
    expect(turn.localImages).toBeUndefined();
    expect(turn.pendingUpload).toBeUndefined();
    expect(turn.assistantText).toBe("hi");
  });

  test("skips snapshots with pending or drafting turns", () => {
    const pending = detail("t1", {
      turns: [{ ...detail("t1").turns[0], status: "pending" }],
    });
    expect(writeCachedThread("u1", "t1", pending)).toBe(false);
    const drafting = detail("t1", {
      turns: [{ ...detail("t1").turns[0], status: "drafting" }],
    });
    expect(writeCachedThread("u1", "t1", drafting)).toBe(false);
    expect(readCachedThread("u1", "t1")).toBeNull();
  });

  test("prunes to the newest cached threads and removes deleted threads", () => {
    for (let i = 0; i < CACHED_THREAD_LIMIT + 2; i++) {
      expect(writeCachedThread("u1", `t${i}`, detail(`t${i}`))).toBe(true);
    }
    expect(readCachedThread("u1", "t0")).toBeNull();
    expect(readCachedThread("u1", "t1")).toBeNull();
    expect(readCachedThread("u1", `t${CACHED_THREAD_LIMIT + 1}`)).not.toBeNull();

    clearCachedThread("u1", `t${CACHED_THREAD_LIMIT + 1}`);
    expect(readCachedThread("u1", `t${CACHED_THREAD_LIMIT + 1}`)).toBeNull();
  });

  test("clears only the signed-out user's cache", () => {
    writeCachedThreads("u1", { threads: [thread("a")], nextCursor: null });
    writeCachedThread("u1", "a", detail("a"));
    writeCachedThreads("u2", { threads: [thread("b")], nextCursor: null });
    clearUserChatCache("u1");
    expect(readCachedThreads("u1")).toBeNull();
    expect(readCachedThread("u1", "a")).toBeNull();
    expect(readCachedThreads("u2")).not.toBeNull();
  });
});
