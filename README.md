# AI Chatbot

A self-hosted AI chat application built with Node.js, Express, and a responsive browser
interface. It supports optional OpenAI or Groq responses, private conversation sessions,
optional username/password accounts, file/text analysis, and DuckDuckGo instant-answer
search.

The interface is branded as **Luma** and includes a conversation sidebar, animated prompt
suggestions, light/dark themes, and a composer with search, voice input, emoji, and file
controls.

> **Learning and privacy note:** Conversation history is used as context for later
> responses and may be summarized. The application does not train or fine-tune an AI model
> from user conversations. When an AI provider is configured, prompts and relevant
> conversation context are sent to that provider.

## Contents

- [Requirements and local setup](#requirements-and-local-setup)
- [Configuration](#configuration)
- [How the application works](#how-the-application-works)
- [Features and current limitations](#features-and-current-limitations)
- [HTTP and WebSocket API](#http-and-websocket-api)
- [Data storage](#data-storage)
- [Project structure](#project-structure)
- [Tests and quality checks](#tests-and-quality-checks)
- [Deploy to Render](#deploy-to-render)
- [Run with Docker](#run-with-docker)
- [Security and operations](#security-and-operations)
- [Follow-up improvements](#follow-up-improvements)

## Requirements and local setup

- Node.js `>=22.13` (CI also tests Node.js 24)
- npm

From the project directory in PowerShell:

```powershell
npm ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Add an AI provider key to `.env` if you want provider-backed answers, then start the app:

```powershell
npm start
```

Open [http://localhost:3000](http://localhost:3000). For automatic restarts while editing:

```powershell
npm run dev
```

`npm start` runs `node server.js`. The server binds to `PORT`, or port `3000` when the
variable is not set.

## Configuration

Copy `.env.example` to `.env` for local development. The example file contains placeholders,
not working credentials.

| Variable          | Required   | Purpose                                                                                                                          |
| ----------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`      | Production | Secret used to sign account tokens. The server refuses to start in production without it.                                        |
| `AI_PROVIDER`     | No         | Select `openai` or `groq`. If unset or unavailable, the server selects a configured provider key, preferring OpenAI before Groq. |
| `OPENAI_API_KEY`  | No         | OpenAI API key. The current configured model is `gpt-3.5-turbo`.                                                                 |
| `GROQ_API_KEY`    | No         | Groq API key.                                                                                                                    |
| `GROQ_MODEL`      | No         | Groq model ID; defaults to `openai/gpt-oss-20b`.                                                                                 |
| `PORT`            | No         | HTTP/WebSocket port; defaults to `3000`. Hosting platforms such as Render set it.                                                |
| `ALLOWED_ORIGINS` | No         | Comma-separated list of additional allowed browser origins. Same-origin requests are allowed by default; `*` is rejected.        |
| `DATA_DIR`        | No         | Storage directory; defaults to `data` under the project directory. Use a persistent mounted directory in production.             |
| `NODE_ENV`        | No         | Set to `production` when deploying.                                                                                              |

Without a provider key, chat and analysis return an explicit configuration message rather
than contacting an AI service. Keep `.env`, provider keys, and production secrets out of Git.
The repository `.gitignore` excludes local environment files and data stores.

## How the application works

1. `public/index.html`, `public/styles.css`, and `public/chat.js` provide the single-page
   chat interface.
2. The browser keeps an anonymous client ID or account token and requests sessions and
   history from the Express API.
3. Chat messages are sent over a WebSocket connection. The server validates the message
   and session, builds context from recent saved messages, and calls the configured AI
   provider.
4. The response is sent back as WebSocket events and the user/assistant message pair is
   saved to the active session.
5. REST endpoints provide account, history, export, file analysis, search, and health-check
   operations.

### AI provider behavior

- `chatbot.js` selects OpenAI or Groq and makes provider requests on the server; provider
  keys are not embedded in frontend code.
- The Groq default model is `openai/gpt-oss-20b`; override it with `GROQ_MODEL`.
- The OpenAI model is currently set in code to `gpt-3.5-turbo`.
- Up to 15 recent saved conversation pairs are included as context for a response.
- The provider HTTP request returns a complete response. The app sends that response over
  the WebSocket using its `chunk` event, then sends a `done` event; this is not provider
  token-by-token streaming.
- If no provider is configured or a provider request fails, the user receives an
  explanatory response. Check server logs and provider account/model access for errors.

### Accounts and identity

- A visitor can use anonymous mode; the browser stores a generated ID in local storage to
  keep that browser's conversations associated across page reloads.
- Optional registration and sign-in use a normalized username and a password hash created
  with bcrypt. Successful authentication returns a JWT valid for 30 days.
- Authenticated API requests use `Authorization: Bearer <token>`. The browser also uses a
  client ID header for anonymous requests.
- A client-provided anonymous ID is for continuity, not proof of identity. Use an account
  for authenticated access.
- In development, when `JWT_SECRET` is omitted, a random secret is generated at process
  start; tokens from that process will not remain valid after restarting the server. Set a
  stable secret if you need local account sessions to survive restarts.

## Features and current limitations

### Included

- Responsive chat layout, mobile navigation, prompt suggestions, theme selection, and
  keyboard shortcuts.
- Create, list, activate, clear, and export conversation sessions.
- OpenAI/Groq-backed chat with prior-message context and user-visible provider errors.
- Optional account registration/login and anonymous browsing.
- Text and Markdown file analysis, plus image upload handling.
- DuckDuckGo Instant Answer API search.
- Browser speech recognition when the browser supports the Web Speech API.
- Emoji picker, copy response controls, and JSON conversation export.
- Basic request validation, per-IP API rate limiting, origin checks, security headers,
  upload size limits, and WebSocket payload limits.

### Limitations to know during review

- Image uploads are accepted, but no vision model is called: the analyzer receives an
  image filename placeholder. Image understanding is not implemented.
- File uploads are limited to one file and 10 MB. Text and Markdown are read as UTF-8;
  other file types are rejected.
- Analysis input is truncated to 3,000 characters before being sent to the AI provider.
- Web search uses the DuckDuckGo Instant Answer endpoint; it is not a general web crawler
  or full search-results integration.
- The content safety filter is a basic pattern check, not comprehensive moderation.
- There is no password recovery or password-reset flow.
- Data is stored locally by one application instance. Horizontal scaling across instances
  requires moving account/session data to a shared managed database.
- History is not paginated; very large conversations may become slow to load.

## HTTP and WebSocket API

All HTTP API routes are under `/api`. Requests are subject to the global API rate limit of
100 requests per 15 minutes per client IP. JSON request bodies are limited to 100 KB.

| Method and path                          | Purpose                                                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                        | Health check; returns `{ "status": "ok", "timestamp": ... }`.                                              |
| `GET /api/sessions`                      | List the caller's sessions and active session.                                                             |
| `POST /api/sessions/new`                 | Create and activate a session.                                                                             |
| `POST /api/sessions/:sessionId/activate` | Activate a session belonging to the caller.                                                                |
| `GET /api/chats?session=<id>`            | Get messages for a session and the caller's summary; session is optional.                                  |
| `POST /api/chats/clear?session=<id>`     | Clear the selected (or active) session's messages.                                                         |
| `GET /api/chats/export`                  | Export all of the caller's sessions as JSON.                                                               |
| `POST /api/chat`                         | Send `{ "msg": "...", "sessionId": "..." }` over REST; returns `{ "message": "...", "sessionId": "..." }`. |
| `POST /api/auth/register`                | Register with `{ "username": "...", "password": "..." }`.                                                  |
| `POST /api/auth/login`                   | Sign in with the same username/password fields.                                                            |
| `GET /api/me`                            | Return the caller's ID and active session.                                                                 |
| `POST /api/analyze`                      | Analyze a multipart `file` or a JSON `text` field.                                                         |
| `GET /api/search?q=<query>`              | Get an Instant Answer search result; query length is limited to 256 characters.                            |

The browser uses a WebSocket connection at `/`. Send a JSON message such as:

```json
{ "msg": "Hello", "sessionId": "your-session-id" }
```

The server replies with JSON events:

- `{ "type": "chunk", "content": "..." }` — response text (currently sent as a complete
  provider response).
- `{ "type": "done", "content": "..." }` — response completed.
- `{ "type": "error", "content": "..." }` — validation or processing error.

The WebSocket accepts the same account token or client ID identity as the HTTP API, checks
the request origin, and limits incoming payloads.

## Data storage

`dbClient.js` uses SQLite when the optional `better-sqlite3` package is available. The
database is stored as `app.db` in `DATA_DIR`. If the native SQLite driver cannot be loaded,
the app warns in the server log and uses `db.json` in that directory instead.

SQLite stores users, sessions, paired user/assistant messages, and conversation summaries.
The JSON fallback stores the corresponding information in a JSON document. Both options
are local-file storage; back up the mounted data directory and do not use ephemeral disk
for deployed data.

## Project structure

```text
.
├── server.js             Express app, HTTP API, WebSocket server, security middleware
├── chatbot.js            Provider selection, prompt/context building, response handling
├── dbClient.js           SQLite and JSON persistence
├── public/
│   ├── index.html        Chat interface markup
│   ├── styles.css        Responsive UI, themes, animations
│   ├── chat.js           Browser state, API/WebSocket client, chat controls
│   └── favicon.svg       Luma icon
├── tests/
│   ├── chatbot.test.js   Provider selection/errors and safety checks
│   └── server.test.js    API, auth, and session behavior
├── .github/workflows/    GitHub Actions CI
├── .env.example          Local configuration template (no credentials)
├── .dockerignore         Excludes local files and secrets from Docker builds
├── .gitignore            Excludes local dependencies, secrets, and data
├── .prettierrc           Prettier formatting rules
├── eslint.config.js      ESLint flat configuration
├── render.yaml           Render Blueprint
├── Dockerfile            Container build
├── start.sh              Shell entry point that prepares the data directory
├── package.json          Scripts and dependencies
└── package-lock.json     Locked npm dependency tree
```

## Tests and quality checks

Run the checks from the project root:

```powershell
npm test -- --runInBand
npm run lint
npm audit
```

Format project files with:

```powershell
npm run format
```

The test suite covers chatbot safety and provider errors, health and authentication
endpoints, session ownership and activation, malformed requests, and REST chat behavior.
GitHub Actions installs with `npm ci` and runs lint, audit, and tests for Node.js 22 and 24.
The workflow is currently configured to run on pushes and pull requests targeting `main`.
The dependency tree includes Multer 2, optional `better-sqlite3`, and locked `glob`/`qs`
overrides. ESLint uses its flat configuration; Prettier rules are in `.prettierrc`.

## Deploy to Render

`render.yaml` defines a Render Blueprint for a Node web service. In Render, create a
Blueprint from the repository and review the service settings before applying them. The
Blueprint configures:

- Node.js 22, `npm ci`, and `npm start`.
- `/api/health` as the health check.
- A generated `JWT_SECRET`.
- `DATA_DIR=/var/data` with a 1 GB persistent disk.

The configured Starter service and persistent disk require a paid Render plan. The disk
must remain mounted at `/var/data`; do not set `PORT` manually. After the service is
created, add `GROQ_API_KEY` or `OPENAI_API_KEY` in the Render dashboard to enable AI-backed
answers. Set `AI_PROVIDER` if you want to explicitly select a provider.

## Run with Docker

From PowerShell:

```powershell
docker build -t ai-chatbot .
docker run --rm -p 3000:3000 `
  -e NODE_ENV=production `
  -e JWT_SECRET=replace-with-a-long-random-secret `
  -e DATA_DIR=/var/data `
  -v "${PWD}/data:/var/data" `
  ai-chatbot
```

Add `GROQ_API_KEY` or `OPENAI_API_KEY` as an environment variable when starting the
container if provider-backed answers are required. The Docker image excludes local
environment files; never bake credentials into the image.

## Security and operations

- Do not commit `.env`, API keys, JWT secrets, or production data.
- Use HTTPS in production and set a stable, unpredictable `JWT_SECRET`.
- Configure explicit `ALLOWED_ORIGINS` only when cross-origin browser access is needed.
- The server uses Helmet security headers, a Content Security Policy, request validation,
  rate limits, file-size/type checks, and WebSocket origin/payload checks.
- API errors are logged server-side and return a generic message for unexpected server
  failures; provider errors return a more actionable explanation.
- Keep the data directory on a persistent volume and protect backups because it contains
  conversation history and account password hashes.
- SQLite is optional. If startup reports `better-sqlite3 not installed; fallback to JSON
DB`, the application continues with JSON persistence.

## Follow-up improvements

The following items are not currently implemented:

- Add account recovery and a secure password-reset workflow.
- Paginate conversation history for long-running sessions.
- Use provider-native token streaming rather than sending the completed answer through a
  WebSocket event.
- Add an image-understanding provider before advertising image analysis as a capability.
- Move account and conversation storage to a managed database before scaling horizontally.
