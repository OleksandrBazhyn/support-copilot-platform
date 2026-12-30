# support-copilot

Automation for a software support desk. The system records phone calls from a telephony provider, transcribes them, uses an LLM to build support tickets from the conversations, writes notes into a CRM, and tells the maintainer when something breaks.

The codebase is a monorepo. Everything runs on one machine with Docker Compose; there is deliberately no UI.

## What it does

1. Receives a `CALL_END` webhook from the telephony provider (UniTalk) and stores the call.
2. Transcribes the recording through a gateway to the CRM's transcription service (Uspacy), with a local Whisper container as an optional fallback.
3. Sends the transcript, candidate open tickets for the same phone and the client's CRM companies to an LLM (OpenAI). The LLM decides whether the call belongs to an existing ticket or opens a new one, and writes the summary, status, request type and products.
4. Exposes tickets through an API key-protected REST API. n8n workflows read it to fill Google Sheets, write ticket notes into CRM cards, and compute a daily hours report.
5. Monitors itself: n8n workflows poll the health and queue endpoints and send Telegram messages on failures.

The LLM writes only what is visible in the conversation. Phone, time, duration and operator are metadata filled in by code.

## Architecture

```mermaid
flowchart LR
  UT[UniTalk: IP telephony] -->|"webhook CALL_END"| CF[cloudflared tunnel]
  CF -->|"/webhook/* only"| CJ[call-journal :3000]
  CJ -->|"/transcribe, /companies-by-phone"| GW[uspacy-gateway :3001]
  GW --> US[Uspacy: CRM + transcription]
  CJ -.->|"fallback"| WH[whisper]
  CJ --> OA[OpenAI]
  CJ --- DB[(SQLite)]
  N8N[n8n :5678] -->|"X-API-Key /api/*"| CJ
  N8N -->|"x-api-key"| GW
  N8N --> GS[Google Sheets]
  N8N --> TG[Telegram]
```

| Component | Role |
| --- | --- |
| `apps/call-journal` | NestJS app: webhook intake, processing queue and worker, LLM step, tickets, API for n8n |
| `apps/uspacy-gateway` | NestJS app: the single Uspacy session shared by all consumers, one API key per consumer |
| `packages/uspacy-client` | Uspacy client (transport, tokens, endpoints); used only by the gateway |
| n8n | Workflows for sheets, CRM notes, hours report and monitoring; stored in git under `infra/n8n/workflows/` |
| SQLite | The only database; the schema changes through Prisma migrations |
| Docker Compose | `call-journal`, `uspacy-gateway`, `n8n`, `cloudflared`, optional `whisper` |
| Cloudflare Tunnel | The only way in from the internet; only `/webhook/*` is forwarded |

Full description with data model, flows and invariants: [docs/architecture.md](docs/architecture.md). Decision log: [docs/decisions.md](docs/decisions.md).

## Tech stack

Node 22, TypeScript, NestJS 12, Prisma 7 with SQLite (`better-sqlite3`), zod 4, vitest, oxlint, prettier, husky, Docker Compose, n8n, GitHub Actions.

## Repository layout

```
apps/call-journal/       call journal service (NestJS, Prisma, SQLite)
apps/uspacy-gateway/     Uspacy gateway (NestJS)
packages/uspacy-client/  Uspacy HTTP client
infra/docker-compose.yaml
infra/n8n/               workflows (JSON), sync and leak-check scripts
docs/                    architecture and decisions
.github/workflows/       CI
```

## Running it

Requirements: Node 22, npm, Docker with the Compose plugin. All commands run from the repository root.

```bash
npm ci
cp apps/call-journal/.env.example apps/call-journal/.env
cp apps/uspacy-gateway/.env.example apps/uspacy-gateway/.env
```

Fill in both `.env` files; every variable is described in the matching `.env.example`. Both services refuse to start and name the missing variables. The `.env` files are not committed.

With Docker Compose (the daily setup):

```bash
npm run compose -- up -d --build call-journal cloudflared uspacy-gateway
curl http://127.0.0.1:3000/health
```

`cloudflared` needs `TUNNEL_TOKEN` in `apps/call-journal/.env`. n8n and the Whisper fallback are separate services and are not started by this command:

```bash
npm run compose -- up -d n8n          # UI on http://127.0.0.1:5678
npm run compose -- up -d --build whisper
```

Whisper is used only while Uspacy is unavailable, and only when `WHISPER_URL=http://whisper:8000` is set (see `apps/call-journal/README.md`).

Without Docker, in watch mode:

```bash
npm run start:dev           # call-journal
npm run start:dev:gateway   # uspacy-gateway
```

n8n workflows are exported and imported with `npm run n8n:export` and `npm run n8n:import`; see `infra/n8n/README.md`.

## Tests and checks

```bash
npm test             # unit tests (vitest)
npm run test:e2e     # e2e tests on a test SQLite database with fake gateway, Uspacy and OpenAI
npm run lint         # oxlint
npm run build
npm run n8n:check    # fails if a workflow file contains a real link, chat id, phone, email or token
```

CI runs `n8n:check`, `lint`, `test` and `build` on every push. The tests never reach the real Uspacy, OpenAI or Whisper, and use fake data such as `380000000001`.

## Design highlights

- **Idempotent processing queue.** Each call moves through `pending → transcribing → transcribed → summarizing → done` (or `skipped` / `failed`). Every transition is a conditional `updateMany` on the current status, so a worker can only claim a call once. Failures retry with a growing delay, three attempts at most. Calls stuck in a step are returned to the queue. An unavailable provider postpones the call without using an attempt. A call is never processed before an earlier call from the same number.
- **One Uspacy session in a gateway.** Only `uspacy-gateway` talks to the CRM. Consumers (`call-journal`, n8n, scripts) get their own keys and never see the CRM token.
- **n8n workflows in git, with a leak check.** `n8n:export` sanitises workflows (placeholders instead of sheet links, chat ids and credential ids) and refuses to write on a leak. `n8n:check` runs the same checks in CI. Real values stay in a git-ignored `infra/n8n/local.json`.
- **SQLite and migrations only.** One database file, schema changed only through migrations, backups on shutdown, before migrations and daily.
- **Reliability and safety.** The webhook only validates and stores, so a call is not lost when later steps fail. A step's result and its status change are written in one transaction. A state-transition log (`call_events`) makes every call traceable without storing phones or texts. The LLM provider and the transcription provider sit behind interfaces. Phones, transcripts and recording links are kept out of logs, errors, tests and git. Ports are bound to `127.0.0.1`, and only `/webhook/*` is exposed through the tunnel.

## Scope and language

- The system was built for a Ukrainian-speaking support service, so client-facing texts, LLM prompts, dictionaries and part of the test fixtures are in Ukrainian on purpose. Code, comments and documentation are in English.
- This repository contains version v1.0.0: the call journal, the Uspacy gateway and the n8n workflows.
- The client-facing Telegram bot is developed separately and is not included here.

## Status

v1.0.0: the first release, used on real calls. Known limitations are listed in section 10 of [docs/architecture.md](docs/architecture.md). The `LICENSE` file in the repository root contains the licence.
