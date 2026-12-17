# Plan 017: Persist turn debug events and structured web-search diagnostics

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report - do not improvise. When done, update the status row for this plan in
> `plans/README.md` unless a reviewer dispatched you and maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat 602f45d..HEAD -- functions/api/schema.ts functions/lib/webSearch.ts functions/lib/modelApi.ts functions/api/opencode/thread.ts functions/api/opencode/ functions/api/chat/threads/[id].ts functions/api/chat/threads/[id]/debug.ts functions/api/chat/settings.ts functions/lib/turnDebug.ts functions/lib/chatEngine.test.ts`
> If any in-scope file changed since this commit, compare the "Current state"
> excerpts against the live code before proceeding; on a mismatch, treat it as
> a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: none
- **Category**: direction / observability
- **Planned at**: commit `602f45d`, 2026-12-17

## Why this matters

Chat currently hides why things happened. A web search can silently fall
through every provider and the model only sees "no usable results"; there is no
persisted query, provider attempt, status/classification, snippet list, or
latency. `model_calls` records only endpoint/model/latency/ok/error and has no
thread, turn, phase, or bubble timing. When a reply is wrong or a tool fails,
there is nothing auditable after the request ends.

This plan creates the durable event backbone for Chat turns, captures a
structured web-search diagnostic for every `search_web` call, adds a retry API
the future Activity panel can call, and records model/tool/bubble timing. It
intentionally does not add UI; Plan 018 consumes this API.

## Current state

Relevant files:

- `functions/lib/webSearch.ts` - keyless/Tavily search chain. `webSearch()`
  returns only `WebSearchResult[]`; provider functions catch errors and return
  `[]`, losing which provider failed and why.
- `functions/api/opencode/thread.ts` - `runSearchContinuation(query)` calls
  `webSearch`, builds the untrusted-results message, and catches all errors.
  The main conversational flow is around line 891 (`searchCall`) and the
  continuation is at lines 1035-1089.
- `functions/lib/modelApi.ts` - `streamModelReply()` returns
  `{ toolCalls, model }`; it can measure first-text timing but does not expose
  it or accept an event callback.
- `functions/api/schema.ts` - `ensureAppSchema()` creates `chat_threads`,
  `chat_turns`, `chat_ledgers`, `user_settings`. There is no turn-event table.
- `functions/api/chat/threads/[id].ts` - GET thread, rewind, delete. Rewind
  deletes turns; delete deletes all turns for a thread.
- `functions/api/chat/settings.ts` - `DELETE ?scope=chats` deletes all chats.
- `functions/api/opencode/turn.ts` - resume stream proxy; does not need changes.
- `functions/api/_middleware.ts:106` - `isAiEndpoint()` treats every
  `/api/opencode*` path except `/api/opencode/turn` as rate-limited AI traffic.
  A new `/api/opencode/search` route therefore inherits auth + rate limiting.

Excerpts to confirm before editing:

```ts
// functions/lib/webSearch.ts:237-255
export async function webSearch(
  query: string,
  opts: { apiKey?: string; maxResults?: number; signal?: AbortSignal } = {},
): Promise<WebSearchResult[]> {
  const cleaned = query.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!cleaned) return [];
  const maxResults = Math.max(1, Math.min(opts.maxResults ?? 5, 8));
  if (opts.apiKey && opts.apiKey.trim()) {
    const tavily = await searchTavily(cleaned, opts.apiKey.trim(), maxResults, opts.signal);
    if (tavily.length) return tavily;
  }
  const ddg = await searchDuckDuckGo(cleaned, maxResults, opts.signal);
  if (ddg.length) return ddg;
  const jina = await searchJinaDuckDuckGo(cleaned, maxResults, opts.signal);
  if (jina.length) return jina;
  return searchWikipedia(cleaned, maxResults, opts.signal);
}
```

```ts
// functions/api/opencode/thread.ts:1035-1060 (abridged)
async function runSearchContinuation(query: string) {
  const t1 = Date.now();
  let results: WebSearchResult[] = [];
  try {
    results = await webSearch(query, {
      apiKey: typeof env?.TAVILY_API_KEY === "string" ? env.TAVILY_API_KEY : undefined,
      signal: AbortSignal.any([turnAbort.signal, AbortSignal.timeout(16_000)]),
    });
  } catch {
    results = [];
  }
  const resultsText = results.length
    ? results.map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\n${r.snippet}`).join("\n\n")
    : "The live search returned no usable results.";
  ...
}
```

```ts
// functions/api/schema.ts:263-289
CREATE TABLE IF NOT EXISTS chat_turns (...);
CREATE INDEX IF NOT EXISTS idx_chat_turns_thread_created ON chat_turns(thread_id, created_at, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_turns_thread_pending ON chat_turns(thread_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS chat_ledgers (...);
```

Repo conventions:

- Server code is TypeScript in `functions/`, with handlers receiving
  `context = { env, request, data }`.
- D1 access is raw `db.prepare(sql).bind(...).run()/first()/all()`; schema DDL
  is added inside `ensureAppSchema()` in `functions/api/schema.ts` using
  `runSchemaStatement()`.
- Best-effort logging uses `try/catch` and never fails the user request; see
  `functions/lib/telemetry.ts`.
- Tests use Bun (`bun test`); `functions/lib/chatEngine.test.ts` has
  `sqliteD1()` (a D1-compatible `bun:sqlite` wrapper) and handler tests that
  monkeypatch `globalThis.fetch`.
- No new dependencies. Match existing 2-space style and no semicolon-free
  formatting; this repo uses semicolons.

## Commands you will need

| Purpose    | Command                 | Expected on success |
|------------|-------------------------|---------------------|
| Typecheck  | `npm run typecheck`     | exit 0, no errors   |
| Tests      | `bun test`              | all tests pass      |
| Build      | `npm run build`         | exit 0, `dist/` built |
| Focused DB | `bun test functions/lib/chatEngine.test.ts` | all pass |

## Suggested executor toolkit

- No special skill required. Read `functions/lib/webSearch.ts`,
  `functions/api/opencode/thread.ts` search block, and
  `functions/lib/chatEngine.test.ts` helpers before coding.

## Scope

**In scope** (only these files should be modified/created):

- `functions/api/schema.ts`
- `functions/lib/webSearch.ts`
- `functions/lib/modelApi.ts`
- `functions/lib/turnDebug.ts` (new)
- `functions/lib/chatEngine.test.ts`
- `functions/api/opencode/thread.ts`
- `functions/api/opencode/search.ts` (new)
- `functions/api/chat/threads/[id].ts`
- `functions/api/chat/threads/[id]/debug.ts` (new)
- `functions/api/chat/settings.ts`

**Out of scope** (do NOT touch):

- `functions/api/chat/ledger.ts` - memory provenance is Plan 019.
- `app/components/*` - debug UI is Plan 018; do not add frontend here.
- `worker/src/index.ts` - the DO runner simply proxies NDJSON events; no
  worker change is needed for event persistence.
- Existing search provider URLs/parsers except to add diagnostics; do not
  change the fallback order or result schema fields
  (`title`, `url`, `snippet`).

## Git workflow

- Branch: `advisor/017-turn-debug-search-diagnostics` (or the operator's
  current branch if instructed to stay on it).
- Commit once per logical step or one scoped commit; message style matches
  recent history, e.g. `Add turn debug events and search diagnostics`.
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Add the turn debug event table

In `functions/api/schema.ts` inside `ensureAppSchema()` after the
`chat_turns` indexes (around line 289), add:

```sql
CREATE TABLE IF NOT EXISTS chat_turn_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
)
```

Add:

```sql
CREATE INDEX IF NOT EXISTS idx_chat_turn_events_turn ON chat_turn_events(turn_id, uid, id)
CREATE INDEX IF NOT EXISTS idx_chat_turn_events_thread ON chat_turn_events(thread_id, uid, id)
```

Use `await runSchemaStatement(...)` for each statement in the existing style.
Keep `ensureAppSchema` idempotent on repeated calls.

**Verify**: `npm run typecheck` -> exit 0.

### Step 2: Create `functions/lib/turnDebug.ts`

Create a small helper module with these exports:

```ts
export type TurnDebugEventKind =
  | "search"
  | "model"
  | "tool"
  | "bubble"
  | "attachment"
  | "status"
  | "error"
  | "turn";

export interface TurnDebugEventInput {
  uid: string;
  threadId: string;
  turnId: string;
  kind: TurnDebugEventKind;
  payload: Record<string, unknown>;
}

export interface StoredTurnDebugEvent {
  id: number;
  turnId: string;
  threadId: string;
  kind: TurnDebugEventKind;
  payload: Record<string, unknown>;
  createdAt: string;
}

export async function recordTurnEvent(db: any, input: TurnDebugEventInput): Promise<void>;
export async function listTurnEvents(db: any, args: { uid: string; threadId: string; turnId: string; limit?: number }): Promise<StoredTurnDebugEvent[]>;
export function createBubbleLatencyTracker(startedAtMs: number, onBubble: (event: { index: number; firstTextMs: number }) => void): { observe(fullAssistantText: string): void; finish(fullAssistantText: string): void };
```

Implementation requirements:

- `recordTurnEvent` serializes `payload` with `JSON.stringify`, caps the JSON
  string at 24,000 chars (if larger, replace payload with
  `{ truncated: true, preview: json.slice(0, 24000) }` rather than throwing),
  inserts with `created_at = new Date().toISOString()`, and catches all errors
  so debug logging never breaks a turn.
- `listTurnEvents` returns events ordered by `id ASC`, limited to 200 by
  default, parsing `payload_json`; malformed JSON becomes `{ raw: "..." }`.
  It must never return events for another `uid`, `threadId`, or `turnId`.
- `createBubbleLatencyTracker` splits the running assistant text into bubbles
  on blank-line boundaries (`/\n\s*\n/`). When a new bubble appears (including
  the first text), call `onBubble({ index: bubbleIndex, firstTextMs: Math.max(0, Date.now() - startedAtMs) })`
  once per bubble. `finish(text)` records the final bubble if text exists and
  it was not recorded yet. Empty/whitespace-only text records nothing.
- Use zero dependencies; keep the implementation under ~120 lines.

**Verify**: `npm run typecheck` -> exit 0.

### Step 3: Refactor `webSearch.ts` to emit structured diagnostics

Keep `webSearch(query, opts): Promise<WebSearchResult[]>` as the public
compatibility wrapper. Add and export:

```ts
export type SearchAttemptKind =
  | "ok"
  | "empty"
  | "blocked"
  | "timeout"
  | "http_error"
  | "network_error"
  | "parse_error"
  | "skipped";

export interface SearchAttemptDiagnostic {
  provider: string;          // "tavily" | "duckduckgo_html" | "duckduckgo_lite" | "jina_duckduckgo_html" | "jina_duckduckgo_lite" | "wikipedia"
  kind: SearchAttemptKind;
  ok: boolean;
  status: number | null;
  errorCode: string | null;
  elapsedMs: number;
  resultCount: number;
  urlHost?: string;
}

export interface SearchDiagnostic {
  query: string;
  startedAt: string;
  elapsedMs: number;
  results: number;
  providerUsed: string | null;
  empty: boolean;
  timedOut: boolean;
  blocked: boolean;
  attempts: SearchAttemptDiagnostic[];
}

export async function searchWebDetailed(
  query: string,
  opts: { apiKey?: string; maxResults?: number; signal?: AbortSignal } = {},
): Promise<{ results: WebSearchResult[]; diagnostic: SearchDiagnostic }>;
```

Classification rules (implement deterministically):

- Fetch returns 200 and parser yields results -> attempt `ok`, stop chain.
- Fetch returns 200 but parser yields 0 results -> attempt `empty`; continue.
- Fetch returns 202 -> attempt `blocked` with `errorCode: "challenge_202"`; continue.
- Fetch returns 403/429 -> attempt `blocked` with `errorCode: "http_403"`/`"http_429"`; continue.
- Other non-2xx -> attempt `http_error` with `errorCode: "http_<status>"` and `status`; continue.
- Throw with name `TimeoutError` or `AbortError` -> attempt `timeout` with
  `errorCode: "timeout"`; continue. If the outer caller signal was already
  aborted, stop immediately with the attempt marked `timeout` and do not make
  further provider calls.
- Other thrown fetch/parse error -> `network_error` (or `parse_error` if in
  parsing) with `errorCode` = error name/message truncated to 120 chars.
- Provider disabled because no `apiKey` -> do not add a `skipped` row for
  Tavily when key is absent (keep diagnostics focused on attempted paths);
  if you choose to record skipped providers, keep them out of `attempts` or
  clearly mark `kind: "skipped"` and never count them as failures. Pick one
  behavior and test it consistently.
- `diagnostic.empty` is true when `results.length === 0`; `timedOut` is true
  when any attempt is `timeout`; `blocked` is true when any attempt is
  `blocked`; `providerUsed` is the provider of the first `ok` attempt.
- Each provider attempt must have `elapsedMs` measured around that attempt,
  and `urlHost` set to the request host (e.g. `api.tavily.com`) when known.
- Query is normalized exactly as today (`replace(/\s+/g," ").trim().slice(0,400)`).
- Do not include API keys or full arbitrary response bodies in diagnostics.

`webSearch()` must be `return (await searchWebDetailed(...)).results;` so
existing callers/tests keep working. Update internal provider helpers to
return `{ results, attempt }` or take a callback; do not duplicate parsing.

**Verify**: `bun test` -> all existing web-search tests still pass; add new
tests per Step 7.

### Step 4: Add `POST /api/opencode/search` retry endpoint

Create `functions/api/opencode/search.ts` modeled on other handlers in
`functions/api/opencode/` (CORS via `corsHeadersFor`, auth comes from
`functions/api/_middleware.ts`, rate limit is automatic because the path starts
with `/api/opencode`).

Contract:

- `POST` only. Body JSON:
  `{ query: string; threadId?: string; turnId?: string }`.
- Validate `query` is a non-empty string after trim; 1-400 chars; otherwise
  return 400 `{ error: "invalid_input" }`.
- `uid = data?.user?.uid`; no uid -> 401.
- If `threadId` or `turnId` is supplied, require both and verify the
  `chat_turns` row belongs to `uid` and `thread_id` using `resolveChatDb(env)`;
  invalid ownership -> 404 `{ error: "not_found" }` (do not leak existence).
- Call `searchWebDetailed(query, { apiKey: env.TAVILY_API_KEY })`.
- If verified turn exists, call `recordTurnEvent(db, {
  uid, threadId, turnId, kind: "search",
  payload: { source: "retry", query, results: results.slice(0, 8), diagnostic } })`
  (results include `title`, `url`, `snippet`; cap each snippet to 600 chars).
- Return 200 `{ results, diagnostic }` with CORS headers.
- On unexpected error, return 502 `{ error: "search_failed" }` without
  crashing the isolate; never expose env values.

**Verify**: `npm run typecheck` -> exit 0.

### Step 5: Record search/model/tool/bubble events in `thread.ts`

Modify `functions/api/opencode/thread.ts`:

1. Import `searchWebDetailed` instead of (or alongside) `webSearch`, import
   `recordTurnEvent`/`createBubbleLatencyTracker`, and import
   `TurnDebugEventKind` if needed.
2. In `runSearchContinuation(query)`:
   - Replace the call with `const { results, diagnostic } = await searchWebDetailed(query, { apiKey, signal: AbortSignal.any([turnAbort.signal, AbortSignal.timeout(16_000)]) })`.
   - Keep the existing `try/catch` fallback to empty results so search errors
     never fail the turn; if the call throws, create a minimal diagnostic with
     `query`, `elapsedMs`, `results: 0`, `attempts: [{ provider: "internal", kind: "network_error", ... }]`.
   - Persist one event:
     `await recordTurnEvent(db, { uid, threadId, turnId: existingTurnId, kind: "search", payload: { source: "chat", query, results: results.slice(0, 8), diagnostic } })`.
     Use the turn id variable already in scope (`turnId` is the route param;
     avoid shadowing mistakes with `turnId` in the nested IIFE).
   - Continue building `resultMessage` exactly as today; include the top
     results' title/url/snippet.
3. Add `firstTextMs` timing to `streamModelReply` in `functions/lib/modelApi.ts`:
   - Change return type to `{ toolCalls: ModelToolCall[]; model: string; firstTextMs: number | null }`.
   - Record `startedAt = Date.now()` before `fetch`; set `firstTextMs` on the
     first non-empty `onText` delta. `null` when no text arrived (tool-only
     calls).
   - Keep all existing parsing behavior identical.
4. Make `callConversationalStream` return the same shape plus `effort`
   (it already knows `cand.model`/`cand.effort`; return `{ ...result, effort: candidate.effort }`).
5. Add a turn-start timestamp and bubble tracker inside the regular async
   turn IIFE (where `assistantText` is declared):
   - `const turnStartedAt = Date.now();`
   - `const bubbleTracker = createBubbleLatencyTracker(turnStartedAt, (b) => { void recordTurnEvent(db, { uid, threadId, turnId, kind: "bubble", payload: b }); });`
   - Call `bubbleTracker.observe(assistantText)` after every `assistantText += ...` in regular chat, think continuation, search continuation, and tool continuation. Call `bubbleTracker.finish(assistantText)` in `commitTurn` before writing persistence.
   - In `commitTurn`, also record a `turn` event with `{ status: "complete", assistantTextLength: persistedText.length, cardKind: finalCard?.kind || null }`.
   - In `finishFailed`, record an `error` event with `{ code, message, timedOut }`.
6. For each conversational stream call, record a `model` event after it
   resolves or throws:
   - Main chat: phase `"chat"`, model/effort from the actual result, latency, firstTextMs, tool names.
   - Think continuation: phase `"think"`, model/effort from `thinkModelCandidate(tier)`, latency, firstTextMs.
   - Search continuation: phase `"search_answer"`, model/effort from `chatCandidates[0]`, latency, firstTextMs.
   - Tool continuation: phase `"tool_continuation"`, latency, firstTextMs.
   - Include `{ model, effort, phase, latencyMs, firstTextMs, toolCalls: toolCalls.map(c => c.name) }`. If the call throws, still record a model event with `{ ok: false, error: message.slice(0, 200) }` when feasible; do not double-fail the turn.
7. Record tool events when the first conversational result contains them:
   - `search_web` is covered by the search event; do not add a duplicate.
   - `think_deeper`: before running continuation, record `kind: "tool"` with
     `{ tool: "think_deeper", tier, reason: String(args?.reason || "").slice(0, 200) }`.
   - `draft_replies`: record `{ tool: "draft_replies", scope, goal: String(args?.draft_goal || "").slice(0, 200) }`.
   - `update_ledger` / `record_feedback`: record `{ tool: name, count }` or a
     short sanitized payload. Do not record full private memory text in debug
     events beyond what is needed; prefer counts and ids.
8. Add a test-friendly export if needed (e.g.
   `export const __test = { ... }` is not required; tests can exercise the
   handler).

**Verify**: `npm run typecheck` and `bun test` -> pass.

### Step 6: Add the read API and cleanup hooks

Create `functions/api/chat/threads/[id]/debug.ts` exposing only `onRequest`
(GET):

- Auth via `data.user.uid`, `checkChatAllowlist`, `resolveChatDb`,
  `ensureAppSchema`; 401/403/503 same pattern as `threads/[id].ts`.
- Parse `threadId` from the URL path using the same `threadIdFromUrl` helper
  (copy the helper or extract it; do not modify unrelated routes beyond what
  is needed). Require `turnId` query param.
- Verify the thread belongs to uid and the turn belongs to `uid + threadId`
  (`chat_turns`); return 404 `{ error: "not_found" }` on mismatch.
- Call `listTurnEvents(db, { uid, threadId, turnId })`; return 200
  `{ turnId, status: String(row.status), createdAt: row.created_at,
  events }`. Each event includes `{ id, kind, payload, createdAt }` (camelCase
  in the API response is fine; keep `payload` parsed JSON).
- Add CORS headers.

Cleanup: add `DELETE FROM chat_turn_events` in the existing delete/rewind paths:

- `functions/api/chat/threads/[id].ts`:
  - `rewind_to`: before/with deleting doomed turns, delete turn events whose
    `turn_id IN (...)` and `uid=?`; use `doomed.map(() => "?")` placeholders
    or delete by `thread_id=? AND uid=? AND turn_id IN (SELECT id FROM chat_turns ... before delete)`
    before the turn rows are deleted (put it in the same `db.batch` list).
  - `DELETE` thread: include `DELETE FROM chat_turn_events WHERE thread_id=? AND uid=?` in the batch.
- `functions/api/chat/settings.ts` `scope === "chats"`: include a delete for
  `chat_turn_events` for the user's doomed threads (before deleting threads;
  add to the batch after turn deletion is fine because the table is keyed by
  thread_id, not FK).

Do not change existing ownership/response semantics of these routes.

**Verify**: `npm run typecheck` -> exit 0.

## Test plan

Add tests in `functions/lib/chatEngine.test.ts` (reuse `sqliteD1()` and the
existing fetch-mocking pattern) and a new
`functions/lib/webSearchDiagnostics.test.ts` if desired:

1. **Search diagnostics classification** (mock `globalThis.fetch` one URL at a
   time):
   - DuckDuckGo HTML returns 202, Lite returns 202, Jina returns valid markdown
     with two results -> diagnostic has 3 attempts in order
     `duckduckgo_html(blocked)`, `duckduckgo_lite(blocked)`,
     `jina_duckduckgo_html(ok)`, `providerUsed: "jina_duckduckgo_html"`,
     `blocked: true`, `empty: false`, resultCounts correct, elapsedMs >= 0.
   - All providers return 200 with empty bodies/empty result lists ->
     `empty: true`, no `providerUsed`.
   - Provider fetch throws `new DOMException("timed out", "TimeoutError")` ->
     attempt kind `timeout`, `timedOut: true`; chain continues.
   - Tavily mock with `apiKey` -> first attempt provider `tavily`, result
     mapping unchanged, `webSearch()` still returns array.
2. **Bubble latency tracker**: feeding `"one"`, `"one\n\ntwo"`,
   `"one\n\ntwo\n\nthree"` emits indexes 0, 1, 2 once each with finite
   `firstTextMs`; `finish("one\n\ntwo")` does not duplicate; empty text emits
   nothing.
3. **Thread search event + debug API**:
   - Mock model tool call `search_web` (use the existing
     `emberToolStream` helper), mock search endpoint fallback, then
     continuation stream. After handler returns `done`, query
     `chat_turn_events` and assert one `search` event with query, results, and
     diagnostic attempts; assert `bubble`/`model`/`turn` events exist.
   - Add a `chat_turns` row + events, call the new debug handler GET as owner
     and assert event order/count; call as a different uid or with another
     thread's turn and assert 404/empty without cross-user leakage.
   - Call `POST /api/opencode/search` with a valid query and optional
     threadId/turnId; assert 200 `{ results, diagnostic }`, rate limit header
     path works via middleware (no test needed for auth beyond existing
     middleware tests), and invalid query returns 400.
4. **Cleanup**: after `rewind_to` and thread DELETE, assert no
   `chat_turn_events` rows remain for removed turns.

Run `bun test` -> all pass, including new tests.

## Done criteria

- [ ] `npm run typecheck` exits 0
- [ ] `bun test` exits 0; new tests cover search diagnostic kinds, bubble
      latency, event persistence, debug endpoint ownership, retry endpoint,
      and cleanup
- [ ] `npm run build` exits 0
- [ ] `chat_turn_events` table is created idempotently in `ensureAppSchema`
- [ ] Existing `webSearch()` callers still receive `WebSearchResult[]`
- [ ] `search_web` in `thread.ts` persists a `search` event with exact query,
      per-provider attempts, status/kind/errorCode/elapsedMs, and results
- [ ] Debug endpoint requires auth and returns 404 for another user's turn
- [ ] No out-of-scope files changed (`git status --short`)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `functions/api/schema.ts` cannot add new tables because local D1/sqlite test
  harnesses fail on `AUTOINCREMENT` or existing tables; report the exact D1
  error instead of rewriting the migration system.
- `streamModelReply()` parsing changes break any existing streaming test; do
  not alter the upstream event format to make timing easier.
- `runSearchContinuation` has been moved or renamed since commit 602f45d and
  the search call site does not match the excerpt.
- Search provider code is refactored beyond adding diagnostics and the
  existing fallback order/tests start failing.
- A step verification fails twice after a reasonable fix attempt.

## Maintenance notes

- Future debug features (Plan 018 Activity sheet, Plan 022 attachment notes)
  should use `recordTurnEvent` rather than adding ad-hoc tables. New event
  kinds only require TypeScript union updates and a UI renderer; no schema DDL.
- Per-turn event rows are retained with threads; if retention becomes a
  concern, add a cleanup job similar to `telemetry.ts`'s 30-day cleanup, but
  do not silently drop recent turn events.
- Search diagnostics store user query text and snippets under the authenticated
  user's turn; do not expose them through unauthenticated endpoints or log
  them to external telemetry services.
- When adding new providers to `webSearch.ts`, emit an attempt diagnostic with
  a stable provider name and classification so the debug UI stays useful.
