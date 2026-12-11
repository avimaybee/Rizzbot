# Rizzbot

Rizzbot helps users read conversations, talk through relationship dynamics, and draft messages in their own voice.

## Application

- **Chat** provides a streaming conversation with Kai, screenshot context, reply decks, revisions, quoted replies, and saved threads. Reply options can generate while the conversation continues.
- **Quick** turns text or screenshots into reply options across five tones.
- **My Voice** combines a style quiz, sample analysis, and optional passive learning from screenshots.
- **Memory** stores durable context across regular chats. Users can review, edit, and clear it in Settings.
- **Incognito** keeps its conversation in the current view. It can read existing account context, while saving its turns and memory updates is disabled.
- **History** contains saved Quick analyses and earlier session types. Older Practice and Therapist routes redirect to Chat.

## Stack

The frontend uses React 19, TypeScript, Vite, React Router, and Tailwind CSS. Cloudflare Pages Functions serve the API, D1 stores application data, and R2 stores screenshots. Firebase provides authentication.

AI calls go through OpenCode Go on the server. Regular Chat and Quick prefer Muse Spark 1.3, with DeepSeek and Hy4 fallbacks. Full Muse reply decks use xhigh reasoning and can take around a minute. Groq provides primary voice transcription.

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
| `functions/api/chat/` | Threads, settings, and memory |
| `functions/api/schema.ts` | D1 schema initialization and compatibility changes |
| `functions/lib/chatTiming.ts` | Model deadlines and stale-turn timing |
| `public/sw.js` | Production service worker and offline shell |
