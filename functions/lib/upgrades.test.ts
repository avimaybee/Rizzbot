import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { ensureAppSchema } from "../api/schema";
import { onRequest as savedThreadHandler } from "../api/chat/threads/[id]";
import { onRequest as voiceLearnHandler, learnVoiceFromChatMessages } from "../api/voice/learn";
import { onRequest as adminHealthHandler } from "../api/admin/health";
import { CHAT_SI_V1, SENDABLE_VOICE } from "./chatPrompts";
import {
  announcesAnalysis,
  isToolNarrationPreamble,
  buildConversationalMessages,
  buildDraftUserData,
  parseSentLog,
  appendSentLog,
} from "./chatEngine";
import { needsDraftVoice, relevantMemories } from "./turnIntent";
import { shouldFastPathDeepRead } from "./thread/models";
import { withTurnImages } from "./thread/media";
import { logModelCall } from "./telemetry";

function sqliteD1() {
  const sqlite = new Database(":memory:");
  const wrap = (sql: string, params: any[] = []): any => ({
    bind: (...next: any[]) => wrap(sql, next),
    run: async () => {
      const result = sqlite.query(sql).run(...params);
      return { meta: { changes: result.changes, last_row_id: result.lastInsertRowid } };
    },
    first: async () => sqlite.query(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.query(sql).all(...params) }),
  });
  return { sqlite, prepare: (sql: string) => wrap(sql) };
}

describe("Kai personality spark & SI de-bloat", () => {
  test("CHAT_SI_V1 is trimmed below 1,300 words and separates SENDABLE_VOICE cleanly", () => {
    const words = CHAT_SI_V1.trim().split(/\s+/).length;
    expect(words).toBeGreaterThan(600);
    expect(words).toBeLessThan(1300);
    expect(CHAT_SI_V1.toLowerCase()).toContain("gear-shift");
    expect(CHAT_SI_V1.toLowerCase()).toContain("all-caps");
    expect(CHAT_SI_V1).toContain("Keep exact quotes intact");
    expect(CHAT_SI_V1).not.toContain(SENDABLE_VOICE);
    expect(SENDABLE_VOICE.length).toBeGreaterThan(200);
  });

  test("needsDraftVoice injects SENDABLE_VOICE only when drafting, inspecting media, or quoting", () => {
    expect(needsDraftVoice("how's your night going?", false, false)).toBe(false);
    expect(needsDraftVoice("why do people pull away after a good date?", false, false)).toBe(false);
    expect(needsDraftVoice("what should i reply to this?", false, false)).toBe(true);
    expect(needsDraftVoice("make it drier", false, false)).toBe(true);
    expect(needsDraftVoice("bro look at this", true, false)).toBe(true);
    expect(needsDraftVoice("thoughts?", false, true)).toBe(true);
  });

  test("announcesAnalysis & isToolNarrationPreamble suppress web-search preambles while preserving normal replies", () => {
    expect(announcesAnalysis("Checking what t3code refers to so I don't guess wrong.")).toBe(true);
    expect(isToolNarrationPreamble("Let me look that up real quick.")).toBe(true);
    expect(announcesAnalysis("That's worth pausing on before you text back.")).toBe(true);
    expect(announcesAnalysis("I was checking my phone all day waiting for her to reply.")).toBe(false);
    expect(announcesAnalysis("she sounds kinda busy tbh, not mad")).toBe(false);
  });
});

describe("Autonomous cross-chat memory recall", () => {
  const entries = [
    { id: "p1", text: "Maya — met on Hinge, works in product design, moving to Bangalore next month", person: "Maya", kind: "person" as const, source: "agent" as const },
    { id: "e1", text: "Maya cancelled Friday dinner last minute because of a migraine", person: "Maya", kind: "event" as const, source: "agent" as const },
    { id: "p2", text: "Riya — college friend from Delhi who sends dry texts", person: "Riya", kind: "person" as const, source: "agent" as const },
    { id: "s1", text: "Prefers short lowercase texts with zero exclamation marks", kind: "style" as const, source: "user" as const },
  ];

  test("recalls a person profile in a fresh thread via distinctive topic overlap even without naming them", () => {
    const picked = relevantMemories(entries, "she's already stressed about moving to bangalore and just cancelled dinner again", []);
    const ids = picked.map((e) => e.id);
    expect(ids).toContain("s1");
    expect(ids).toContain("p1");
    expect(ids).toContain("e1");
    expect(ids).not.toContain("p2");
  });

  test("does not pull unrelated people on an ambiguous pronoun-only message", () => {
    const picked = relevantMemories(entries, "she replied lol", []);
    const ids = picked.map((e) => e.id);
    expect(ids).toContain("s1");
    expect(ids).not.toContain("p1");
    expect(ids).not.toContain("p2");
  });
});

describe("think_deeper latency fast-path", () => {
  const base = {
    hasImages: false,
    hasQuote: false,
    hasRef: false,
    requestsSearch: false,
    explicitMemory: false,
    wantsDraft: false,
    recalling: false,
    runningDraft: false,
    corrected: false,
  };

  test("fast-paths deep relationship advice straight to Ember medium/max without router hop", () => {
    const tier = shouldFastPathDeepRead({
      ...base,
      text: "she keeps saying she wants to hang out with me and calls me her favorite person, but she only ever reaches out when she's had a rough day or needs someone to vent to. what's your honest read on this?",
    });
    expect(tier === "medium" || tier === "max").toBe(true);
  });

  test("never fast-paths short banter, drafts, images, searches, or memory commands", () => {
    expect(shouldFastPathDeepRead({ ...base, text: "yo wyd" })).toBeNull();
    expect(shouldFastPathDeepRead({ ...base, text: "what should i reply to her after she cancelled?", wantsDraft: true })).toBeNull();
    expect(shouldFastPathDeepRead({ ...base, text: "long story here ".repeat(15), hasImages: true })).toBeNull();
    expect(shouldFastPathDeepRead({ ...base, text: "long story here ".repeat(15), requestsSearch: true })).toBeNull();
    expect(shouldFastPathDeepRead({ ...base, text: "long story here ".repeat(15), explicitMemory: true })).toBeNull();
  });
});

describe("Outcome connectivity (sent_log)", () => {
  test("POST action=record_sent stores confirmed sends structurally without touching context_note", async () => {
    const db = sqliteD1();
    await ensureAppSchema(db);
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO chat_threads (id,uid,title,title_manual,context_note,created_at,updated_at) VALUES ('t-sent','u1','Maya',1,'Met on Hinge',?,?)").bind(now, now).run();

    const postRes = await savedThreadHandler({
      env: { RIZZBOT_DATA: db },
      data: { user: { uid: "u1" } },
      request: new Request("https://test/api/chat/threads/t-sent", {
        method: "POST",
        body: JSON.stringify({
          action: "record_sent",
          text: "all good, lmk when you're free next week",
          originalText: "No worries at all, let me know when you're free next week!",
          tone: "real",
        }),
      }),
    });
    expect(postRes.status).toBe(200);
    const postJson = (await postRes.json()) as any;
    expect(postJson.sentLog).toHaveLength(1);
    expect(postJson.sentLog[0].text).toBe("all good, lmk when you're free next week");
    expect(postJson.sentLog[0].originalText).toBe("No worries at all, let me know when you're free next week!");

    const getRes = await savedThreadHandler({
      env: { RIZZBOT_DATA: db },
      data: { user: { uid: "u1" } },
      request: new Request("https://test/api/chat/threads/t-sent"),
    });
    const getJson = (await getRes.json()) as any;
    expect(getJson.thread.context_note).toBe("Met on Hinge");
    expect(getJson.thread.sentLog).toHaveLength(1);
    db.sqlite.close();
  });

  test("confirmed sentLog flows into both conversational and draft prompts", () => {
    const log = appendSentLog(parseSentLog("[]"), {
      text: "sounds good, see you thursday",
      originalText: "Sounds great! Can't wait to see you Thursday.",
      tone: "real",
    });
    const conv = buildConversationalMessages({
      ledger: [],
      history: [],
      currentText: "she just said cant wait!!",
      sentLog: log,
    });
    const sysBlob = conv.map((m) => m.content).join("\n");
    expect(sysBlob).toContain("What the user actually sent earlier in this conversation");
    expect(sysBlob).toContain("sounds good, see you thursday");
    expect(sysBlob).not.toContain(SENDABLE_VOICE);

    const draftData = buildDraftUserData({
      currentRequest: "what do i say now",
      exchangeExcerpts: [],
      screenshotCount: 0,
      sentLog: log,
    });
    expect(draftData).toContain("CONFIRMED OUTGOING TEXTS IN THIS THREAD");
    expect(draftData).toContain("sounds good, see you thursday");
  });
});

describe("Strict multi-image picker order preservation", () => {
  test("withTurnImages interleaves explicit Image 1..N of N labels in exact selection order", () => {
    const msgs = [
      { role: "system", content: "sys" },
      { role: "user", content: "read these in order" },
    ];
    const parts = [
      { mimeType: "image/png", data: "AAA" },
      { mimeType: "image/png", data: "BBB" },
      { mimeType: "image/png", data: "CCC" },
    ];
    const out = withTurnImages(msgs, [], new Map(), parts);
    const userMsg = out[1];
    expect(Array.isArray(userMsg.content)).toBe(true);
    const content = userMsg.content as any[];
    const textLabels = content.filter((p) => p.type === "text").map((p) => p.text);
    const imgUrls = content.filter((p) => p.type === "image_url").map((p) => p.image_url.url);
    expect(textLabels).toContain("Image 1 of 3:");
    expect(textLabels).toContain("Image 2 of 3:");
    expect(textLabels).toContain("Image 3 of 3:");
    expect(imgUrls).toEqual([
      "data:image/png;base64,AAA",
      "data:image/png;base64,BBB",
      "data:image/png;base64,CCC",
    ]);
  });
});

describe("Integrated passive voice learning", () => {
  test("POST /api/voice/learn supports adding sampleTexts and removing individual samples", async () => {
    const db = sqliteD1();
    await ensureAppSchema(db);
    await db.prepare("INSERT INTO users (anon_id) VALUES ('voice-u1')").run();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          output_text: JSON.stringify({
            cadenceNotes: "lowercase, dry, rarely uses exclamation marks",
            capitalization: "lowercase",
            emojiUsage: "minimal",
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as any;

    try {
      const addRes = await voiceLearnHandler({
        env: { RIZZBOT_DATA: db, OPENCODE_GO_API_KEY: "test" },
        data: { user: { uid: "voice-u1" } },
        waitUntil: () => {},
        request: new Request("https://test/api/voice/learn", {
          method: "POST",
          body: JSON.stringify({ sampleTexts: ["yo u around later?", "nah im dead tired tbh"] }),
        }),
      });
      expect(addRes.status).toBe(200);
      const added = (await addRes.json()) as any;
      expect(added.updated).toBe(true);
      expect(added.profile.learnedSamples).toContain("yo u around later?");
      expect(added.profile.learnedSamples).toContain("nah im dead tired tbh");

      const rmRes = await voiceLearnHandler({
        env: { RIZZBOT_DATA: db, OPENCODE_GO_API_KEY: "test" },
        data: { user: { uid: "voice-u1" } },
        waitUntil: () => {},
        request: new Request("https://test/api/voice/learn", {
          method: "POST",
          body: JSON.stringify({ removeSample: "yo u around later?" }),
        }),
      });
      expect(rmRes.status).toBe(200);
      const removed = (await rmRes.json()) as any;
      expect(removed.updated).toBe(true);
      expect(removed.learnedSamples).not.toContain("yo u around later?");
      expect(removed.learnedSamples).toContain("nah im dead tired tbh");
    } finally {
      globalThis.fetch = originalFetch;
      db.sqlite.close();
    }
  });

  test("learnVoiceFromChatMessages ignores meta-commands and only learns natural messages", async () => {
    const db = sqliteD1();
    await ensureAppSchema(db);
    await db.prepare("INSERT INTO users (anon_id) VALUES ('voice-u2')").run();
    const originalFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response(
        JSON.stringify({ output_text: JSON.stringify({ cadenceNotes: "casual lowercase" }) }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as any;

    try {
      // Only meta-commands -> must NOT spend a model call or store samples
      await learnVoiceFromChatMessages({
        db,
        apiKey: "test",
        uid: "voice-u2",
        messages: ["make it shorter", "remember that maya moved", "search google for t3code"],
      });
      expect(called).toBe(false);

      // Natural conversational texts -> should learn passively
      await learnVoiceFromChatMessages({
        db,
        apiKey: "test",
        uid: "voice-u2",
        messages: ["tbh i dont even know why she texted that at 2am lol", "nah im just gonna chill tonight and sleep early"],
      });
      const row = (await db.prepare("SELECT learned_samples FROM style_profiles WHERE user_id = 1").first()) as any;
      expect(row?.learned_samples).toContain("tbh i dont even know why she texted that at 2am lol");
    } finally {
      globalThis.fetch = originalFetch;
      db.sqlite.close();
    }
  });
});

describe("Admin-only System Health diagnostics (/api/admin/health)", () => {
  test("blocks non-admin, missing ADMIN_EMAIL, and unverified emails with 403", async () => {
    const db = sqliteD1();
    const call = (env: any, user: any) =>
      adminHealthHandler({
        env: { RIZZBOT_DATA: db, ...env },
        data: { user },
        request: new Request("https://test/api/admin/health"),
      });

    expect((await call({}, { uid: "u1", email: "avi@example.com", email_verified: true })).status).toBe(403);
    expect((await call({ ADMIN_EMAIL: "avi@example.com" }, { uid: "u2", email: "other@example.com", email_verified: true })).status).toBe(403);
    expect((await call({ ADMIN_EMAIL: "avi@example.com" }, { uid: "u1", email: "avi@example.com", email_verified: false })).status).toBe(403);
    db.sqlite.close();
  });

  test("returns p50/p95 latency and recent errors for matching ADMIN_EMAIL without leaking UIDs", async () => {
    const db = sqliteD1();
    await logModelCall(db, { endpoint: "chat_turn", model: "muse-ember-1.1", latencyMs: 1200, ok: true, uid: "secret-uid" });
    await logModelCall(db, { endpoint: "chat_turn", model: "muse-ember-1.1", latencyMs: 2400, ok: true, uid: "secret-uid" });
    await logModelCall(db, { endpoint: "chat_turn", model: "muse-ember-1.1", latencyMs: 3600, ok: false, error: "timeout_45s", uid: "secret-uid" });
    await logModelCall(db, { endpoint: "web_search", model: "groq_search", latencyMs: 850, ok: true, uid: "secret-uid" });

    const res = await adminHealthHandler({
      env: { RIZZBOT_DATA: db, ADMIN_EMAIL: "AVI@Example.com" },
      data: { user: { uid: "u-admin", email: "avi@example.com", email_verified: true } },
      request: new Request("https://test/api/admin/health"),
    });
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).not.toContain("secret-uid");
    const json = JSON.parse(bodyText);
    expect(json.windowHours).toBe(24);
    const chatStats = json.endpoints.find((e: any) => e.endpoint === "chat_turn");
    expect(chatStats).toBeTruthy();
    expect(chatStats.total).toBe(3);
    expect(chatStats.ok).toBe(2);
    expect(chatStats.failed).toBe(1);
    expect(chatStats.p50Ms).toBe(2400);
    expect(chatStats.p95Ms).toBe(3600);
    expect(json.recentErrors).toHaveLength(1);
    expect(json.recentErrors[0].error).toBe("timeout_45s");
    db.sqlite.close();
  });
});
