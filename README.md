# AI Chatbot Pro

A self-hosted chat app with optional OpenAI or Groq responses, saved conversations, JWT
accounts, file analysis, and web search.

The interface includes a responsive conversation sidebar, animated prompt suggestions,
light and dark appearance, and a compact composer for search, voice, emoji, and file tools.

## Requirements

- Node.js 22.13+ or 24+
- npm

## Local setup

```powershell
npm ci
Copy-Item .env.example .env
npm start
```

Open `http://localhost:3000`. To reload on file changes, run `npm run dev`.

Configure `.env` or your hosting provider:

| Variable          | Required   | Description                                                                              |
| ----------------- | ---------- | ---------------------------------------------------------------------------------------- |
| `JWT_SECRET`      | Production | Secret for signing account tokens. The app refuses to start in production without it.    |
| `AI_PROVIDER`     | No         | Select `openai` or `groq`; when omitted, a configured key is detected automatically.     |
| `OPENAI_API_KEY`  | No         | OpenAI API key.                                                                          |
| `GROQ_API_KEY`    | No         | Groq API key.                                                                            |
| `GROQ_MODEL`      | No         | Groq model ID; defaults to `openai/gpt-oss-20b`.                                         |
| `PORT`            | No         | HTTP port; defaults to `3000`. Render supplies this automatically.                       |
| `ALLOWED_ORIGINS` | No         | Comma-separated additional browser origins. Same-origin requests are allowed by default. |
| `DATA_DIR`        | No         | Persistent data directory; defaults to `data`.                                           |

Never commit `.env` or production credentials. `.env.example` contains placeholders only.

## Storage

The app uses SQLite when `better-sqlite3` is available and otherwise falls back to JSON
storage. Set `DATA_DIR` to a persistent directory in production. JSON and SQLite files
should not be stored on an ephemeral deployment filesystem.

## Deploy to Render

The included `render.yaml` is a Render Blueprint for a Node web service. In the Render
dashboard, create a Blueprint from this repository and review the service before creating
it. The Blueprint:

- installs locked dependencies with `npm ci`
- starts the app with `npm start`
- checks `/api/health`
- generates `JWT_SECRET`
- mounts a 1 GB persistent disk at `/var/data`

The persistent disk requires a paid Render web service. Keep `DATA_DIR=/var/data`; do not
set `PORT` manually. After the service is created, add `GROQ_API_KEY` or `OPENAI_API_KEY`
in Render if you want provider-backed answers. Without an AI key, the app uses its
fallback response behavior.

## Docker

```powershell
docker build -t ai-chatbot .
docker run --rm -p 3000:3000 `
  -e NODE_ENV=production `
  -e JWT_SECRET=replace-with-a-long-random-secret `
  -e DATA_DIR=/var/data `
  -v "${PWD}/data:/var/data" `
  ai-chatbot
```

The Docker build excludes local environment files. Provide production secrets through
your container platform rather than baking them into the image.

## API and tests

- `GET /api/health` — health check
- `POST /api/auth/register` and `POST /api/auth/login` — account registration and login
- `POST /api/chat` — send a chat message
- WebSocket on `/` — chat response events

Run checks locally:

```powershell
npm test -- --runInBand
npm run lint
npm audit
```

GitHub Actions runs lint and tests on Node.js 22 and 24.
