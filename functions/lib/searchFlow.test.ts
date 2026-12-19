import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { ensureAppSchema } from "../api/schema";
import { onRequest as threadHandler } from "../api/opencode/thread";
import { parseDuckDuckGoHtml, parseDuckDuckGoLite, parseJinaDuckDuckGoMarkdown, runWebSearch, webSearch } from "./webSearch";

const EMBER = "muse-ember-1.1";
const DEEPSEEK = "deepseek-v4.1-flash";

function sqliteD1() {
  const sqlite = new Database(":memory:");
  const prepare = (sql: string) => {
    let values: any[] = [];
    const query = {
      bind(...input: any[]) { values = input; return query; },
      async run() { const result = sqlite.query(sql).run(...values); return { success: true, meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid) } }; },
      async first() { return sqlite.query(sql).get(...values); },
      async all() { return { results: sqlite.query(sql).all(...values) }; },
    };
    return query;
  };
  return { prepare, batch: (queries: any[]) => Promise.all(queries.map((query) => query.run())), sqlite };
}

function sseEmberEvent(event: Record<string, unknown>): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function emberStream(text = ""): Response {
  let out = "";
  if (text) out += sseEmberEvent({ type: "response.output_text.delta", delta: text });
  out += sseEmberEvent({
    type: "response.completed",
    response: { output: text ? [{ type: "message", content: [{ type: "output_text", text }] }] : [] },
  });
  return new Response(out);
}

function emberToolStream(calls: Array<{ name: string; args: any }>, preamble = ""): Response {
  let out = preamble ? sseEmberEvent({ type: "response.output_text.delta", delta: preamble }) : "";
  const output: any[] = [];
  calls.forEach((call, index) => {
    const args = typeof call.args === "string" ? call.args : JSON.stringify(call.args);
    out += sseEmberEvent({ type: "response.output_item.added", output_index: index, item: { type: "function_call", name: call.name, arguments: "" } });
    out += sseEmberEvent({ type: "response.function_call_arguments.delta", output_index: index, delta: args });
    out += sseEmberEvent({ type: "response.output_item.done", output_index: index, item: { type: "function_call", name: call.name, arguments: args } });
    output.push({ type: "function_call", name: call.name, arguments: args });
  });
  out += sseEmberEvent({ type: "response.completed", response: { output } });
  return new Response(out);
}

function emberJson(content: unknown): Response {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text }] }] });
}

function sseChatChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

function chatStream(text = ""): Response {
  return new Response(
    (text ? sseChatChunk({ content: text }) : "") +
    sseChatChunk({}, "stop") +
    "data: [DONE]\n\n"
  );
}

const JINA_NEWS = [
  "Title: latest AI news at DuckDuckGo",
  "",
  "URL Source: http://html.duckduckgo.com/html/?q=latest+AI+news",
  "",
  "Markdown Content:",
  "",
  "## [Example News](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fnews%3Fa%3D1&rut=x)",
  "",
  "Something happened today.",
  "",
  "## [Second Source](https://example.com/second)",
  "",
  "More detail.",
].join("\n");

const JINA_NO_RESULTS = [
  "Title: latest AI news at DuckDuckGo",
  "",
  "URL Source: http://html.duckduckgo.com/html/?q=latest+AI+news",
  "",
  "Markdown Content:",
  "",
  "No results found.",
].join("\n");

async function setupThread(db: any, threadId = "search-thread") {
  await ensureAppSchema(db);
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO chat_threads (id,uid,title,title_manual,context_note,created_at,updated_at) VALUES (?,?,?,1,'',?,?)")
    .bind(threadId, "test", "Test", now, now).run();
  await db.prepare("INSERT INTO user_settings (uid,auto_save_memory,updated_at) VALUES ('test',0,?)").bind(now).run();
}

function makeContext(db: any, body: Record<string, unknown>, opts?: { jobs?: Promise<any>[]; heads?: Record<string, string> }) {
  return {
    env: { RIZZBOT_DATA: db, OPENCODE_GO_API_KEY: "test" },
    data: { user: { uid: "test" } },
    waitUntil: (job: Promise<any>) => { opts?.jobs?.push(job); },
    request: new Request("https://test/api/opencode/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(opts?.heads || {}) },
      body: JSON.stringify(body),
    }),
  };
}

async function parseEvents(response: Response) {
  return (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

test("search parsers handle attribute order, encoded redirect params, and Jina markdown variants", () => {
  const html = '<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpath%3Fname%3Dhello%2526world&rut=x" class="result__a">Example &amp; News</a><a class="result__snippet" href="#">Today &amp; tomorrow</a>';
  const parsedHtml = parseDuckDuckGoHtml(html);
  expect(parsedHtml).toEqual([{
    title: "Example & News",
    url: "https://example.com/path?name=hello%26world",
    snippet: "Today & tomorrow",
  }]);

  const liteHtml = '<a href="https://example.com/lite" class="result-link">Lite Result</a><td class="result-snippet">Lite snippet</td>';
  expect(parseDuckDuckGoLite(liteHtml)).toEqual([{
    title: "Lite Result",
    url: "https://example.com/lite",
    snippet: "Lite snippet",
  }]);

  const markdown = [
    "Title: test",
    "",
    "## [Top Floor Boss : r/playboicarti - Reddit](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.reddit.com%2Fr%2Fplayboicarti%2Fcomments%2Fna1drg%2Ftop_floor_boss%2F&rut=x)",
    "",
    "[www.reddit.com/r/playboicarti/comments/na1drg/top_floor_boss/](https://duckduckgo.com/l/?uddg=x)",
    "",
    "A subreddit dedicated to **Playboi Carti** discussion.",
    "",
    "## [Second result](https://example.com/two)",
    "",
    "Second snippet.",
  ].join("\n");
  const parsed = parseJinaDuckDuckGoMarkdown(markdown);
  expect(parsed[0]).toEqual({
    title: "Top Floor Boss : r/playboicarti - Reddit",
    url: "https://www.reddit.com/r/playboicarti/comments/na1drg/top_floor_boss/",
    snippet: "A subreddit dedicated to Playboi Carti discussion.",
  });
  expect(parsed[1]).toEqual({ title: "Second result", url: "https://example.com/two", snippet: "Second snippet." });

  const liteMarkdown = [
    "Title: lite at DuckDuckGo",
    "URL Source: http://lite.duckduckgo.com/lite/?q=top+floor+boss",
    "Markdown Content:",
    "1.[Top Floor Boss : r/playboicarti - Reddit](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.reddit.com%2Fr%2Fplayboicarti%2Fcomments%2Fna1drg%2Ftop_floor_boss%2F&rut=x)",
    "546K subscribers in the **playboicarti** community.",
    "www.reddit.com/r/playboicarti/comments/na1drg/top_floor_boss/",
    "2.[Second result](https://example.com/two)",
    "Second snippet.",
    "Feedback",
  ].join("\n");
  const parsedLite = parseJinaDuckDuckGoMarkdown(liteMarkdown);
  expect(parsedLite).toHaveLength(2);
  expect(parsedLite[0].url).toBe("https://www.reddit.com/r/playboicarti/comments/na1drg/top_floor_boss/");
  expect(parsedLite[0].snippet).toContain("546K subscribers");
  expect(parsedLite[1]).toEqual({ title: "Second result", url: "https://example.com/two", snippet: "Second snippet." });
});

test("runWebSearch uses one primary provider and returns distinct outcomes", async () => {
  const originalFetch = globalThis.fetch;
  try {
    // Success: single keyless primary request, results normalized/deduped.
    const calls: string[] = [];
    globalThis.fetch = (async (url: any) => {
      const target = String(url);
      calls.push(target);
      if (target.startsWith("https://r.jina.ai/http://html.duckduckgo.com/html/")) {
        return new Response(JINA_NEWS, { status: 200 });
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;
    const ok = await runWebSearch("latest AI news");
    expect(ok.status).toBe("results");
    if (ok.status === "results") {
      expect(ok.provider).toBe("duckduckgo_jina");
      expect(ok.results).toHaveLength(2);
      expect(ok.results[0].url).toBe("https://example.com/news?a=1");
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("r.jina.ai/http://html.duckduckgo.com");
    expect(await webSearch("latest AI news")).toHaveLength(2);

    // No matches for a live query: no Wikipedia fallback and no extra scraping endpoints.
    calls.length = 0;
    globalThis.fetch = (async (url: any) => {
      const target = String(url);
      calls.push(target);
      return new Response(JINA_NO_RESULTS, { status: 200 });
    }) as any;
    const none = await runWebSearch("latest AI news");
    expect(none.status).toBe("no_matches");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("r.jina.ai");

    // Provider auth/throttle error is distinct from no matches and does not silently become [].
    calls.length = 0;
    globalThis.fetch = (async (url: any) => {
      calls.push(String(url));
      return new Response("denied", { status: 429 });
    }) as any;
    const unavailable = await runWebSearch("latest AI news");
    expect(unavailable.status).toBe("provider_unavailable");
    if (unavailable.status === "provider_unavailable") expect(unavailable.reason).toBe("http_429");
    expect(calls).toHaveLength(1);

    // Warning/markup failure page is unavailable, not no_matches.
    globalThis.fetch = (async () => new Response("Title: x\n\nWarning: Target URL returned error 403: Forbidden\nMarkdown Content:\n", { status: 200 })) as any;
    const blocked = await runWebSearch("latest AI news");
    expect(blocked.status).toBe("provider_unavailable");
    if (blocked.status === "provider_unavailable") expect(blocked.reason).toBe("provider_error_page");

    // Cancellation returns cancelled with zero provider calls.
    const ac = new AbortController();
    ac.abort();
    calls.length = 0;
    globalThis.fetch = (async (url: any) => { calls.push(String(url)); return new Response("", { status: 200 }); }) as any;
    const cancelled = await runWebSearch("latest AI news", { signal: ac.signal });
    expect(cancelled.status).toBe("cancelled");
    expect(calls).toHaveLength(0);

    // Quoted query retry strips quotes and shares the same provider/deadline.
    calls.length = 0;
    globalThis.fetch = (async (url: any) => {
      const target = String(url);
      calls.push(target);
      if (target.includes("%22")) return new Response(JINA_NO_RESULTS, { status: 200 });
      return new Response(JINA_NEWS, { status: 200 });
    }) as any;
    const retried = await runWebSearch('"top floor boss" Carti meaning', { maxResults: 2 });
    expect(retried.status).toBe("results");
    if (retried.status === "results") expect(retried.queryUsed).toBe("top floor boss Carti meaning");
    expect(calls).toHaveLength(2);
    expect(calls.every((url) => url.includes("r.jina.ai/http://html.duckduckgo.com"))).toBe(true);

    // Tavily is primary when configured; fetch only targets Tavily.
    calls.length = 0;
    globalThis.fetch = (async (url: any) => {
      calls.push(String(url));
      if (String(url) === "https://api.tavily.com/search") {
        return Response.json({ results: [{ title: "Tavily title", url: "https://tavily.example/story", content: "Tavily snippet" }] });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as any;
    const tavily = await runWebSearch("latest AI news", { apiKey: "tvly-test" });
    expect(tavily.status).toBe("results");
    if (tavily.status === "results") {
      expect(tavily.provider).toBe("tavily");
      expect(tavily.results).toEqual([{ title: "Tavily title", url: "https://tavily.example/story", snippet: "Tavily snippet" }]);
    }
    expect(calls).toEqual(["https://api.tavily.com/search"]);

    // Wikipedia fallback only for encyclopedic queries when the primary is unavailable.
    calls.length = 0;
    globalThis.fetch = (async (url: any) => {
      const target = String(url);
      calls.push(target);
      if (target.startsWith("https://r.jina.ai/")) return new Response("denied", { status: 503 });
      if (target.startsWith("https://en.wikipedia.org/")) {
        return Response.json({ query: { search: [{ title: "Playboi Carti", snippet: "American rapper" }] } });
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;
    const wiki = await runWebSearch("Playboi Carti");
    expect(wiki.status).toBe("results");
    if (wiki.status === "results") {
      expect(wiki.provider).toBe("wikipedia");
      expect(wiki.results[0].url).toContain("en.wikipedia.org/wiki/Playboi_Carti");
    }
    expect(calls.some((url) => url.includes("r.jina.ai"))).toBe(true);
    expect(calls.some((url) => url.includes("en.wikipedia.org"))).toBe(true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("model-selected search runs lookup before answering, persists server sources, and logs private-free diagnostics", async () => {
  const db = sqliteD1();
  await setupThread(db);
  const originalFetch = globalThis.fetch;
  const fetchUrls: string[] = [];
  const modelBodies: any[] = [];
  let searchUrl = "";
  let modelCalls = 0;
  globalThis.fetch = (async (url: any, init: any) => {
    const target = String(url);
    fetchUrls.push(target);
    if (target.startsWith("https://r.jina.ai/")) {
      searchUrl = target;
      return new Response(JINA_NEWS, { status: 200 });
    }
    if (target.includes("opencode.ai")) {
      modelCalls++;
      const body = JSON.parse(init.body);
      modelBodies.push(body);
      if (modelCalls === 1) {
        expect(body.tools.some((tool: any) => (tool.name || tool.function?.name) === "search_web")).toBe(true);
        return emberToolStream([{ name: "search_web", args: { query: "latest AI news" } }], "let me check");
      }
      return emberStream("It's Destroy Lonely's track. The source confirms it.");
    }
    throw new Error(`unexpected fetch ${target}`);
  }) as any;
  try {
    const jobs: Promise<any>[] = [];
    const response = await threadHandler(makeContext(db, {
      threadId: "search-thread",
      turnId: "search-turn",
      text: "what happened with latest ai news?",
    }, { jobs }));
    const events = await parseEvents(response);
    const done = events.find((event) => event.type === "done");
    expect(done?.turn.assistantText).toContain("Destroy Lonely");
    expect(done?.turn.status).toBe("complete");
    expect(done?.turn.sources).toEqual([
      { title: "Example News", url: "https://example.com/news?a=1" },
      { title: "Second Source", url: "https://example.com/second" },
    ]);
    expect(events.some((event) => event.type === "status" && event.code === "searching")).toBe(true);
    expect(events.filter((event) => event.type === "sources").at(-1)?.sources).toHaveLength(2);

    // The model chose the search query; the synthesis call gets bounded results data with tools disabled.
    expect(new URL(searchUrl).searchParams.get("q")).toBe("latest AI news");
    expect(modelBodies).toHaveLength(2);
    expect(modelBodies[0].tools.some((tool: any) => (tool.name || tool.function?.name) === "search_web")).toBe(true);
    expect(modelBodies[1].tools).toBeUndefined();
    const modelInput = JSON.stringify(modelBodies[1].input);
    expect(modelInput).toContain("WEB SEARCH RESULTS");
    expect(modelInput).toContain("Example News");
    expect(modelInput).toContain("https://example.com/news?a=1");
    expect(modelInput).toContain("Source links are shown to the user separately");

    const row: any = await db.prepare("SELECT status, assistant_text, request_action, sources_json FROM chat_turns WHERE id='search-turn'").first();
    expect(row.status).toBe("complete");
    expect(row.request_action).toBeNull();
    expect(row.assistant_text).toContain("Destroy Lonely");
    expect(JSON.parse(row.sources_json)[0].url).toBe("https://example.com/news?a=1");

    await Promise.allSettled(jobs);
    const log: any = await db.prepare("SELECT endpoint, model, ok, error FROM model_calls WHERE endpoint='web_search' LIMIT 1").first();
    expect(log?.ok).toBe(1);
    expect(log?.model).toBe("duckduckgo_jina");
    expect(log?.error).toContain("requested=1");
    expect(log?.error).toContain("dispatched=1");
    expect(log?.error).toContain("outcome=results");
    expect(log?.error).toContain("answer=ok");
    expect(log?.error).not.toContain("latest ai news");
    expect(log?.error).not.toContain("Example News");
  } finally {
    globalThis.fetch = originalFetch;
    db.sqlite.close();
  }
});

test("regular chat discloses a skipped explicit search without forwarding private context", async () => {
  const db = sqliteD1();
  await setupThread(db);
  const originalFetch = globalThis.fetch;
  const fetchUrls: string[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    const target = String(url);
    fetchUrls.push(target);
    if (target.includes("opencode.ai")) {
      const body = JSON.parse(init.body);
      expect(body.tools.some((tool: any) => (tool.name || tool.function?.name) === "search_web")).toBe(true);
      return emberStream("Just a normal answer without searching.");
    }
    throw new Error(`unexpected fetch ${target}`);
  }) as any;
  try {
    const response = await threadHandler(makeContext(db, {
      threadId: "search-thread",
      turnId: "no-search-turn",
      text: "search the web for latest AI news",
    }));
    const events = await parseEvents(response);
    expect(events.find((event) => event.type === "done")?.turn.assistantText).toContain("couldn’t run that search");
    expect(fetchUrls).toHaveLength(1);
    expect(fetchUrls[0]).toContain("opencode.ai");
    const row: any = await db.prepare("SELECT request_action, status FROM chat_turns WHERE id='no-search-turn'").first();
    expect(row.request_action).toBeNull();
    expect(row.status).toBe("complete");
  } finally {
    globalThis.fetch = originalFetch;
    db.sqlite.close();
  }
});

test("synthesis failure after successful lookup fails the turn, keeps sources visible, and never saves the preamble as the answer", async () => {
  const db = sqliteD1();
  await setupThread(db);
  const originalFetch = globalThis.fetch;
  let modelCalls = 0;
  globalThis.fetch = (async (url: any, init: any) => {
    const target = String(url);
    if (target.includes("opencode.ai")) {
      modelCalls++;
      if (modelCalls === 1) {
        const body = JSON.parse(init.body);
        expect(body.tools.some((tool: any) => (tool.name || tool.function?.name) === "search_web")).toBe(true);
        return emberToolStream([{ name: "search_web", args: { query: "latest AI news" } }], "let me check");
      }
      return new Response("upstream down", { status: 503 });
    }
    if (target.startsWith("https://r.jina.ai/")) return new Response(JINA_NEWS, { status: 200 });
    throw new Error(`unexpected fetch ${target}`);
  }) as any;
  try {
    const response = await threadHandler(makeContext(db, {
      threadId: "search-thread",
      turnId: "failed-answer-turn",
      text: "what happened with latest ai news?",
    }));
    const events = await parseEvents(response);
    expect(events.some((event) => event.type === "done")).toBe(false);
    const error = events.find((event) => event.type === "error");
    expect(error?.code).toBe("search_answer_failed");
    expect(error?.sources).toEqual([
      { title: "Example News", url: "https://example.com/news?a=1" },
      { title: "Second Source", url: "https://example.com/second" },
    ]);
    expect(events.filter((event) => event.type === "sources").at(-1)?.sources).toHaveLength(2);
    expect(events.filter((event) => event.type === "delta").map((event) => event.text).join("")).not.toContain("It's");
    const row: any = await db.prepare("SELECT status, assistant_text, sources_json FROM chat_turns WHERE id='failed-answer-turn'").first();
    expect(row.status).toBe("failed");
    expect(row.assistant_text).toBe("");
    expect(JSON.parse(row.sources_json)).toHaveLength(2);
  } finally {
    globalThis.fetch = originalFetch;
    db.sqlite.close();
  }
});

test("invalid or malformed search_web arguments fail explicitly without dispatching the raw chat text to a provider", async () => {
  const originalFetch = globalThis.fetch;
  for (const badArgs of ["{}", '{"query":']) {
    const db = sqliteD1();
    await setupThread(db, "bad-args-thread");
    const fetchUrls: string[] = [];
    let modelCalls = 0;
    globalThis.fetch = (async (url: any) => {
      const target = String(url);
      fetchUrls.push(target);
      if (target.includes("opencode.ai")) {
        modelCalls++;
        return emberToolStream([{ name: "search_web", args: badArgs }], "checking");
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;
    try {
      const response = await threadHandler(makeContext(db, {
        threadId: "bad-args-thread",
        turnId: "bad-args-turn",
        text: "my private message about Sara and the latest AI news",
      }));
      const events = await parseEvents(response);
      expect(events.some((event) => event.type === "done")).toBe(false);
      expect(events.find((event) => event.type === "error")?.code).toBe("search_invalid");
      expect(modelCalls).toBe(1);
      expect(fetchUrls.every((target) => target.includes("opencode.ai"))).toBe(true);
      const row: any = await db.prepare("SELECT status, assistant_text FROM chat_turns WHERE id='bad-args-turn'").first();
      expect(row.status).toBe("failed");
      expect(row.assistant_text).toBe("");
    } finally {
      db.sqlite.close();
    }
  }
  globalThis.fetch = originalFetch;
});

test("search provider failure and genuine no matches are handled distinctly for model-selected search", async () => {
  const db = sqliteD1();
  await setupThread(db);
  const originalFetch = globalThis.fetch;
  try {
    // Provider unavailable -> explicit failure, no fabricated answer, no synthesis call.
    let modelCalls = 0;
    globalThis.fetch = (async (url: any) => {
      const target = String(url);
      if (target.startsWith("https://r.jina.ai/")) return new Response("down", { status: 503 });
      if (target.includes("opencode.ai")) {
        modelCalls++;
        if (modelCalls === 1) return emberToolStream([{ name: "search_web", args: { query: "latest AI news" } }], "checking");
        return emberStream("synthesis should not be called");
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;
    const unavailableResponse = await threadHandler(makeContext(db, {
      threadId: "search-thread",
      turnId: "unavailable-turn",
      text: "what happened with latest ai news?",
    }));
    const unavailableEvents = await parseEvents(unavailableResponse);
    expect(unavailableEvents.some((event) => event.type === "done")).toBe(false);
    expect(unavailableEvents.find((event) => event.type === "error")?.code).toBe("search_unavailable");
    expect(modelCalls).toBe(1);
    const failedRow: any = await db.prepare("SELECT status, assistant_text FROM chat_turns WHERE id='unavailable-turn'").first();
    expect(failedRow.status).toBe("failed");
    expect(failedRow.assistant_text).toBe("");

    // Genuine no matches -> model is told search returned no matches and must still produce the answer.
    modelCalls = 0;
    const modelBodies: any[] = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const target = String(url);
      if (target.startsWith("https://r.jina.ai/")) return new Response(JINA_NO_RESULTS, { status: 200 });
      if (target.includes("opencode.ai")) {
        modelCalls++;
        const body = JSON.parse(init.body);
        modelBodies.push(body);
        if (modelCalls === 1) return emberToolStream([{ name: "search_web", args: { query: "latest AI news" } }], "checking");
        return emberStream("I couldn't find any results for that search.");
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;
    const noneResponse = await threadHandler(makeContext(db, {
      threadId: "search-thread",
      turnId: "no-matches-turn",
      text: "what happened with latest ai news?",
    }));
    const noneEvents = await parseEvents(noneResponse);
    const done = noneEvents.find((event) => event.type === "done");
    expect(done?.turn.assistantText).toContain("couldn't find any results");
    expect(done?.turn.sources).toBeUndefined();
    expect(modelCalls).toBe(2);
    expect(JSON.stringify(modelBodies[1].input)).toContain("returned no matches");
    const okRow: any = await db.prepare("SELECT status FROM chat_turns WHERE id='no-matches-turn'").first();
    expect(okRow.status).toBe("complete");
  } finally {
    globalThis.fetch = originalFetch;
    db.sqlite.close();
  }
});

test("incognito keeps search disabled and says so if asked", async () => {
  const db = sqliteD1();
  await ensureAppSchema(db);
  const originalFetch = globalThis.fetch;
  const fetchUrls: string[] = [];
  let systemPrompt = "";
  let toolNames: string[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    fetchUrls.push(String(url));
    const body = JSON.parse(init.body);
    systemPrompt = body.messages?.[0]?.content || body.instructions || "";
    toolNames = Array.isArray(body.tools) ? body.tools.map((tool: any) => tool.function?.name || tool.name) : [];
    return chatStream("I can't search in incognito, but I can still help with the message.");
  }) as any;
  try {
    const response = await threadHandler(makeContext(db, {
      mode: "incognito",
      turnId: "inc-search-turn",
      text: "search the web for latest AI news",
    }));
    const events = await parseEvents(response);
    expect(events.find((event) => event.type === "done")?.turn.assistantText).toContain("incognito");
    expect(fetchUrls).toHaveLength(1);
    expect(fetchUrls[0]).toContain("opencode.ai");
    expect(systemPrompt).toContain("web search is disabled");
    expect(toolNames).not.toContain("search_web");
  } finally {
    globalThis.fetch = originalFetch;
    db.sqlite.close();
  }
});

test("model-selected search_web is honored even when draft_replies is emitted alongside it", async () => {
  const db = sqliteD1();
  await setupThread(db);
  const originalFetch = globalThis.fetch;
  try {
    let modelCalls = 0;
    let searchCalls = 0;
    globalThis.fetch = (async (url: any, init: any) => {
      const target = String(url);
      if (target.includes("opencode.ai")) {
        modelCalls++;
        if (modelCalls === 1) {
          return emberToolStream([
            { name: "draft_replies", args: { draft_goal: "reply" } },
            { name: "search_web", args: { query: "top floor boss carti" } },
          ], "checking");
        }
        const body = JSON.parse(init.body);
        expect(body.input ? JSON.stringify(body.input) : JSON.stringify(body.messages)).toContain("WEB SEARCH RESULTS");
        return emberStream("Search answer.");
      }
      if (target.startsWith("https://r.jina.ai/")) { searchCalls++; return new Response(JINA_NEWS, { status: 200 }); }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;
    const searched = await threadHandler(makeContext(db, {
      threadId: "search-thread",
      turnId: "conflict-search-turn",
      text: "what does top floor boss mean?",
    }));
    const searchEvents = await parseEvents(searched);
    const searchDone = searchEvents.find((event) => event.type === "done");
    expect(searchDone?.turn.assistantText).toContain("Search answer");
    expect(searchDone?.turn.card).toBeUndefined();
    expect(searchDone?.turn.sources).toHaveLength(2);
    expect(searchCalls).toBe(1);
  } finally {
    globalThis.fetch = originalFetch;
    db.sqlite.close();
  }
});

test("runWebSearch uses Groq browser_search when GROQ_API_KEY is configured without Tavily", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const target = String(url);
      calls.push({ url: target, body: init?.body ? JSON.parse(init.body) : null });
      if (target === "https://api.groq.com/openai/v1/chat/completions") {
        return Response.json({
          choices: [{
            message: {
              content: "Ye released “Out of My Mind” on November 27, 2026【1†L5-L8】.",
              executed_tools: [
                {
                  name: "browser.search",
                  type: "browser_search",
                  search_results: {
                    results: [
                      { title: "Kanye West Releases ‘Out of My Mind’ Single", url: "https://www.billboard.com/music/out-of-my-mind/", content: "" },
                      { title: "OUT OF MY MIND - Spotify", url: "https://open.spotify.com/track/abc", content: "" },
                    ],
                  },
                },
                {
                  name: "browser.open",
                  type: "browser_search",
                  search_results: {
                    results: [
                      { title: "www.billboard.com - viewing lines [0 - 50] of 50", url: "https://www.billboard.com/music/out-of-my-mind/", content: "L0: Kanye West dropped Out of My Mind on Friday." },
                    ],
                  },
                },
              ],
            },
          }],
        });
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as any;

    const outcome = await runWebSearch("ye latest song released", { groqApiKey: "gsk-test" });
    expect(outcome.status).toBe("results");
    if (outcome.status === "results") {
      expect(outcome.provider).toBe("groq_search");
      expect(outcome.results).toHaveLength(2);
      expect(outcome.results[0].title).toBe("Kanye West Releases ‘Out of My Mind’ Single");
      expect(outcome.results[0].url).toBe("https://www.billboard.com/music/out-of-my-mind/");
      expect(outcome.results[0].snippet).toContain("Out of My Mind");
      expect(outcome.results[0].snippet).not.toContain("【");
      expect(outcome.results[0].snippet).toContain("dropped Out of My Mind");
      expect(outcome.results[1].url).toBe("https://open.spotify.com/track/abc");
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].body?.model).toBe("openai/gpt-oss-20b");
    expect(calls[0].body?.tools).toEqual([{ type: "browser_search" }]);

    // Empty search results from Groq map to no_matches, not provider_unavailable.
    globalThis.fetch = (async () => Response.json({
      choices: [{ message: { content: "No results.", executed_tools: [{ name: "browser.search", search_results: { results: [] } }] } }],
    })) as any;
    const empty = await runWebSearch("latest nonexistent thing", { groqApiKey: "gsk-test" });
    expect(empty.status).toBe("no_matches");

    // HTTP errors map cleanly to provider_unavailable.
    globalThis.fetch = (async () => new Response("rate limited", { status: 429 })) as any;
    const err = await runWebSearch("latest AI news", { groqApiKey: "gsk-test" });
    expect(err.status).toBe("provider_unavailable");
    if (err.status === "provider_unavailable") {
      expect(err.provider).toBe("groq_search");
      expect(err.reason).toBe("http_429");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
