# Plan 018: Chat Activity sheet — replayable turn timeline, search diagnostics & retry UI

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report - do not improvise. When done, update the status row for this plan in
> `plans/README.md` unless a reviewer dispatched you and maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat 9d782d7..HEAD -- services/chatApi.ts services/chatStream.ts app/components/ChatScreen.tsx app/components/quick/ChatReplyCard.tsx app/components/chat/TurnActivitySheet.tsx services/turnDebug.ts app/components/chat/turnActivityModel.ts`
> If any in-scope file changed since this commit, compare the "Current state"
> excerpts against the live code before proceeding; on a mismatch, treat it as
> a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW-MED
- **Depends on**: Plan 017 (`017-turn-debug-search-diagnostics.md`) merged first
- **Category**: observability / UX
- **Planned at**: commit `9d782d7`, 2026-12-17

## Why this matters

Plan 017 records turn events and adds `GET /api/chat/threads/[id]/debug` plus
`POST /api/opencode/search`. None of that is visible to the user yet. When a
search returns empty, a tool fails, or a reply feels slow, there is still no
way on mobile or desktop to see what actually happened or to retry the search
without retyping the query.

This plan adds a mobile-first **Activity** sheet for each turn: a readable
replay timeline (model/tool/search/bubble timings), a search diagnostics panel
with per-provider attempts and a Retry button, and a copyable JSON dump. It
does not add new backend routes beyond what Plan 017 defines.

## Current state

Relevant files:

- `services/chatApi.ts` - typed client wrappers around `authenticatedFetch`
  (`authed`). Existing exports end around `chatErrorCopy(code)`.
- `services/chatStream.ts` - `SendTurnInput.action` is `"draft" | "refine"`
  (unchanged here); NDJSON stream callbacks are unchanged.
- `app/components/ChatScreen.tsx` - ~3,600-line screen containing
  `AssistantBubbles` (starts near line 530), `MessageSurface` (line 221),
  `ChatReplyCard` usage near line 2945, failed-turn card near line 2875, and
  the lightbox overlay near line 3260. `UiTurn` is declared near line 34.
- `app/components/chat/TurnActivitySheet.tsx` - does not exist yet.
- Plan 017 API shapes (treat as the contract):

```ts
// GET /api/chat/threads/:id/debug?turnId=...
{
  turnId: string;
  status: string;
  createdAt: string;
  events: Array<{
    id: number;
    kind: "search" | "model" | "tool" | "bubble" | "attachment" | "status" | "error" | "turn";
    payload: Record<string, any>;
    createdAt: string;
  }>;
}

// POST /api/opencode/search
// Request: { query: string; threadId?: string; turnId?: string }
// Response:
{
  results: Array<{ title: string; url: string; snippet: string }>;
  diagnostic: {
    query: string;
    startedAt: string;
    elapsedMs: number;
    results: number;
    providerUsed: string | null;
    empty: boolean;
    timedOut: boolean;
    blocked: boolean;
    attempts: Array<{
      provider: string;
      kind: "ok" | "empty" | "blocked" | "timeout" | "http_error" | "network_error" | "parse_error" | "skipped";
      ok: boolean;
      status: number | null;
      errorCode: string | null;
      elapsedMs: number;
      resultCount: number;
      urlHost?: string;
    }>;
  };
}
```

Event payloads written by Plan 017:

- `turn`: `{ status: "complete", assistantTextLength, cardKind }`
- `error`: `{ code, message, timedOut }`
- `search`: `{ source: "chat" | "retry", query, results: [...], diagnostic }`
- `model`: `{ phase, model, effort, latencyMs, firstTextMs, toolCalls, ok?, error? }`
- `tool`: `{ tool, ...short args }`
- `bubble`: `{ index, firstTextMs }`
- `attachment`: `{ ... }` (reserved; Plan 021 may add to it)

Repo UI conventions to preserve:

- Palette: page `#F5EFE6`, surface `#FDFAF5`, ink `#1A1208`, accent
  `#A8401C` / orange `#C8522A`, border `rgba(26,18,8,0.09)` / `#E8E0D4`.
- Fonts: `'DM Sans', sans-serif` for UI, `'JetBrains Mono', monospace` for
  small numeric pills.
- Touch targets >= 44x44px; `minHeight: 44` on buttons; focus-visible ring via
  Tailwind classes where possible; motion respects `useReducedMotion`.
- No new dependencies. Lucide icons already available (`lucide-react`).
- Existing bottom-sheet/lightbox overlays use `motion/react`
  `AnimatePresence`; keyboard handlers are registered in `useEffect`.

## Commands you will need

| Purpose   | Command             | Expected on success   |
|-----------|---------------------|-----------------------|
| Typecheck | `npm run typecheck` | exit 0, no errors     |
| Tests     | `bun test`          | all tests pass        |
| Build     | `npm run build`     | exit 0, `dist/` built |

## Suggested executor toolkit

- No special skill required. Read `services/chatApi.ts`,
  `services/chatStream.ts`, the `AssistantBubbles` / failed-turn render blocks
  in `app/components/ChatScreen.tsx`, and `plans/017-turn-debug-search-diagnostics.md`
  before editing.

## Scope

**In scope** (only these files should be modified/created):

- `services/chatApi.ts`
- `services/turnDebug.ts` (new; pure types/formatters, client-safe)
- `app/components/chat/turnActivityModel.ts` (new; pure replay/timeline helpers)
- `app/components/chat/TurnActivitySheet.tsx` (new)
- `app/components/ChatScreen.tsx`
- `functions/lib/turnDebugClient.test.ts` (new; tests pure client helpers)

**Out of scope** (do NOT touch):

- Any backend file from Plan 017 (`functions/api/chat/threads/[id]/debug.ts`,
  `functions/api/opencode/search.ts`, `functions/lib/turnDebug.ts`). Treat
  those as already implemented contract.
- `services/chatStream.ts` - no new stream events are needed.
- `app/components/quick/ChatReplyCard.tsx` - the Activity button lives on the
  turn, not inside the card.
- Search provider logic in `functions/lib/webSearch.ts`.

## Git workflow

- Branch: `advisor/018-chat-activity-replay-ui` (or the operator's current
  branch if instructed to stay on it).
- Commit message style matches recent history, e.g.
  `Add per-turn Activity sheet with search retry and replay`.

## Steps

### Step 1: Add typed client API helpers

In `services/chatApi.ts`, add exported types and functions near the bottom
(after `chatErrorCopy`). Use the existing `authed()` helper so Firebase auth
and `X-Client-Timezone` behave exactly like other chat calls.

```ts
export interface SearchAttemptDiagnosticWire {
  provider: string;
  kind: string;
  ok: boolean;
  status: number | null;
  errorCode: string | null;
  elapsedMs: number;
  resultCount: number;
  urlHost?: string;
}

export interface SearchDiagnosticWire {
  query: string;
  startedAt: string;
  elapsedMs: number;
  results: number;
  providerUsed: string | null;
  empty: boolean;
  timedOut: boolean;
  blocked: boolean;
  attempts: SearchAttemptDiagnosticWire[];
}

export interface WebSearchResultWire {
  title: string;
  url: string;
  snippet: string;
}

export type TurnDebugEventKindWire =
  | "search" | "model" | "tool" | "bubble" | "attachment" | "status" | "error" | "turn";

export interface TurnDebugEventWire {
  id: number;
  kind: TurnDebugEventKindWire;
  payload: Record<string, any>;
  createdAt: string;
}

export interface TurnDebugWire {
  turnId: string;
  status: string;
  createdAt: string;
  events: TurnDebugEventWire[];
}

export async function getTurnDebug(threadId: string, turnId: string): Promise<TurnDebugWire> {
  const res = await authed(`/api/chat/threads/${encodeURIComponent(threadId)}/debug?turnId=${encodeURIComponent(turnId)}`);
  if (res.status === 401) throw new Error("unauthorized");
  if (res.status === 404) throw new Error("not_found");
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

export async function retrySearch(input: { query: string; threadId?: string; turnId?: string }): Promise<{ results: WebSearchResultWire[]; diagnostic: SearchDiagnosticWire }> {
  const res = await authed(`/api/opencode/search`, { method: "POST", body: JSON.stringify(input) });
  if (res.status === 401) throw new Error("unauthorized");
  if (res.status === 429) throw new Error("allowance");
  if (res.status === 400) throw new Error("invalid_input");
  if (!res.ok) throw new Error("search_failed");
  return res.json();
}
```

Also add `getThreadMedia` in Plan 021; do not add it here.

**Verify**: `npm run typecheck` -> exit 0.

### Step 2: Create pure client helpers

Create `services/turnDebug.ts` (re-export wire types from `./chatApi` if
convenient) and `app/components/chat/turnActivityModel.ts`.

`services/turnDebug.ts` exports:

```ts
export function formatMs(ms: unknown): string;             // 842 -> "842 ms", 1840 -> "1.8 s", null/NaN -> "—"
export function formatAttemptKind(kind: string): string;    // "blocked" -> "Blocked", "http_error" -> "HTTP error"
export function formatProviderName(provider: string): string;
// "duckduckgo_html" -> "DuckDuckGo HTML", "jina_duckduckgo_lite" -> "Jina · DuckDuckGo Lite", etc.
export function summarizeSearchDiagnostic(d: SearchDiagnosticWire): string;
// e.g. "Found 5 results via DuckDuckGo HTML in 812 ms"
//      "No results · 2 blocked, 1 timeout · 4.2 s"
//      "No results yet"
export function compareSearchEvents(events: SearchDiagnosticWire[]): string; // optional short delta summary
```

`app/components/chat/turnActivityModel.ts` exports:

```ts
export interface TimelineRow {
  eventId: number;
  kind: string;
  label: string;        // "Search: top floor boss carti", "Model · chat (muse-ember-1.1 minimal)", "Tool · think_deeper", "Bubble 1 first text", "Turn complete", "Error: timeout"
  detail: string;       // compact secondary text (latency, tool names, error message, etc.)
  relativeMs: number;   // computed against the earliest timestamp (turn.createdAt if earlier, else first event)
  timestamp: string;
}

export function buildTimelineRows(events: TurnDebugEventWire[], turnCreatedAt: string): TimelineRow[];
export function buildReplayFrames(events: TurnDebugEventWire[], turnCreatedAt: string): TimelineRow[];
// Returns timeline rows sorted by event id/time. Replay is a UI mode over this
// static list; no timing logic in the pure helper beyond relative offsets.
export function extractSearchPanels(events: TurnDebugEventWire[]): Array<{
  eventId: number;
  source: string;                 // "chat" | "retry" | "unknown"
  query: string;
  results: WebSearchResultWire[];
  diagnostic: SearchDiagnosticWire | null;
  createdAt: string;
}>;
export function bubbleMetrics(events: TurnDebugEventWire[]): Array<{ index: number; firstTextMs: number }>;
export function turnErrorFromEvents(events: TurnDebugEventWire[]): { code: string; message: string; timedOut?: boolean } | null;
```

Requirements:

- All helpers tolerate malformed/missing payload fields and never throw.
- `relativeMs` is clamped to `>= 0`; timestamps parsed with `Date.parse`,
  invalid dates become `0`.
- For `kind: "search"`, read `payload.query`, `payload.results`,
  `payload.diagnostic` defensively; if `diagnostic` is missing (e.g. older
  event), still produce a panel with `diagnostic: null` and the results list.
- `buildTimelineRows` should include every event kind; combine duplicate
  model phases naturally (one row per event) but keep deterministic order:
  `turn.createdAt` baseline, then events ascending by `id`. If events have no
  `createdAt`, use their order.
- Labels should be short enough to scan on a 360px-wide phone (<= ~70 chars);
  details carry the rest.
- Sort `bubbleMetrics` by `index` ascending.

**Verify**: `npm run typecheck` -> exit 0.

### Step 3: Build `TurnActivitySheet`

Create `app/components/chat/TurnActivitySheet.tsx`. Props:

```ts
export interface TurnActivitySheetProps {
  threadId: string;
  turnId: string | null;        // null = closed
  onClose: () => void;
  reducedMotion?: boolean;
  onRetriedSearch?: () => void; // optional parent refresh hook
}
```

Behavior:

1. **Loading**: when `turnId` becomes non-null, reset local state and call
   `getTurnDebug(threadId, turnId)`; abort/ignore stale responses if closed or
   turn changes before resolution (`let cancelled = false` pattern). Show a
   calm skeleton/spinner with `role="status"` text "Loading activity…".
2. **Errors**: show copy "Couldn't load activity." with a Retry button (44px).
   `not_found` -> "No activity for this turn yet." (older turns created before
   Plan 017 will 404/empty; show this state gracefully, no scary error).
3. **Sheet layout** (mobile-first):
   - Backdrop `role="presentation"` fixed inset 0, `backgroundColor:
     "rgba(26,18,8,0.42)"`, click closes.
   - Panel anchored to bottom on mobile (`alignItems: "flex-end"`), centered
     card on desktop (`minWidth: 440`, `maxWidth: 620`); use existing
     `useIsDesktop` style breakpoint passed as prop or local
     `window.matchMedia("(min-width: 900px)")`? Reuse a simple media query hook
     locally. Panel `maxHeight: "86dvh"`, `overflow: "hidden"`, borderRadius
     20, backgroundColor `#FDFAF5`, display flex column.
   - Dialog semantics: `role="dialog" aria-modal="true"
     aria-labelledby="turn-activity-title"`, initial focus on the close button;
     Escape closes; Tab focus is trapped inside the panel (small keydown
     handler cycling focusable elements); restore previous focus on close;
     lock background scroll with `document.body.style.overflow = "hidden"`
     only while open and restore in cleanup.
   - Header: title "Activity", small status pill (Complete / Failed / Stopped /
     Drafting based on turn status from API + error events), close icon button
     `aria-label="Close activity"` 44x44.
   - Body scrollable (`overflowY: "auto"`, `WebkitOverflowScrolling: "touch"`,
     padding 16 with `paddingBottom: "max(16px, env(safe-area-inset-bottom))"`).
4. **Sections** inside body (vertical stack; no nested cards-inside-cards):
   - **Summary row**: status, model used (from first model event with `phase:
     "chat"`; fall back to any model event), total turn duration (max
     `relativeMs` or `turn.elapsed`), and a "Copy JSON" text button that copies
     `JSON.stringify({ turn, events }, null, 2)` with clipboard fallback
     message "Couldn't copy" (reuse `haptics` pattern from ChatScreen).
   - **Search** (render only if `searchPanels.length > 0` or an error panel):
     For each search panel (latest source "chat" first or chronological? show
     chronological, newest retry highlighted with a small "Retry" pill):
     - Query line in monospace-ish/elevated pill with `data-testid` optional.
     - Summary from `summarizeSearchDiagnostic(diagnostic)`; if `diagnostic`
       exists render attempt rows: provider, kind label, HTTP status if
       non-null, resultCount, elapsedMs; blocked/timeout/http_error rows tinted
       with accent `#A8401C` (not color-only: also include the kind text and a
       warning icon `AlertTriangle` with `aria-hidden`).
     - Results list: up to all returned results (Plan 017 caps persisted
       results at 8); each item title (fontWeight 600), url as external `<a
       href={url} target="_blank" rel="noopener noreferrer">` truncated with
       `overflowWrap: "anywhere"`, snippet capped visually to 4 lines with
       `WebkitLineClamp` (no expand needed). If results empty, copy "No
       results returned for this query."
     - **Retry search**: text input prefilled with the panel query (editable),
       label "Search query"; button "Retry search" 44px height; while pending
       disable + label "Searching…". Validate trimmed query 1..400 chars; empty
       shows inline `role="alert"` "Enter a search query." On click call
       `retrySearch({ query, threadId, turnId })`. On success:
       - update local events by calling `getTurnDebug` again (Plan 017
         persists a `search` event with `source: "retry"` when threadId+turnId
         are provided); if refetch fails, synthesize a local event id
         `Date.now()` with the returned payload so the user still sees the
         retry result. Clear pending input? Keep query value.
       - call `onRetriedSearch?.()`.
       On error map: `allowance` -> "Search limit reached. Try again in a
       minute."; `invalid_input` -> "Enter a search query."; otherwise
       "Search retry failed. Check your connection and try again." Use
       `role="alert"` inline. Do not close the sheet.
     - If no search events exist, do not show this section.
   - **Timeline / Replay**:
     - Build rows via `buildTimelineRows`; show relative time (`+0.8s` or
       `+840 ms` for <1s) in a fixed-width left column and label/detail right.
       Tiny colored dot per kind (search accent orange, model ink, tool warm
       brown, bubble muted, error `#A8401C`, turn green `#58745A`).
     - Controls row: "Replay" toggle button; when active show Play/Pause,
       Step, Reset, speed 1x/2x/4x (or omit speed; simpler: Play toggles
       interval stepping through rows every 700ms respecting reduced-motion:
       when `reducedMotion`, Play immediately reveals all rows and button says
       "Show all"). Step reveals next row. While replaying, only rows up to
       cursor are visible; completed replay leaves all rows visible. Use
       `useEffect` cleanup to clear timers on unmount/close; do not use timers
       in render.
     - Show "Bubble timing" mini-list from `bubbleMetrics` if present: "Bubble
       1 · 1.2 s", etc., with a small horizontal bar width scaled to max
       `firstTextMs` (min-width 4px).
   - **Error** (if `turnErrorFromEvents`): inline alert panel with code, human
     message (use `failedCopyFor`-style mapping only for known codes; show
     payload message otherwise), and timedOut note if true. Copy should not
     expose stack traces.
   - **Empty state**: if events array empty, show "No activity recorded for
     this turn." plus status info.
5. **Styling/accessibility**: text 13–15px, line-height 1.45; buttons 44px hit
   area; focus-visible outlines (`focus-visible:outline focus-visible:outline-2
   focus-visible:outline-offset-2 focus-visible:outline-[#A8401C]`); labels
   associated with inputs via `<label htmlFor>`; `aria-live="polite"` status
   for retry result; pin/close icons have aria-labels; no layout shift on
   mobile keyboards (input font-size >= 16px to avoid iOS zoom).

**Verify**: `npm run typecheck` -> exit 0.

### Step 4: Wire Activity into `ChatScreen.tsx`

1. Import `TurnActivitySheet` and `Activity` (or `ListTree`/`History` icon)
   from `lucide-react` (whichever icon exists in installed lucide version;
   `Activity` is present). Add state:
   `const [activityTurnId, setActivityTurnId] = useState<string | null>(null);`
   Reset it on thread change navigation/logout alongside other reset state
   (near where `setLightbox(null)` is called).
2. Make Activity reachable from each saved turn (do not clutter the bubble):
   - In the assistant turn container (around line 2945 where `AssistantBubbles`
     / `ChatReplyCard` render), after the card/bubbles add a subtle meta row
     for saved complete turns (`t.id && t.status === "complete"`):
     a small text button "Activity" with `Activity size={12}` and minimum
     44px touch height (`padding: "8px 10px"`, transparent background, color
     `rgba(26,18,8,0.48)`, font 12px, `aria-label="View turn activity"`). Keep
     it left-aligned and low-contrast; do not show while `isThisTurnPending`.
   - In the failed-turn card actions row (around line 2882 next to Retry /
     Copy to composer), add a secondary button "Activity" when `t.id` exists
     (`height: 40`, border `1px solid #E8E0D4`, background `#fff`, text
     `#1A1208`, borderRadius 12, font 13px) calling
     `setActivityTurnId(t.id)`.
   - Do not show Activity for incognito turns (they are not persisted, and
     `t.id` is absent) or local optimistic turns without a server id.
3. Render the sheet once near the lightbox overlay at the bottom of
   `ChatScreen`:

```tsx
<TurnActivitySheet
  threadId={routeThreadId || ""}
  turnId={isIncognito ? null : activityTurnId}
  onClose={() => setActivityTurnId(null)}
  reducedMotion={prefersReducedMotion}
/>
```

Guard `routeThreadId` empty is fine (sheet only opens with turn id).
4. Confirm existing modal lightbox keydown handler (Escape/Arrow keys) does not
   fire while Activity sheet is open (its overlay is above; check Escape
   ordering so only one closes; if both listeners exist, have ChatScreen's
   lightbox handler early-return when `activityTurnId` is non-null, or close
   Activity handler calls `event.stopPropagation()`? Since both listeners are
   on `window`, use a check in the lightbox handler: `if (activityTurnId)
   return;` with dependency added).

**Verify**: `npm run typecheck` -> exit 0; `npm run build` -> exit 0.

### Step 5: Tests for pure helpers

Create `functions/lib/turnDebugClient.test.ts` (Bun test; importing client-safe
pure modules only — no DOM, no React):

```ts
import { expect, test } from "bun:test";
import { formatMs, summarizeSearchDiagnostic } from "../../services/turnDebug";
import { buildTimelineRows, extractSearchPanels, buildReplayFrames, bubbleMetrics, turnErrorFromEvents } from "../../app/components/chat/turnActivityModel";
```

Cover:

1. `formatMs`: 0 -> "0 ms", 999 -> "999 ms", 1800 -> "1.8 s", null/NaN ->
   "—".
2. `summarizeSearchDiagnostic`:
   - ok + providerUsed + results -> contains provider label and result count.
   - empty + blocked/timeout attempts -> says no results and mentions
     blocked/timeout.
3. `extractSearchPanels`: events with a `search` event whose payload has
   malformed `results`/missing diagnostic do not throw and yield one panel
   with `diagnostic: null`.
4. `buildTimelineRows`/`buildReplayFrames`: input events out of order by
   timestamp but ordered by id produce rows sorted by id, labels match kinds,
   `relativeMs >= 0`; a search event label includes query; a model event with
   `phase: "search_answer"` includes model and effort.
5. `bubbleMetrics`: multiple bubble events return sorted index list and ignore
   malformed payloads.
6. `turnErrorFromEvents`: returns `{ code, message, timedOut }` for error event
   and `null` when absent.

Run `bun test` -> all pass.

## Test plan

- Unit tests per Step 5 cover all pure formatting/replay logic.
- Manual QA (run `npm run dev`, sign in, open a regular chat thread):
  1. Send a message that triggers `search_web` (e.g. ask about a live topic)
     after Plan 017 is deployed; open Activity from the turn; verify search
     panel shows query, attempt rows, snippets/links and total time; verify
     links open in a new tab.
  2. Tap "Retry search", change the query, confirm new results append as a
     `retry` panel or update; confirm loading/error states with network
     offline (devtools) show friendly copy and do not crash.
  3. Open Activity for an older turn with no events; verify empty state.
  4. Trigger or inspect a failed turn (`aborted`/`timeout` in dev via going
     offline mid-stream); verify Activity button appears in failed card and
     error section shows code/message.
  5. Keyboard only: Tab through sheet, Escape closes only the sheet, focus
     returns to trigger button; VoiceOver/TalkBack labels read dialog title,
     buttons, and role=alert errors.
  6. Mobile width 360x740: sheet stays within viewport, scrolls internally,
     no horizontal overflow, touch targets >= 44px; desktop >= 900px centers
     sheet with max width.
  7. Redesign/regression check: chat bubbles, lightbox, quote/refine bars and
     send flow unchanged; no new console errors.

## Done criteria

- [ ] `npm run typecheck` exits 0
- [ ] `bun test` exits 0; new pure-helper tests pass
- [ ] `npm run build` exits 0
- [ ] Signed-in user can open Activity from a completed saved turn and from a
      failed-turn card; incognito/unsaved turns show no Activity button
- [ ] Search panel displays query, per-attempt diagnostics
      (provider/kind/status/elapsedMs/resultCount), persisted results with
      source links, and a working Retry button that calls
      `POST /api/opencode/search` with threadId+turnId and refreshes activity
- [ ] Timeline replays events with timestamps/relative offsets and shows
      per-bubble first-text timings; Copy JSON copies the debug payload
- [ ] Dialog is keyboard accessible (focus trap, Escape, restore focus),
      mobile-safe (scroll + safe-area padding), and respects reduced motion
- [ ] No out-of-scope files changed (`git status --short`)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Plan 017's endpoints/event payloads are not present or differ from the
  contract above; do not invent backend routes inside this UI plan.
- `ChatScreen.tsx` has been split/refactored such that the referenced blocks
  (`AssistantBubbles`, failed-turn card, lightbox) no longer exist near the
  excerpts; report the new structure.
- Adding the Activity sheet requires changing shared `AppContext`, routes, or
  adding a dependency; pause and report instead.
- The existing lightbox or bottom navigation focus management breaks when the
  sheet opens (focus trap conflict cannot be solved within `ChatScreen` +
  `TurnActivitySheet`).
- A step verification fails twice after a reasonable fix attempt.

## Maintenance notes

- New event kinds require updating `TurnDebugEventKindWire` in
  `services/chatApi.ts` and the label switch in `turnActivityModel.ts`; the
  sheet should degrade gracefully for unknown kinds (show kind name raw).
- `POST /api/opencode/search` is rate-limited by `isAiEndpoint` in
  `functions/api/_middleware.ts`; if retry limits feel tight, coordinate with
  backend rather than bypassing middleware.
- Do not put private search snippets into localStorage/analytics; activity is
  fetched on demand for the authenticated user only.
