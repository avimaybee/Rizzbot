# Rizzbot

Rizzbot helps users read conversations, talk through relationship dynamics, and draft messages in their own voice.

## Application

- **Chat** provides a streaming conversation with Kai, screenshot context, reply decks, revisions, quoted replies, and saved threads. Reply options can generate while the conversation continues. A lone screenshot in a fresh chat starts drafting directly. Regular Chat can show three early replies from a parallel Ember high call while the full deck runs at max. Multiple screenshots without text get a single deeper read in regular Chat. [Mobile flow review](./MOBILE-REVIEW.md)
- **Quick** turns text or screenshots into reply options across up to five relevant tones.
- **My Voice** combines a style quiz, sample analysis, and optional passive learning from screenshots.
- **Memory** stores durable context across regular chats. Users can review, edit, and clear it in Settings.
- **Incognito** keeps its conversation in the current view. It can read existing account context, while saving its turns and memory updates is disabled.
- **History** contains saved Quick analyses and earlier session types. Older Practice and Therapist routes redirect to Chat.

## Stack

The frontend uses React 19, TypeScript, Vite, React Router, and Tailwind CSS. Cloudflare Pages Functions serve the API, D1 stores application data, and R2 stores screenshots. Firebase provides authentication.

AI calls go through OpenCode Go on the server using a hybrid stack: Muse Ember 1.1 drives regular Chat turn-1 (`minimal`), deeper emotional/screenshot reads (`medium`/`max`), adaptive reply sets and Quick Mode (`max`, with a DeepSeek high fallback), plus auto-titles, memory extraction, and voice learning (`minimal`). DeepSeek V4.1 Flash 1214 (`high`) handles surgical reply-line tweaks/revisions and all incognito (ZDR-only) traffic. Regular Chat also exposes a server-side `search_web` tool the model can use whenever it decides a live lookup helps. When search runs it uses Tavily when `TAVILY_API_KEY` is configured, otherwise Groq when configured, then the keyless Jina-backed DuckDuckGo provider when neither key is available, with Wikipedia as a bounded fallback only for encyclopedic queries; outcomes distinguish results, no matches, provider unavailable, and cancellation, and server-returned source links render as clickable links. Search is unavailable in incognito. Groq provides primary voice transcription.

## Local development

Use a current Node.js LTS release and npm. The test suite also requires Bun.

```powershell
npm install
Copy-Item .env.local.example .dev.vars
```

Fill in `OPENCODE_GO_API_KEY` in `.dev.vars`. Add `GROQ_API_KEY` for primary voice transcription. Wrangler reads this file for local backend secrets. Frontend Firebase configuration is in `services/firebaseService.ts`.

Build the frontend, then start the local Pages backend in one terminal.

```powershell
npm run build
npx wrangler pages dev dist --port 8788
```

Start the Vite frontend in another terminal.

```powershell
npm run dev
```

Open [localhost on port 3000](http://localhost:3000). Vite proxies `/api` requests to the Pages backend on port 8788. Running both processes enables authentication, AI requests, storage, and media through the normal app flow.

Regular Chat turns run through the durable `worker/` runner. Before deploying Pages changes that use it, deploy the worker and share one random `INTERNAL_JOB_TOKEN` with both the worker and the Pages project:

```powershell
npx wrangler deploy --config worker/wrangler.toml
npx wrangler secret put INTERNAL_JOB_TOKEN --config worker/wrangler.toml
npx wrangler pages secret put INTERNAL_JOB_TOKEN --project-name rizzbot
```

Wrangler uses the D1 and R2 bindings in `wrangler.toml`. Application tables are initialized and extended by `functions/api/schema.ts`. Local development uses local storage bindings by default. `--remote` commands explicitly access Cloudflare data.

## Verification

```powershell
npm run typecheck
npm test
npm run build
npx wrangler pages functions build functions --outdir .playwright-mcp/functions-build
```

The automated tests cover response normalization, stream framing, turn retries, context boundaries, memory conflicts, settings updates, session save deduplication, and storage failure handling. Local checks establish code behavior. A deployed smoke test verifies the production bindings and model service together.

## Code map

| Path | Responsibility |
| --- | --- |
| `app/routes.tsx` | Routes and authentication gates |
| `app/app-context.tsx` | Account, voice profile, settings, and wellbeing state |
| `app/components/ChatScreen.tsx` | Chat interactions and transcript state |
| `services/` | Authenticated API clients and browser persistence |
| `functions/api/opencode/` | Model requests, streaming, and reply generation |
| `worker/src/index.ts` | Durable Object runner (`ChatTurnRunner`) that executes regular Chat turns independently of the browser connection |
| `functions/api/opencode/turn.ts` | Reattaches a Chat screen to an in-flight durable turn stream |
| `functions/api/chat/` | Threads, settings, and memory |
| `functions/api/schema.ts` | D1 schema initialization and compatibility changes |
| `functions/lib/chatTiming.ts` | Model deadlines and stale-turn timing |
| `public/sw.js` | Production service worker and offline shell |
