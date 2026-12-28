# support-copilot: system architecture

This document describes the system well enough to analyse it, propose new subsystems or plan integrations without reading the code. It is a summary. The primary sources are `docs/decisions.md` (decisions `D-x`, which have the highest priority), `apps/call-journal/README.md`, `apps/uspacy-gateway/README.md` and `infra/n8n/README.md`. Where this document disagrees with the code, the code is right.

All example data in the project is made up (phones look like `380000000001`). The repository contains no real phone numbers, conversations, recordings, tokens or spreadsheet links, and must never contain any.

## 1. What it is and why

A one-person project: automation for a software support desk (the maintainer is also the support operator; the clients use accounting and reporting software). The system:

1. Receives every call from an IP telephony provider (UniTalk) and keeps its recording reference.
2. Transcribes the recording and passes the text to an LLM.
3. Builds a **ticket** (summary, status, type, products, company) from one or several calls of the same client.
4. Hands tickets to Google Sheets used for reporting, writes notes to CRM cards (Uspacy), counts working hours, watches itself and reports failures to Telegram.

Division of labour: **the LLM writes only what is visible in the conversation**. Phone, time, duration and operator are metadata, filled in by code.

Maturity: the first release (v1.0.0) runs on real calls and covers the maintainer's needs. There is deliberately no UI.

## 2. System context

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

External systems:

| System | Role | Who talks to it |
| --- | --- | --- |
| UniTalk | source of call events (`CALL_END`); recordings by link | sends a webhook to `call-journal`; the gateway downloads the recording |
| Uspacy | CRM (contacts, companies, leads, deals, notes, documents) and a transcription service (`ai-backend`) | only `uspacy-gateway` (D-48) |
| OpenAI | LLM for call analysis (D-16, D-51); the model comes from env, not from code | `call-journal` |
| Whisper (faster-whisper) | fallback transcription, off by default (D-12) | `call-journal` |
| Google Sheets | ticket log, a shared sheet, an hours sheet | n8n |
| Telegram | failure and state notifications | n8n |
| Cloudflare Tunnel | the only way in from outside; only `/webhook/*` is open | `cloudflared` |

## 3. Repository layout

A monorepo on npm workspaces (D-7, D-41):

| Path | What |
| --- | --- |
| `apps/call-journal` | NestJS: webhook, queue, LLM step, tickets, API for n8n |
| `apps/uspacy-gateway` | NestJS: the single Uspacy session, an HTTP gateway for all consumers (D-40, D-48) |
| `packages/uspacy-client` | Uspacy client: transport, tokens, endpoints; no official SDK exists (D-17); used only by the gateway |
| `infra/` | `docker-compose.yaml`, n8n workflows (`infra/n8n/workflows/*.json`), n8n sync scripts |
| `docs/` | architecture and decisions |

Stack: Node 22, NestJS 12 (ESM), Prisma 7 with `better-sqlite3` (SQLite), zod 4, vitest, oxlint, prettier, husky. Docker images are built from the working tree.

## 4. Components

### 4.1 `call-journal` (:3000)

Modules in `src/`: `webhook` (intake), `calls` (queue, conditional transitions), `processing` (worker, transcription, LLM, companies, prompt), `tickets` (candidates, dictionaries, `apply`, tickets API), `stats`, `events` (event log and queue state), `auth` (`ApiKeyGuard`), `health`, `backup`, `scripts` (operator CLI), `config` (env validation).

**Webhook intake** (`POST /webhook/unitalk/:token`): the token is at least 32 characters, a wrong one gives 404; `CHECK` gives 200; anything other than `CALL_END` gives 200 without a record. The handler validates the payload, normalises the phone to `380XXXXXXXXX`, converts the date from Kyiv time to UTC, writes to `calls` and answers in under a second. A duplicate is rejected by the unique index on `unitalk_call_id`. A call of an operator that is not in `OPERATOR_EXTENSIONS` is not stored.

**Queue and worker.** `@Interval(10 s)`, one call per tick. States:

```
pending → transcribing → transcribed → summarizing → done
                     ↘ skipped (short call, no content)   ↘ failed (3 attempts)
```

- Every transition is a conditional `updateMany` on the status and `processing_started_at` (an atomic claim, `count === 1`).
- A failure returns the call to the start of its step with a pause of `attempts × 5 min`; after 3 attempts it becomes `failed`; calls stuck for more than 10 minutes are returned and counted as an attempt.
- An unavailable provider (transcriber, LLM, gateway) means `postpone` for 1 minute without spending an attempt.
- The LLM step has priority over a new transcription, but never overtakes an earlier call from the same number (D-22).
- Calls shorter than `MIN_TRANSCRIBE_SEC` (3 s) are skipped (D-52).

**Transcription** goes through the `TranscriptionProvider` interface: `GatewayTranscriptionProvider` (the gateway's `POST /transcribe`), and when Uspacy is unavailable, the fallback `WhisperTranscriptionProvider`. The recording link is checked (only `https://api.unitalk.cloud`) before any call is made.

**LLM step** goes through the `LlmProvider` interface (D-51, the provider is replaceable). Input: the transcript, up to 5 candidate tickets for this phone (up to 14 days old, open ones first, with summaries of their latest calls), the product and type dictionaries, and the client's companies from the CRM. Output (structured JSON): `has_content`, `is_technical`, `call_summary`, `ticket_id` (a candidate or `null`), `ticket_summary` (the note, written as the history of the case, D-72), `ticket_status`, products, request type, `company_index`. The LLM decides "same ticket or a new one"; the code selects the candidates (D-20, D-60).

**Writing the result** (`finish`) is one transaction: the call result, `TicketsService.apply` (update or create the ticket, replace the product set, set `closedAt` for `DONE`) and `done`.

### 4.2 `uspacy-gateway` (:3001)

A thin layer over `uspacy-client`: **one Uspacy session for all consumers**, one key per consumer (`x-api-key`, `GATEWAY_KEYS=call-journal:…,n8n:…`). It is shared with future applications (D-40).

Routes (all behind a key except `GET /health`):

| Group | Routes |
| --- | --- |
| Transcription | `POST /transcribe` (by recording link, host on an allow-list, timeout over 12 minutes, no automatic retries) |
| Companies | `POST /companies-by-phone` (contact, then companies with a tax id, then company, then lead; the `source` field says which) |
| CRM records | `POST /entities/:kind`, `GET\|PATCH\|DELETE /entities/:kind/:id` (`companies`, `contacts`, `leads`, `deals`), `GET /entities/companies/:id/deals`, `GET /entities/contacts/:id/leads` |
| Search | `POST /search/companies` (tax id), `POST /search/contacts` (phone or email); data only in the body |
| Notes | `POST/GET/PATCH/DELETE /notes`, `POST /notes/by-requisites`, `POST /notes/sync` (create or edit a ticket's note in the cards, D-80) |
| Deals | `GET /deals/created-count?date=`, `GET\|POST /deals/:id/products`, `GET /products` |
| Documents | `GET /documents/templates`, `POST /documents`, `GET /documents/:id/files`, `DELETE /documents/:id` |
| Dictionaries | `GET /funnels/deals\|leads`, `GET /requisites`, `GET /users` |
| Health | `GET /health` (no key; Docker does not use it for its own health check, so a Uspacy outage does not make the gateway "unhealthy") |

Errors are always `{ error }`; secrets and recording links never appear in responses or logs.

### 4.3 n8n (:5678, `n8nio/n8n:3.6.8`)

Orchestration without code in the backend (D-1, D-34). Workflows live in git (`infra/n8n/workflows/`); credentials live only in n8n.

| Workflow | What it does |
| --- | --- |
| `journal-to-sheet` | tickets from the API become rows in the ticket log sheet and in the shared sheet (key, columns, statuses: D-67) |
| `daily-hours-report` | daily hours report: reads absence and completed services, `GET /api/stats/daily`, the gateway's `GET /deals/created-count`, then writes the day's row |
| `bind-edrpou` | for tickets without a tax id (EDRPOU) it takes the code from the CRM by phone and writes it with `PATCH /api/tickets/:id` (D-78) |
| `crm-notes` | closed tickets become a note in the CRM cards through `POST /notes/sync`; note ids go back through `PUT /api/tickets/:id/crm-notes` (D-80, D-82); writes nothing before a configured start date; about one record per second |
| `edit-ticket` | a form for manual ticket edits, calling `PATCH /api/tickets/:id` (D-69) |
| `monitor-health` | every 5 minutes checks `/health` of both services; Telegram message only when the state changes (D-85) |
| `monitor-queue` | every 10 minutes checks `GET /api/queue`; Telegram message about `failed` calls, stuck calls, and a queue that has stood still for over 30 minutes (D-86) |
| `ticket-context` | `GET /webhook/ticket-context?id=` (reachable from `127.0.0.1` only): the ticket text with its calls and transcripts, to paste into an AI chat (D-88) |
| `error-to-telegram` | error workflow: a failure of any workflow goes to Telegram (D-84) |
| office visit booking (`n8n-zapys.json`) | an n8n form for booking a visit time; the public address and token are substituted from a local file |

Keeping n8n in sync with git (D-87): `npm run n8n:export` (sanitises the workflows, replaces real values with `REPLACE_WITH_…` placeholders and stops on a leak), `npm run n8n:import`, and `npm run n8n:check` in CI. Real values live only in `infra/n8n/local.json`, which is not in git.

### 4.4 Other compose services

`cloudflared` (the tunnel; only `/webhook/*` is exposed) and `whisper` (fallback speech to text, not started by default). All ports are bound to `127.0.0.1`. Container logs use the json-file driver with rotation of 5 files of 10 MB.

## 5. Data (SQLite, Prisma, migrations only)

```mermaid
erDiagram
  calls ||--o| call_transcripts : has
  calls ||--o{ call_events : logs
  tickets ||--o{ calls : groups
  tickets ||--o{ ticket_products : has
  products ||--o{ ticket_products : in
  request_types ||--o{ tickets : types
  tickets ||--o{ ticket_crm_notes : synced
```

- **`calls`**: `unitalk_call_id` (unique), `raw_payload`, `direction`, `phone`, `operator`, `started_at`, `duration_sec`, queue state (`proc_status`, `attempts`, `error`, `processing_started_at`, `next_attempt_at`), LLM result (`has_content`, `is_technical`, `call_summary`), `ticket_id`.
- **`call_transcripts`**: the text, 1:1 with a call, `ON DELETE CASCADE`.
- **`tickets`**: `contact` (phone), `summary`, `status` (`in_progress`, `task_assigned`, `done`, `unprocessed`), `opened_at`, `last_call_at`, `closed_at`, `is_technical`, `request_type_id`, `edrpou`, `company_title`, `crm_synced_at`.
- **`ticket_products`, `products`, `request_types`**: dictionaries (D-27).
- **`ticket_crm_notes`**: ids of the ticket's notes in the CRM cards (D-77).
- **`call_events`**: a log of state transitions (from, to, attempt, a short reason) without phones or texts, written in the same transaction as the state change and kept for 90 days (D-86).

Backups (D-29): on shutdown, before a migration, before a reset, and daily at 03:30 (Kyiv time); rotated; stored on the same disk (there is no off-machine copy).

## 6. Flows

### 6.1 Call to ticket to sheet and CRM

```mermaid
sequenceDiagram
  participant UT as UniTalk
  participant CJ as call-journal
  participant GW as uspacy-gateway
  participant LLM as OpenAI
  participant N8N as n8n
  UT->>CJ: webhook CALL_END
  CJ->>CJ: validate, calls(pending)
  CJ->>GW: POST /transcribe (recording by link)
  GW-->>CJ: text
  CJ->>GW: POST /companies-by-phone
  CJ->>LLM: transcript + candidates + dictionaries + companies
  LLM-->>CJ: analysis JSON
  CJ->>CJ: transaction: call done + ticket created or updated
  N8N->>CJ: GET /api/tickets (by updatedAt, crmPending)
  N8N->>N8N: rows in Google Sheets
  N8N->>GW: POST /notes/sync (closed ticket)
  N8N->>CJ: PUT /api/tickets/:id/crm-notes
```

### 6.2 Failures and monitoring

`error-to-telegram` catches a workflow failure; `monitor-health` watches `/health`; `monitor-queue` watches the queue state; `GET /api/calls/:id/events` gives the history of one call for investigation.

## 7. `call-journal` API for n8n (key in `X-API-Key`)

| Route | Purpose |
| --- | --- |
| `GET /health` | `{status, db, whisper}`; no key |
| `GET /api/tickets` | tickets; filters `status`, `updatedSince`, `crmPending`, `withoutEdrpou`; no transcripts or recording links (transcripts only in `…/:id/context`) |
| `PATCH /api/tickets/:id` | manual edit (tax id, company title, summary, status, ...) |
| `PUT /api/tickets/:id/crm-notes` | store the ids of the notes in the CRM |
| `GET /api/tickets/:id/context` | a ticket with its calls, summaries and transcripts (for the operator and AI; the phone is masked, `?phone=full`, `?format=markdown`, D-88) |
| `GET /api/calls/:id/events` | a call's state and events |
| `GET /api/queue` | `counts`, `waiting`, `stale`, `failedLast24h`, `attention` |
| `GET /api/stats/daily?from&to` | counters per Kyiv day |
| `POST /webhook/unitalk/:token` | UniTalk intake (public, protected by the token) |

## 8. Invariants and security

1. Our own call that has a `call.id` always reaches the database, even with a broken payload (`failed`).
2. One `unitalk_call_id` is one row (a unique index, not a SELECT).
3. The webhook only validates and writes.
4. Only an atomic claim takes a call into work.
5. Only operators from `OPERATOR_EXTENSIONS` are processed.
6. A step's result and its status change happen in one transaction.
7. The transcript is always stored; the LLM step never overtakes an earlier call from the same number.
8. The schema changes only through migrations.
9. Only the gateway talks to Uspacy (D-48), through one session.
10. Phones, transcripts, recordings, recording links (the link itself is a secret) and tokens never reach logs, errors, tests, git or PRs.
11. `/api/*` requires a key (constant-time comparison); only the webhook, behind a token, is open to the outside; ports are bound to `127.0.0.1`.
12. Retries are safe because of idempotency, not because of the queue (D-35).

## 9. Development and operations

- CI (GitHub Actions): `n8n:check`, `lint`, `test`, `build`; locally also `test:e2e`. Tests use vitest; e2e tests run on a test SQLite database with fake gateway, Uspacy and OpenAI.
- Decisions are recorded in `docs/decisions.md`; a new entry goes into the same PR as the change.
- Start: `npm run compose -- up -d --build call-journal cloudflared uspacy-gateway`; the container applies migrations before it starts.

## 10. Known limitations and open questions

- **Manual edits are not protected** from automation: the next call of the same ticket overwrites summary, status, type and products. This needs a decision.
- **The database backup and the `n8n-data` volume** (credentials, encryption key) exist only on the same machine.
- **`transcribed` queue above `pending`:** after a long LLM outage the accumulated calls can delay new transcriptions.
- One SQLite database and one worker: horizontal scaling is not planned.
- `failed` calls are not retried automatically.
- Tickets live in `call-journal`; to serve other channels they would have to be moved out (D-43).
- There is no working-hours filter, and no UI, by design.

## 11. Possible directions and extension points

Ideas, not commitments:

1. **A Telegram bot for clients** backed by a knowledge base (instead of full RAG): an agent that advises clients from the knowledge base. It needs a set of 20 to 30 real questions with reference answers to check quality, and its own D-entry.
2. **Hints for the operator during a call** (needs a live audio stream; today only the post-call recording exists).
3. **A voice agent** that answers calls.
4. **Mail** (reply drafts, emails as part of tickets; Gmail API or mail through Uspacy).
5. **Documents and invoices:** acts issued around the accounting system are postponed (D-38); invoice tools are separate services without automation (D-39).
6. **More n8n monitoring and reporting.**

Ready-made extension points:

- **`uspacy-gateway`**, the shared gateway: a new consumer is a new key in `GATEWAY_KEYS`; new routes are thin wrappers over `uspacy-client`.
- **`LlmProvider`**, the replaceable LLM interface (D-51): another provider or model without changing domain code.
- **`TranscriptionProvider`**, a chain of providers with a fallback.
- **The `call-journal` API** for n8n: new fields or filters; every change of the public contract goes through a D-entry.
- **n8n:** new workflows as files in git through `n8n:export`.
