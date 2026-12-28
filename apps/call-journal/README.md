# call-journal

A call journal for technical support. UniTalk sends a `CALL_END` webhook, the
application stores the call in SQLite, and a background worker transcribes the
recording: through the Uspacy gateway (`apps/uspacy-gateway`), or, when the
gateway is unavailable, through a fallback Whisper service (D-12).

- decisions: D-x ids refer to the decision log

All commands below are run **from the repository root**.

## Setup

```bash
cp apps/call-journal/.env.example apps/call-journal/.env
```

Fill in `.env`: every variable is described in comments in
[.env.example](.env.example). Call processing needs a gateway key
(`USPACY_GATEWAY_KEY`): the gateway itself is set up as described in
[../uspacy-gateway/README.md](../uspacy-gateway/README.md). Notes need
`OPENAI_API_KEY` and `OPENAI_MODEL`. n8n needs `N8N_API_KEY` (at least 32
characters, `openssl rand -hex 32`): n8n sends it in the `X-API-Key` header. The
`.env` file and the `data/` folder are not committed to git.

## Daily start (without Whisper)

```bash
npm run compose -- up -d --build call-journal cloudflared uspacy-gateway
```

Only these three services are started: `whisper` and `n8n` are not in the list,
so they do not start. Migrations are applied automatically when the container
starts; if there is anything to apply, a copy of the database is first made in
`backups/` next to it.

Check:

```bash
curl http://127.0.0.1:3000/health
# {"status":"ok","db":"up","whisper":"disabled"}
```

Log: `npm run compose -- logs -f call-journal`.

## With the fallback Whisper

Whisper transcribes **only** when the gateway or Uspacy is unavailable. A
rejected gateway key, a gateway login failure in Uspacy, or a broken response
format do not switch to it: the call waits.
That is why Whisper is disabled by default and the service is not started.

1. Set `WHISPER_URL=http://whisper:8000` in `.env`.
2. Start the service (the first start downloads the model, which takes a while):
   ```bash
   npm run compose -- up -d --build whisper
   ```
3. Recreate `call-journal` so that it reads the new variable:
   ```bash
   npm run compose -- up -d --force-recreate call-journal
   ```
4. `/health` must show `"whisper":"up"`.

To disable: remove `WHISPER_URL` from `.env`, recreate `call-journal` and stop
the service (`npm run compose -- stop whisper`). Whisper takes up to 3 GB of
memory and 2 cores (see `infra/docker-compose.yaml`).

## Model comparison

The script runs stored transcripts through several OpenAI models and prints the
answers to the terminal, so that a model can be chosen for D-16. It reads
`DB_PATH` and `OPENAI_API_KEY` from environment variables (inside the container
they are set by `.env`, so run it with the command below; `.env` is not loaded
on the host), and opens the database **read-only**: it cannot write to it. The
prompt and the request are the same as in the application (`llm.prompt.ts`,
`OpenAiLlmProvider`); the models are queried one after another.

```bash
npm run compose -- exec call-journal node dist/scripts/compare-models-cli.js --models model-a,model-b --limit 20
```

Options:

- `--models a,b` — model names separated by commas (required);
- `--limit N` — how many calls to take (default 20): the first `N` calls that
  have a transcript, in ascending `id` order;
- `--ids 5,9,12` — take exactly these calls instead of `--limit` (internal `id`
  values from the `calls` table); `--limit` is then ignored, and an `id` that is
  not in the database is silently skipped: you can see this from a smaller
  `calls: N` in the first line of the output.

How to choose a sample: `--limit 20` is usually enough, but the calls should
include short and meaningless ones (an answering machine, a hang-up at the
greeting). Find their `id` values (for example in `npm run studio -w
call-journal` on a copy of the database) and add them to `--ids`. A call with an
empty transcript is skipped by the script without a request (D-23), but it takes
a place in `--limit`, and `calls: N` in the first line of the output counts it:
for a sample of 15-20 calls, take `--limit` with some margin.

What exactly is compared. Status, type and products belong to the **whole
ticket** (the status of the last call, accumulated products), while the script
analyzes one transcript without candidates. So for a ticket with several calls
these three fields are not compared: the `stored:` line carries the mark `shared
ticket (N calls): status, type, products not compared`, `changed:` keeps only
`has_content`, and the summary has a line `not compared (shared ticket): N
calls`. The distribution of new statuses and types is kept for all calls with
content. If the new answer has no content (`has_content=false`), it shows
`status=none, type=none, products=[]`, only `has_content` is compared, and the
call does not enter the distributions. A stored `has_content = null` means "not
processed yet" (printed as `not processed`): such a difference is not counted as
a `has_content` change. A missing type in the type distribution is shown as
`(none)`.

For every call the script prints the `id` (and the ticket `id`, if there is
one):

```text
=== call 5 ticket 3 ===
```

then the transcript and, for each model, `has_content`, `is_technical`,
`call_summary` and the response time; an error of one model (for example HTTP
400 if it does not accept `reasoning.effort` or `verbosity`, D-53) does not stop
the rest. At the end there is a summary: successes, errors, average time. The
script does not count prices or tokens: prices are checked by hand on the
pricing page on the day of the choice.

**The output contains transcripts.** Read it only in your own terminal: do not
copy it into git, chats, issues or PRs, and do not redirect it to a file. The
maintainer evaluates the note, `is_technical` and `has_content`, adjusts the
prompt in `src/processing/llm.prompt.ts` and records the choice in D-16.

## Re-checking the analysis on stored calls

The script runs stored transcripts through the current prompt (`analyzeCall`) and
compares the result with the ticket stored for the call: `has_content`, status,
type and products (product order does not matter). The database is opened
**read-only**, tickets are neither changed nor deleted. `DB_PATH`,
`OPENAI_API_KEY` and the model (`--model` or `OPENAI_MODEL`) are taken from
environment variables; requests go one after another, and an error in one call
does not stop the rest.

```bash
npm run compose -- exec call-journal node dist/scripts/analyze-calls-cli.js --limit 20
```

Options:

- `--limit N` — how many calls to take (default 20): the first `N` in ascending
  `id` order; with `--ids` it is not validated and not taken into account;
- `--ids 5,9,12` — take exactly these calls instead of `--limit` (`id` values
  from the `calls` table); an `id` with no transcript, or an unknown one, is
  named by the script in a line `no transcript for ids: 9, 12`;
- `--model X` — a model instead of `OPENAI_MODEL`;
- `--runs N` — how many times to run each call (1-5, default 1). For `N > 1` the
  output of each call has a line `runs: N, stable` or `runs: N, differs: status,
  type` with a list of variants (`variants: status: DONE|IN_PROGRESS`);
  `has_content`, status, type, products and `is_technical` are compared. A
  verdict needs at least 2 successful runs: if not all succeeded, the line looks
  like `runs: 2 of 3 ok, stable`, and with 0 or 1 successful runs it is `runs: K
  of N ok, not enough to compare` (such a call is not counted in `unstable
  calls: K` in the summary). New values, histograms and `changed` come from the
  first successful run. Runs go one after another; a run error is printed as
  `run k/N error: …`, counted as an error and does not stop the rest; in the
  summary the counters are labelled `runs ok`, `errors`. **Cost: requests =
  calls x N.**
- `--text` — additionally print the transcript, `call_summary` and
  `ticket_summary` of the new result.

Limitations: there are no candidates (`candidates: []`), so the script **does not
check merging with existing tickets**; it passes neither open nor closed ones
(D-60); this is visible from the second line of the output. There are no
companies either (`companies: []`, the gateway is not called), so the script does
not check `company_index` (D-62). These are paid OpenAI requests: as many as
there are calls with a non-empty transcript (an empty one is skipped without a
request, D-23).

For every call the script prints the `id`, the stored and the new value of the
fields, the mark `changed: …` and the response time; at the end, the number of
successes, errors and skips, the distribution of new statuses and types, how many
changed per field, and the average time. Without `--text` the output is safe: it
contains only call `id` values and dictionary values, without conversations,
phones, links or the substance of tickets. **With `--text` the output contains
conversation texts**: read it only in the terminal, do not copy it into git,
chats, issues or PRs.

## Final run: reset tickets and recompute calls

After all PRs are merged, tickets are created anew from all calls using their
transcripts. The `reset-tickets-cli` script **changes the database**, so the
operator runs it personally. Without `--apply` it only prints counts and does not
change the database (opened read-only). The output has no texts, phones or
links: only numbers.

Procedure:

1. Stop the application (it processes the queue and would overwrite the result):
   `npm run compose -- stop call-journal`
2. Dry run: tickets (total and by status), `ticket_products` records, calls by
   `proc_status`, how many calls will be returned to `transcribed` and how many
   `done` ones are skipped (no transcription):
   `npm run compose -- run --rm call-journal node dist/scripts/reset-tickets-cli.js`
3. Apply:
   `npm run compose -- run --rm call-journal node dist/scripts/reset-tickets-cli.js --apply`

   For a single number only (12 digits; otherwise exit code 1 with no action
   taken) add `--phone`; without it **everything** is reset. This applies to both
   the dry run and `--apply`: only the tickets and calls of this number are
   counted and changed, the protection against `summarizing`/`transcribing` also
   looks only at its calls, and the number is not printed in the output (only
   `phone: filtered`):
   `npm run compose -- run --rm call-journal node dist/scripts/reset-tickets-cli.js --phone 380000000001 --apply`
4. Start the application: `npm run compose -- up -d call-journal`
5. Watch: `curl http://127.0.0.1:3000/health` and the log
   (`npm run compose -- logs -f call-journal`); tickets will appear as the queue
   processes the returned calls (first `transcribed`, D-22).

`run --rm` uses the same `DB_PATH` and database volume as the service, so it
changes the same database; migrations are not run (only the container's start
command does that).

What `--apply` does: first a copy of the database in `backups/` next to it
(`pre-reset-….sqlite`, the path is printed; if the copy fails, nothing is
changed, D-29), then in one transaction it deletes `ticket_products` and
`tickets`, clears `calls.ticket_id` and returns to `transcribed` all `done` calls
that have a transcript (including calls without content): it clears
`call_summary`, `is_technical`, `has_content`, `processed_at`, `error`,
`next_attempt_at`, `processing_started_at`, `attempts = 0`. It does not touch
`skipped`, `failed`, `pending`, `transcribed` or calls without a transcript. If
there are calls in `summarizing` or `transcribing`, `--apply` refuses (exit code
1) and changes nothing.

**Transcripts, dictionaries and copies are kept.** Rollback: stop the application
and replace the database file with a copy from `backups/`.

**Cost:** as many OpenAI requests as calls were returned (the dry run prints the
number); transcription is not repeated, so the Uspacy gateway gets no requests
for the transcription step. If after the merge the application calls Uspacy at
the LLM step (companies and EDRPOU codes, D-62), that is one request per returned
call.

## Logs and event journal (D-86)

The logs of each container are kept on disk (`json-file`) and rotated by Docker:
up to 5 files of 10 MB. To view: `npm run compose -- logs -f call-journal` (also
`uspacy-gateway`, `n8n`). The logs contain no phones and no conversation texts.

The path of each call (received -> transcribing -> … -> done, attempts, failure
reason) is written to the `call_events` table in the same transaction as the state
change; events older than `EVENTS_KEEP_DAYS` (90) are erased every night. They are
read through the API (below, `X-API-Key`).

### GET /api/tickets/:id/context

A ticket with all its calls, summaries and transcripts (D-88): to hand to an AI
when you do not know how to solve a task. The same `X-API-Key`.

- `GET /api/tickets/:id/context`: JSON `{ ticket, calls }`; `calls` in time order,
  earliest first. Each call has `summary`, `transcript`, `durationSec`,
  `direction`, `status`.
- The phone is masked (`…0001`), as are long numbers in summaries and
  transcripts. `?phone=full` returns it as is.
- `?format=markdown` gives one text for pasting into a chat (`Content-Type:
  text/markdown`).
- Never returned: the link to the recording, `raw_payload`, the operator's
  internal number. An unknown parameter: `400 { error: 'invalid query', fields
  }`; no such ticket: `404 { error: 'not found' }`.
- Example: `curl -s -H "X-API-Key: $N8N_API_KEY" "http://127.0.0.1:3000/api/tickets/12/context?format=markdown"`.

### GET /api/calls/:id/events, GET /api/queue

Execution (D-86), with the `X-API-Key` key, without phones, recording links or
conversation text.

- `GET /api/calls/:id/events` — `id` is the internal call `id` (the `calls` table;
  `attention` from `/api/queue` provides it). The response is `{ call, events }`:
  `call` — `id`, `unitalkCallId`, `status`, `attempts`, `startedAt`,
  `durationSec`, `nextAttemptAt`, `error`, `ticketId`; `events` — `at`, `from`
  (`null` for receipt), `to`, `attempt`, `detail`, in order. An invalid `id` gives
  400, an unknown one 404 `{ "error": "not found" }`.
- `GET /api/queue` — `counts` (all calls by state), `waiting` (`due`, `resting`,
  `oldestDueAt`), `stale` (over 10 minutes in `transcribing`/`summarizing`),
  `failedLast24h`, `attention` (up to 20 calls: `failed` within 24 hours and
  stuck ones; `id`, `status`, `since`, `detail`).

## `GET /health`

| Field     | Value                      | When                                              |
| --------- | -------------------------- | ------------------------------------------------- |
| `status`  | `ok` / `error`             | depends **only on the database**; `error` gives HTTP 503 |
| `db`      | `up` / `down`              | whether SQLite responds                           |
| `whisper` | `disabled` / `up` / `down` | `disabled` if `WHISPER_URL` is not set            |

The state of Whisper does not affect `status`: it is a fallback. Uspacy is not
part of this (D-26). The route is not exposed through the tunnel (only
`/webhook/*` goes outside) and is reachable only from this computer and from the
compose network.

## `GET /api/tickets`

For n8n (D-1): only with the header `X-API-Key: <N8N_API_KEY>`; without it, or
with a wrong key, the answer is 401 `{ "error": "unauthorized" }`. Not exposed
outside through the tunnel. Query filters:

- `status` — `IN_PROGRESS`, `TASK_ASSIGNED`, `DONE` or `UNPROCESSED`;
- `updatedSince` — ISO 8601 **with a time zone** (`2026-01-15T10:00:00Z`);
  returns tickets with `updatedAt >= updatedSince`;
- `crmPending=true` (any other value is 400) — closed tickets (`DONE`) whose CRM
  notes are not yet written or already stale: `crmSyncedAt` is empty or
  `updatedAt > crmSyncedAt` (D-60, D-77). The value is case-sensitive
  (`true`). It cannot be combined with `updatedSince` (400): the cursor would
  hide a ticket whose write failed once; poll without it;
- `withoutEdrpou=true` (any other value is 400) — tickets without an EDRPOU code,
  of any status: for the handler that binds the code (D-77).

Filters can be combined. The response also contains `crmNotes` — the ticket's
notes in the CRM, one per card: `[{ "entity": "contacts", "entityId": 5,
"noteId": 90 }]` (`entity`: `companies`, `contacts` or `leads`), and
`crmSyncedAt` (ISO 8601, `null` until written).

### PUT /api/tickets/:id/crm-notes

For n8n after writing notes to the CRM, with the `X-API-Key` key. Body: `{
"notes": [{ "entity": "contacts", "entityId": 5, "noteId": 90 }], "syncedAt":
"2026-01-15T10:00:00Z" }`; `notes` — at least one. `notes` are stored per card
(the same card — `noteId` is updated; the same card twice in the body — 400).
`syncedAt` is **the `updatedAt` of the ticket that n8n read**, not the time of the
write: if the ticket was changed while n8n was writing, it stays newer and again
lands in `crmPending`. Without `syncedAt` the notes are stored and the ticket
stays pending (some card still has no note). The route does not change
`updatedAt`. The response is the ticket, as in the list; an invalid body or id is
400 (also when `syncedAt` is later than `updatedAt`), no such ticket is 404, a
`syncedAt` older than the stored one is 409 `stale syncedAt` (an identical repeat
is 200). Everything runs in one transaction: on error nothing is stored.

### GET /api/stats/daily

Counters per calendar day (Kyiv time) for the hours table, with the `X-API-Key`
key. The parameters are required: `from`, `to` — dates `YYYY-MM-DD` (both
inclusive, up to 62 days). The response is an array with one item per date of the
range, also for days without events: `{ "date": "2026-01-15", "calls": 12,
"technicalTickets": 3 }`.

- `calls` — all calls in the database, in any direction and status (including
  missed, short and failed ones); the day is taken from `startedAt`, or from
  `receivedAt` if there is none. There are no other operators' calls in the
  database;
- `technicalTickets` — tickets with `isTechnical`, **created** on this day
  (`openedAt`), not closed on it.

An error is 400 `{ "error": "invalid query: <fields>" }` (a date with a time, a
non-existent day, `from` after `to`, longer than 62 days, an extra parameter).

### PATCH /api/tickets/:id

Manual correction of a ticket, with the same `X-API-Key`. The body is JSON with
at least one of the fields: `edrpou` (8, 10 or 12 digits; `null` clears),
`companyTitle` (text up to 300 characters; `null` clears), `summary` (non-empty
text up to 2000), `status` (`IN_PROGRESS`, `TASK_ASSIGNED`, `DONE`,
`UNPROCESSED`), `isTechnical` (`true`/`false`). Other fields (phone, dates, calls)
cannot be changed. The response is the ticket in the same form as in the list.
`updatedAt` is updated, so the journal and the shared table pick up the
correction on the next run. `DONE` sets `closedAt` = `lastCallAt`, any other
status clears `closedAt`.

Query `?ifNoEdrpou=true` (D-78): the correction is made only if the ticket has no
`edrpou` yet, otherwise 409 `{ "error": "edrpou already set" }` and nothing
changes; this way the binding handler does not overwrite a code that was set in
the meantime. Any other value is 400.

Errors: 400 `{ "error": "invalid id" }` or `{ "error": "invalid body: <fields>"
}`, 404 `{ "error": "ticket not found" }`. Manual fields are not protected from
automation (D-69): a new call on this ticket can overwrite `summary`, `status`,
`isTechnical`; `edrpou` is kept until the model chooses a different company.

## Development

```bash
npm run start:dev          # the application with restart on change
npm test                   # unit tests of all workspaces
npm run test:e2e
npm run lint
npm run build
```

`start:dev` **does not apply migrations**. For a local database:

```bash
npm run migrate:deploy -w call-journal
```

Do not run `migrate:dev` on real data: it may offer to reset the database. Tests
run on temporary databases and never touch a real one.

## Data and security

- real phones, transcripts, recordings and recording links (the link itself is a
  secret) do not go into code, tests, documents, logs or git; tests use only
  made-up fixtures such as `380000000001`;
- database backups live in `backups/` next to the database file (the same disk);
- the webhook is accepted at `/webhook/unitalk/<WEBHOOK_TOKEN>`.
