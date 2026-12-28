# Decision log

This file is the architecture decision log of the project. Each record states why a decision was made, what was decided and what it costs.

- Ids (`D-<n>`) are stable. Code comments, READMEs and tests cite them, so a record is never renumbered or deleted.
- A newer record may refine or supersede an older one. The **Status** line says so; when two records disagree, the one named in the status of the other wins.
- This is an excerpt: only decisions that the code or its documentation refers to (plus a few they depend on) are included, so numbering has gaps.
- "Maintainer" is the person who owns the project and its data and acts as the only support operator.
- Ticket statuses are `IN_PROGRESS`, `TASK_ASSIGNED`, `DONE`. Call statuses are `pending`, `transcribing`, `transcribed`, `summarizing`, `done`, `skipped`, `failed` (D-19).

---

### D-1. n8n for automations
- **Status:** accepted
- **Context:** Several systems have to be connected (CRM, spreadsheets, notifications). n8n is a good tool for gluing them and the project wanted to learn it.
- **Decision:**
  - n8n runs next to the application in docker compose.
  - It never touches the database directly; it uses the applications' HTTP APIs with a key in a header (`X-API-Key`), not through the public tunnel.
  - Which work belongs to n8n and which to NestJS (the LLM step in particular) was left open here and closed by D-8 and D-15.
- **Consequences:** Every contract n8n relies on must be an explicit API with a stable shape (see D-69, D-70, D-88).

### D-3. New call status `transcribed`
- **Status:** accepted; refined by D-19
- **Context:** A failure in the LLM step must not repeat the transcription.
- **Decision:** Queue order is `pending -> processing -> transcribed -> done`; the LLM step takes `transcribed`. D-19 split `processing` into `transcribing` and `summarizing`.
- **Consequences:** The transcript is stored as soon as it exists, so an LLM failure never costs a second transcription.

### D-4. Prisma and SQLite instead of TypeORM
- **Status:** accepted; refined by D-28
- **Context:** Prisma was chosen as the ORM; there was no data yet, so a schema rewrite broke nothing.
- **Decision:** Schema in `schema.prisma`, Prisma migrations. Queue claim is atomic: `updateMany({ where: { id, procStatus: 'pending', operator: { in } } })` followed by a `count === 1` check.
- **Consequences:** One SQLite file per application (D-41); queue invariants are kept as before.

### D-5. Transcription through Uspacy, Whisper as a later fallback
- **Status:** accepted; Whisper part partly replaced by D-12
- **Context:** The CRM already has a transcription service, verified with a Postman collection.
- **Decision:**
  - `TranscriptionProvider.transcribe(recordingUrl: string)` takes a URL instead of a `Buffer`. The `https://api.unitalk.cloud` host check stays in `call-journal` before any provider call.
  - Whisper is a second provider in a fallback chain (D-12). The earlier requirement "audio never leaves the PC" is dropped.
  - Measured on 17-18.12.2026: a ~1 min call transcribes in 2.2 s, a 33 min call in 1 min 44 s. The `fetch` in Node 22 gives up at 300.8 s before response headers (`HeadersTimeoutError`).
  - A ~2 h call is ~30 MB and extrapolates to ~6.3 min (an estimate, not a measurement), so `uspacy-client` uses `node:http`/`node:https` and the `transcribe` timeout is **12 minutes**. A response after 330 s was verified to arrive.
- **Consequences:** Transcription is included in the CRM subscription, so there is no per-call cost. Speed is assumed linear in duration; a real long call should be measured. Uspacy limits are not known.

### D-6. Shared CRM client `packages/uspacy-client`
- **Status:** accepted
- **Context:** The CRM endpoints used are internal and may change; they must be fixed in one place.
- **Decision:**
  - An endpoint is declared as method, path, zod schemas for body and response; called as `uspacy.call(endpoint, body)`.
  - The client holds a live token: login, refresh 60 s early, re-login if refresh fails, one refresh for all parallel requests, one retry on `401`.
  - A response that does not match the schema throws `UspacyContractError` (endpoint and field names, no values); unreachable throws `UspacyUnavailableError`; rejected login throws `UspacyAuthError`.
  - Domain and credentials come through the constructor (no env reads); the token store is replaceable (memory by default). Tokens, the password and `audio_url` never appear in logs or errors.
- **Consequences:** An HTTP gateway over the same library was deferred (see D-15, D-40).

### D-8. The LLM step lives in `call-journal`
- **Status:** accepted; refined by D-21
- **Context:** The same queue, transactions, retries and tests are needed; n8n would have to rebuild them.
- **Decision:** One LLM call per call yields `call_summary`, `is_technical`, products and type (since D-21: products and type of the ticket). Statuses go `transcribed -> summarizing -> done` (D-19). n8n takes the ready data through the API and distributes it (spreadsheet, CRM).
- **Consequences:** Closes the open question of D-1.

### D-9. `call_summary` is a CRM-note-style summary
- **Status:** refined by D-45; length ("1-2 sentences") changed by D-72
- **Context:** Summaries are read by sales and support colleagues in a few seconds.
- **Decision:** Format follows the reference prompt; 1-2 sentences. Per D-45 the CRM note is the ticket note (one, when the ticket is closed), while `call_summary` stays the summary of a single call and an input for the ticket summary.
- **Consequences:** The actual length rule now lives in D-72.

### D-10. Categories: products (several) plus request type (one)
- **Status:** partly superseded by D-21; descriptions in D-27; one type renamed by D-57
- **Context:** For analytics, one dimension is one field with a closed list.
- **Decision:**
  - Products are a database dictionary, several per ticket (it was "per call" before D-21). Starting list: Reporting, VAT accounting, Integration, EDO (e-document exchange), IFRS, Excise, Payroll, KEP (electronic signature keys), Sota, Cashalot, PRRO. The list can change.
  - Request type is a dictionary, one per ticket or empty. Starting list: Error (later "Software error", D-57), Installation/setup, Consultation, KEP issue/renewal, License/payment, Organizational, Other. Empty means the LLM could not decide and a human should look.
  - Each product has a description that goes into the prompt (D-27). The LLM picks values only from the dictionaries, in the same call that writes the note.
  - Corrections are manual, in the web UI. No separate ML and no `category_note`.
- **Consequences:** Values outside the dictionaries are an error of the attempt (D-55).

### D-11. `UspacyAuthError` after re-login: the queue waits
- **Status:** accepted
- **Context:** A rejected login is a configuration problem, not a property of one call.
- **Decision:** `postpone` without spending an attempt, with a warning in the log.
- **Consequences:** The call is retried indefinitely (every minute); the cause is visible in logs. The same rule is used for LLM unavailability (D-53, D-54) and for gateway unavailability (D-62).

### D-12. Whisper is a working fallback, not started by default
- **Status:** accepted; partly supersedes D-5
- **Context:** Whisper is a spare in case Uspacy fails; the daily run does not need it.
- **Decision:**
  - The service stays in `infra/docker-compose.yaml`; the daily start lists services explicitly without `whisper`.
  - `WHISPER_URL` unset: fallback disabled. Set but not answering: the call is postponed and the system keeps working. State is shown in `GET /health` (`disabled`, `up`, `down`).
  - Switch to the fallback happens only on `UspacyUnavailableError`. `UspacyAuthError` makes the queue wait (D-11); `UspacyContractError` is an ordinary retry.
- **Consequences:** Two transcription paths exist, but only the Uspacy path is exercised daily.

### D-13. The transcript is stored and sent to the LLM as is
- **Status:** accepted
- **Context:** The transcription service returns HTML-flavoured text.
- **Decision:** `<b>` tags and similar markup are not cleaned.
- **Consequences:** A few extra tokens per call; no information is lost.

### D-14. n8n workflows live in git
- **Status:** refined by D-87
- **Context:** Reproducibility and review.
- **Decision:** `infra/n8n/workflows/*.json`, without credentials.
- **Consequences:** D-87 adds the export/import script, sanitising and checks.

### D-15. The CRM is fed by n8n through an HTTP gateway over `uspacy-client`
- **Status:** refined by D-36, D-40, D-45
- **Context:** There are many automations; one gateway beats one worker per automation, and n8n cannot import a TypeScript library.
- **Decision:** `apps/uspacy-gateway` is a thin NestJS app with one Uspacy session, a key in a header and an **explicit route per endpoint** (not a generic proxy). `call-journal` only exposes data through its API and stores whether a call is already in the CRM. `uspacy-client` stays the library for authentication and unofficial endpoints: browser DevTools, then Postman (empty variables), then a declaration with a zod schema.
- **Consequences:** Each new CRM operation is a deliberate gateway route and a client endpoint.

### D-16. LLM is OpenAI, the cheapest model that passes quality review
- **Status:** accepted
- **Context:** Cost matters, but a bad note or category is worse than the cost saved.
- **Decision:**
  - The model is chosen by comparison against manual evaluation and by checks on ticket merging, not in advance.
  - `LlmProvider` is an interface, so a provider change does not touch the rest of the code (D-51).
  - Measured on 17.12.2026 (note only): a ~1 min call used 786 input and 66 output tokens in 1.75 s; a 33 min call used 53,438 input and 95 output tokens in 3.14 s.
- **Consequences:** Transcripts leave the machine for the provider (requests use `store: false`, D-53).

### D-19. A status per queue step, no placeholders, minimal `Ticket`
- **Status:** accepted; refines D-3 and D-4
- **Context:** With one shared `processing` status for two steps, an LLM failure or `releaseStale` returned the call to `pending` and it was transcribed again.
- **Decision:**
  - `pending -> transcribing -> transcribed -> summarizing -> done`, plus `skipped` and `failed`. An error, `postpone` or `releaseStale` returns the call to the start of its own step (`transcribing -> pending`, `summarizing -> transcribed`). `attempts` is reset on entering `transcribed`.
  - Every transition is a conditional `updateMany` by `id`, expected status and the `processingStartedAt` of its own claim, with a `count === 1` check. A late result of a stalled attempt writes nothing.
  - `received_at` (not null) is a separate column and the queue sorts by it. `started_at`, `phone`, `duration_sec` are nullable: a broken payload gives `null`, not a placeholder.
  - A ticket is `Ticket` (table `tickets`) with `contact`, `summary`, `status`, `openedAt`, `closedAt`, `createdAt`, `updatedAt` (set manually). Relation 1:N: `calls.ticket_id` nullable, `ON DELETE SET NULL`.
  - There is no operators dictionary: `calls.operator` stays a plain string.
- **Consequences:** Binding logic is D-20; later columns arrive by migrations.

### D-20. Calls are merged into tickets: code picks candidates, the LLM decides
- **Status:** accepted; candidates refined by D-45, then changed by D-60
- **Context:** Three calls about one question should not be reported separately. A ticket can span days, and one client can have different questions on one day, so a time-only rule cannot tell them apart.
- **Decision:**
  - **Candidates** (code, before the LLM): tickets with the same `contact` (normalised phone) and `last_call_at` within `TICKET_CANDIDATE_DAYS` (default 14), at most 5, newest first. (The original rule about recently closed tickets was replaced by D-45, then D-60.)
  - **Decision** (LLM): receives the transcript and candidates (`id`, summary, status, products, type) and returns `ticket_id` (a candidate or `null`) plus `call_summary`, `ticket_summary`, `ticket_status`, `products[]`, `request_type`, `is_technical`. When in doubt it returns `null`: an extra row is visible and can be merged, a wrongly rewritten summary cannot.
  - A non-technical call also creates a ticket; `tickets.is_technical` is true if any of its calls is technical.
  - The Kyiv calendar day matters only for dates in sheets (`openedAt`, `closedAt`), not for deciding which ticket a call belongs to.
- **Consequences:** Risk: the LLM merges different questions or splits one. Mitigations: `ticket_id` only from the candidate list, `null` when in doubt, checks on real calls. The status rules in the original text were replaced by D-58, D-59, D-60.

### D-21. Categories belong to the ticket, not to the call
- **Status:** accepted; refined by D-23
- **Context:** Product and type describe the client's problem, which is one for all calls of a ticket; per-call categories would give one row with different values.
- **Decision:**
  - `ticket_products` (ticket to products, several) and `tickets.request_type_id` (one, `null` = undetermined) replace `call_products` and `calls.request_type_id`.
  - The same LLM call that rewrites the ticket summary (D-20) receives the current products and type and returns the full set.
  - A call keeps `call_summary` and `is_technical`.
  - A ticket is created for every call with content, technical or not; calls without content are covered by D-23.
- **Consequences:** Partly supersedes D-10 (dictionaries, descriptions and "values only from dictionaries" stay).

### D-22. The LLM step processes one client's calls in time order
- **Status:** accepted; refines D-19 and D-20
- **Context:** A later call that overtakes an earlier one (retry after an error, `postpone`) does not see the ticket the earlier call would have created: two tickets appear, or the earlier call later "closes" a ticket the later one reopened.
- **Decision:**
  - The claim `transcribed -> summarizing` skips a call if the same `phone` has an earlier call (by `started_at`, then smaller `id`) in `pending`, `transcribing`, `transcribed` or `summarizing` among operators from `OPERATOR_EXTENSIONS`. `done`, `skipped`, `failed` do not block. Transcription is not ordered.
  - Fallback if order is violated anyway: `last_call_at` is the later of the current value and the call time.
- **Consequences:** A call waits until the earlier call of the same client finishes or becomes `failed`. A resting call blocks later calls of the same number, but other numbers do not wait (D-55).

### D-23. A call without content is stored with its transcript but creates no ticket
- **Status:** accepted; partly refines D-21
- **Context:** Answering machines, silence, a hang-up at the greeting or a wrong number would clutter the tickets table.
- **Decision:**
  - The transcript is always stored, even empty; the call passes through `transcribed` as usual.
  - New field `calls.has_content` (`null` = not yet decided). If the transcript is empty after `trim`, `has_content = false` and the LLM is not called; otherwise the LLM returns it together with `call_summary` and `is_technical`.
  - "No content" means no question or business of the client is visible. A short call about a matter ("I will call back about an error in the tax invoice") has content.
  - `has_content = false` gives `done`, `is_technical = false`, `ticket_id = null`; no ticket is created or changed.
  - A separate field rather than "`done` + `ticket_id = null`", so such a call is distinguishable from a call that never received a ticket (D-24).
- **Consequences:** The LLM response schema enforces the invariants (D-53).

### D-24. Calls that became `done` before tickets existed are reprocessed
- **Status:** accepted
- **Context:** Between the summary step and ticket writing, calls reached `done` without a ticket and the LLM step would never take them again.
- **Decision:** A one-time SQL migration moves calls with `done`, `ticket_id IS NULL` and `has_content` not `false` back to `transcribed`, and sets `call_summary`, `is_technical`, `has_content`, `processed_at` to `null` and `attempts = 0`. It also clears `error`, `next_attempt_at`, `processing_started_at` (D-55). Before `migrate deploy` in production, copy the volume.
- **Consequences:** The migration runs once, so later `done` calls without a ticket (D-23) are not touched. Cost: repeated LLM calls on the accumulated backlog.

### D-25. "Task assigned" means the problem was handed to another executor
- **Status:** accepted; refined by D-72
- **Context:** The LLM proposes a ticket status (D-20), so it needs a definition.
- **Decision:** `TASK_ASSIGNED`: the conversation handed the problem to someone else (developer, vendor, manager, another department) or a task was created for it, and resolution waits for that executor rather than for the client or operator. It is an open status: the ticket stays a candidate (D-20) and the next call moves it to `IN_PROGRESS` or `DONE`. D-72 narrows "someone else" to our own side.
- **Consequences:** An "unprocessed" status is not used.

### D-26. Uspacy availability is checked by `uspacy-client`, not by `call-journal` `/health`
- **Status:** accepted; monitoring moved to D-46 and implemented by D-85
- **Context:** Uspacy availability matters to every automation that talks to the CRM, so the check belongs with the client; overall state is combined by n8n.
- **Decision:** `GET /health` in `call-journal` returns `{ status, db, whisper }` with no `uspacy` field. The gateway exposes the Uspacy check (D-49) and n8n polls the `/health` endpoints.
- **Consequences:** `call-journal` health says nothing about Uspacy.

### D-27. Working descriptions of the remaining products
- **Status:** accepted
- **Context:** Without descriptions the LLM distinguishes products worse. The boundaries need confirmation on real calls, so descriptions are working ones, changed with a migration `UPDATE` and no code change.
- **Decision:** Descriptions added to the dictionary of D-10 (domain: Ukrainian accounting and reporting software):
  - IFRS: IFRS financial reporting in M.E.Doc. Payroll: the M.E.Doc payroll module (HR records, salary calculation, payroll reports inside the module).
  - KEP: electronic signature keys (generation, issuing, renewal, carriers, cloud keys, signing and encryption errors in any program). Sota: the online reporting and document-exchange service (separate from M.E.Doc).
  - Cashalot: the Cashalot cash-register program (installation, receipts, shifts, Z-reports). PRRO: software cash registers in general, when the talk is not about Cashalot itself (registration with the tax authority, fiscal number, other programs).
  - Prompt rule: as many products as the conversation touches. A payroll report: forming it in the module is "Payroll"; filing, receipts and send errors are "Reporting"; both give both. Cashalot and its registration with the tax authority are "Cashalot" and "PRRO".
- **Consequences:** Closes the open item of D-10.

### D-28. Migrations are applied by the `call-journal` container before start
- **Status:** accepted; refines D-4
- **Context:** A migration cannot run at `build` time: the SQLite file lives in a volume mounted only at run time. A separate one-shot `migrate` compose service was tried and rejected as extra moving parts while the old container still runs during a schema change.
- **Decision:**
  - `CMD`: `prisma migrate deploy && exec node dist/main.js`. A failed migration stops startup, so the app never sees a half-migrated database.
  - `prisma` and `dotenv` are in `dependencies` (otherwise `npm prune --omit=dev` removes them); the final image contains `prisma/` and the Prisma config; `openssl` is required for engine selection.
  - Root `package.json` has `allowScripts` for `prisma` and `@prisma/engines` so engines download on `npm ci`, not at start.
- **Consequences:** The Prisma CLI is in the production image (about +65 MB); a failed migration causes a restart loop (`restart: unless-stopped`), the cause is in `docker logs`. Backups before migration are D-29.

### D-29. Database backups: on shutdown and before migration
- **Status:** accepted
- **Context:** The data once vanished by deleting a volume. Storage on disk (`DB_DIR`) protects against an accidental `down -v` but not against disk failure, a bad migration or a crash.
- **Decision:**
  - `BackupService` (`onApplicationShutdown`, after Prisma disconnects) and `backup-cli` (run in `CMD` before `prisma migrate deploy`) copy the file with `db.backup()` from `better-sqlite3`, not `cp`, so the copy is consistent even during writes.
  - Copies live in `backups/` next to the database file (`data/docker/backups/` in Docker): `shutdown-<UTC>.sqlite`, `pre-migrate-<UTC>.sqlite`, `daily-<UTC>.sqlite`. Each kind rotates separately and keeps `BACKUP_KEEP` (14) newest.
  - The pre-migration copy is made only when there are unapplied migrations (`_prisma_migrations` compared with `prisma/migrations`), so restarts do not push it out.
  - Shutdown and daily copies are made only in `NODE_ENV=production` (watch mode stops the app on every save). A failed shutdown or daily copy is only logged; a failed pre-migration copy stops startup. `stop_grace_period: 30s` in compose.
  - Daily snapshot: `BackupService.dailySnapshot()` with `@Cron('30 3 * * *')` (Europe/Kyiv, outside working hours) limits loss to a day when no shutdown copy happens (`kill -9`, OOM, power loss).
- **Consequences:** Copies sit on the same disk as the database and do not help against losing the disk. A copy outside the machine remains an open maintainer decision.

### D-30. `PROCESSING_ENABLED` switch: accept calls without processing
- **Status:** accepted
- **Context:** Calls should be recorded before processing is ready. The worker downloads the recording and spends an attempt on every error except Whisper unavailability; after three the call is `failed` and there is no reprocessing of `failed`.
- **Decision:** `PROCESSING_ENABLED` (default `true`). With `false` the webhook works as usual, the worker takes nothing, downloads nothing, transcribes nothing; calls stay `pending`; one warning at startup. Enabling is a variable change and a restart; the queue is processed oldest first by `receivedAt`.
- **Consequences:** The lifetime of a recording link at the telephony provider is unknown; if links expire, calls accumulated without processing cannot be transcribed.

### D-40. Service or module; `uspacy-gateway` is shared by all programs
- **Status:** accepted; refined by D-41, D-44, D-48
- **Context:** Several programs use Uspacy (this repository, Python scripts with their own client, search tools) and each keeps its own client and session. A separate service per support capability, on the other hand, is too much to maintain for one person.
- **Decision:**
  - The repository aims to automate the maintainer's work as widely as possible. **An application (`apps/*`) per separate domain task** with its own responsibility and lifecycle (`call-journal`; later, for example, a knowledge base or a voice agent). **An integration with an external system is a package (`packages/*`)** used by applications (`uspacy-client`; later e-document, mail and bank clients). A standalone integration service only when programs outside the repository use it or it must live elsewhere (like `whisper`).
  - **`uspacy-gateway` is a shared service** (refines D-15): n8n, this repository and Python scripts call it over HTTP with a key. One session and one token for all removes the session-limit risk.
  - **Composite operations in the gateway are allowed** when they are a sequence that Uspacy itself requires (for example a deal with products: deal, product list, products, `amount_total`; deal budget in hryvnias, prices in kopecks). Business rules (deal name, funnel, stage, module choice) stay in the consuming program.
  - **`call-journal` stays the calls application** and does not take other tasks. Mail, invoices, M.E.Doc are not `call-journal` modules.
  - **Queues:** a shared broker is possible, but queues are separate per task and each app keeps its data in its own database. No broker now: in `call-journal` the queue is the `calls` table and status changes in one transaction with the data (D-19, D-22). A broker is introduced when an event has several independent consumers.
  - **The API gateway as "front door"** is currently `cloudflared`; a separate one only when several services are exposed.
- **Consequences:** Sending mail through Uspacy was explored from browser traffic captures (a letter is created in a pending folder and sent asynchronously by the backend), but delivery status, idempotency and limits were not verified; it remains a proposal and is not implemented.

### D-41. Repository structure for one maintainer
- **Status:** accepted; refines D-40; the "applications use `uspacy-client` directly" point was superseded by D-48
- **Context:** More applications are coming. The main maintenance risk is not their number but copy-pasted boilerplate (env, key, `/health`, Prisma with migrations and backups, Dockerfile, logs without secrets).
- **Decision:**
  - `apps/*` applications, `packages/*` integrations (and a future shared `packages/platform` that appears with the second application, moving proven code from `call-journal` rather than being written ahead of time), `infra/` compose and n8n workflows.
  - Each application has its own SQLite file; no shared database; foreign data only through APIs.
  - **Dependencies go one way:** n8n to applications and gateway to packages to external systems. An application never calls n8n, the gateway never calls applications, so there are no cycles. Every step is asynchronous and safe to repeat (idempotency, markers, windows with margin), so a failure means "later", not loss or duplicates. Contracts that n8n depends on are explicit DTOs with zod on output, with workflows in git (D-14).
  - Applications do not call each other in chains; n8n stitches them. A direct HTTP dependency only when n8n is too slow.
  - One compose with profiles (daily set, `whisper` separately, experimental apps separately); third-party images are pinned.
  - Monitoring: n8n polls all `/health` endpoints and writes to Telegram, plus an external "dead man's switch", because n8n on the same PC cannot report that the PC is off.
  - **Not done:** a service per API, a shared queue without several consumers, Kubernetes, publishing npm packages.
- **Consequences:** Nothing here is needed before the second application. The external dead man's switch was not built (accepted risk).

### D-43. Tickets stay in `call-journal`, as a separate module
- **Status:** accepted
- **Context:** Calls are the only channel now, but a ticket does not belong to a channel: one problem can arrive by call, email or a voice agent. The boundary must exist now so tickets can be extracted later without a rewrite.
- **Decision:**
  - Tickets are a separate module `tickets/` in `call-journal`. The calls module works with it only through its service (`TicketsService`), never through its tables.
  - Extraction trigger: a second channel (mail or voice agent). Then tickets move to their own application with its own database and API, or to an external service.
- **Consequences:** Open: a client key for several channels. A ticket is bound to a phone (`contact`, D-20) and an email has none; a shared key is most likely a company or contact in the CRM. To be decided before the second channel.

### D-44. Where `uspacy-gateway` lives and how it is reached
- **Status:** accepted; refines D-36, D-41
- **Context:** Scripts run on a home PC, while some services may later be hosted on a VPS or Render. If the gateway lived on the home PC, always-on services would depend on the PC being up.
- **Decision:**
  - **Now:** everything is hosted at home on the same PC as `call-journal`. The gateway publishes its port only on `127.0.0.1` (like `call-journal`); scripts reach it locally to share one Uspacy session. A separate service elsewhere that has its own Uspacy module does not move to the gateway.
  - **Plan for when an always-on service outside the home appears:** gateway on a VPS reachable only through a private Tailscale network; services that cannot join it (for example Render) go behind a tunnel host protected by Cloudflare Access with a service token.
  - **Authentication:** a separate key per consumer (scripts, n8n, each new one): logs show who called and each key is revoked separately.
  - **Clients:** generated from the gateway's OpenAPI (Python for scripts, TypeScript if needed); consumers never see the Uspacy token.
  - `call-journal` stays on the home PC (webhooks through `cloudflared`, Whisper/Ollama on local hardware).
- **Consequences:** The VPS part is only a plan. The home-PC dependency is a known risk.

### D-45. One CRM note when the ticket is closed
- **Status:** changed by D-60 (a closed ticket is a candidate again; notes are updated, not written once)
- **Context:** `call-journal` must not write to the CRM; a manager needs a note about the outcome, not about every intermediate call.
- **Decision:**
  - The note on a contact and company in the CRM is written by **n8n through `uspacy-gateway`** (confirms D-15); `call-journal` only serves data and stores a "synced to CRM" marker on the ticket (formerly on the call).
  - The note was to be written once, when the ticket became `DONE`. Later, a closed ticket stopped being a candidate for new calls. Both were changed by D-60.
  - A thank-you call that does not concern any candidate has no content (D-23); a thank-you that confirms an open candidate's resolution is that ticket's call with status `DONE`.
  - No note is written to the telephony provider, only to the CRM.
- **Consequences:** See D-60, D-75, D-77, D-80 for what replaced the one-time note.

### D-47. The gateway also serves transcription
- **Status:** accepted; refines D-15, D-44; open points closed by D-49
- **Context:** Any link from a script or n8n should be transcribable without its own Uspacy session. The gateway needs protection anyway (key per consumer, D-44), so an extra route does not change its security model.
- **Decision:**
  - `uspacy-gateway` has `POST /transcribe` over `transcribeEndpoint` from `uspacy-client` (`{ audio_url }` to `{ transcript }`): an operation with an explicit route, not a generic proxy.
  - The route is not opened without a list of allowed hosts and a consumer key; otherwise Uspacy would download any link at the request of any key holder.
  - The 12 min timeout and the HTML transcript are unchanged (D-5, D-13).
- **Consequences:** Where the host list lives, route-level key permissions and rate limiting were left open; the host list and response shapes were settled in D-49.

### D-48. Only the gateway talks to Uspacy, `call-journal` included
- **Status:** accepted; replaces one point of D-41; refines D-40, D-44, D-47
- **Context:** One Uspacy portal serves all the maintainer's projects and one session is enough. Credentials in several services' `.env` mean several copies of a secret.
- **Decision:**
  - `call-journal` holds no Uspacy credentials and does not depend on `uspacy-client`: transcription is `POST /transcribe` of the gateway (D-47) with a consumer key. Its env has the gateway URL and key (renamed in D-49 to `USPACY_GATEWAY_URL`, `USPACY_GATEWAY_KEY`).
  - The gateway distinguishes for the consumer: consumer key rejected, Uspacy unavailable, Uspacy rejected the gateway's own login, broken contract. The Whisper fallback takes over only on unavailability (D-12).
  - A request from `call-journal` may last up to 12 min (D-5), so it uses `node:http` with a timeout above the gateway's own.
  - Dependency direction (D-41): an "application to gateway" edge is added; the gateway never calls applications, so there are no cycles.
  - The gateway runs at home in the same compose, port on `127.0.0.1`.
- **Consequences:** A minimal gateway had to be built before the rest of the CRM work (session, `POST /transcribe` with an allowed-host list, consumer key, `GET /health`).

### D-49. Minimal gateway: hosts, keys, response codes, `/health`
- **Status:** accepted; closes open points of D-47 and D-48
- **Context:** D-47 and D-48 left four questions open (where the host list lives, route-level key rights, rate limiting, response codes). Consumers need an unambiguous contract.
- **Decision:**
  - **Hosts:** `ALLOWED_AUDIO_HOSTS` in the gateway config, required, no default. Host names only, no scheme, port or path; compared with `URL.host`. A link with `user:pass@` is rejected. The check runs before any Uspacy call. `call-journal` keeps its own check (`recordingUrl`), so there are two places to edit if the recording host changes.
  - **Keys:** header `x-api-key`, variable `GATEWAY_KEYS=name:key,...`; a key is at least 32 characters (`A-Za-z0-9_-`) with at least 8 distinct; compared via sha256 and `timingSafeEqual`, only hashes in memory. The consumer name is logged, the key never. All routes are closed by default; only `@Public()` opens one. No per-route permission and no rate limit (deferred).
  - **Responses:** body is always just `{ error }`. `401 unauthorized`; `400 invalid_audio_url` (missing, foreign host, not `https`, credentials in link, no JSON body); `400 bad_request`; `404 not_found`; `413 payload_too_large`; `503 uspacy_unavailable`; `502 uspacy_auth` (Uspacy rejected the gateway's login); `502 uspacy_contract` (also a Uspacy 4xx for a "bad record": retry will not help); `500 internal_error`. Request body is limited to 8 KB and read before the key check.
  - **`GET /health` without a key:** `{ status }` with one word: `ok`, `unavailable`, `auth_failed`; 200 only for `ok`, else 503. It makes a real Uspacy request, so the result is cached for 10 s (60 s after `auth_failed`), parallel requests share one check, total limit 15 s; only state changes are logged. Docker does not react to this route (no healthcheck, no `service_healthy`): a Uspacy outage is no reason to restart the gateway mid-transcription.
  - **A custom controller, not `@nestjs/terminus`:** one check, a one-word answer and its own cache; Terminus's envelope would have to be cut and its 503 exception would be turned into 500 by the gateway's filter.
  - **Compose:** service `uspacy-gateway`, port `127.0.0.1:3001`, `mem_limit` 256 MB, `stop_grace_period` 13 min (transcription up to 12 min). The gateway `env_file` is `required: false`, otherwise a missing file breaks every project command.
- **Consequences:** The Uspacy request is not cancelled when the consumer disconnects, so a consumer that retries after its own timeout overlaps transcriptions; its timeout must exceed 12 min. A rejected login repeats on each call that needs a token (account lockout risk with a wrong password; the fix belongs to `uspacy-client`). No brute-force limit: the port is on `127.0.0.1` and the compose network, keys are 128-bit.

### D-51. The LLM sits behind an own interface; the provider is replaceable
- **Status:** accepted; refines D-8, D-16
- **Context:** OpenAI may be replaced by another provider; this must not affect the worker, the queue or business-logic tests.
- **Decision:**
  - `LlmProvider` speaks the domain language: transcript in, `{ has_content, call_summary, is_technical }` out (later extended). Types, errors and options of OpenAI do not leave the adapter.
  - OpenAI is one adapter wired through a DI token in the module; replacing it is a new class and one binding line. There is no `LLM_PROVIDER` variable until a second provider exists.
  - The adapter uses `fetch`, no SDK: no new dependency and there is one request. An SDK only with separate agreement.
  - Adapter errors map to domain errors (`ProcessingError`; "LLM unavailable" becomes `postpone`); zod validates the response independently of the provider.
  - Prompt text is separate from the adapter, so model comparison and a provider swap do not duplicate it. Adapter env names carry the provider prefix (`OPENAI_API_KEY`, `OPENAI_MODEL`).
- **Consequences:** Hand-written request code is small; revisit if the surface grows.

### D-52. Very short calls are not sent to transcription
- **Status:** accepted; refines D-23
- **Context:** Uspacy answers a 1 s recording with `500 {"error":"AI transcription failed"}` (checked manually 18.12.2026; 34 s and longer pass). The gateway maps it to `503 uspacy_unavailable`, `call-journal` postpones the call, and `postpone` does not increase `attempts`, so the call retries forever (a warning every ~30 s).
- **Decision:**
  - The worker skips a call shorter than a threshold: `skipped` with reason `no conversation`, the transcriber is not called. Previously only `durationSec === 0` was skipped; unknown duration (`null`) is not skipped.
  - The threshold is the `MIN_TRANSCRIBE_SEC` variable, default 3 s, range 0-60 (`0` skips only 0 s calls). The real boundary was not measured (known: 1 s fails, 34 s passes); 3 is an assumption.
  - Statuses and skip reasons are unchanged. Calls already stuck in `pending` fix themselves: `claimNext` takes them and `process()` skips them immediately.
- **Consequences:** Open: whether a stable Uspacy 500 needs a separate attempt limit. Noted but unresolved: once Uspacy returned `200` with `{"status":"Error","message":"Access denied"}` inside `transcript`, which the client schema would accept as a transcript.

### D-53. LLM errors are own classes; OpenAI request parameters
- **Status:** accepted; refines D-51
- **Context:** The choice of the unavailability error class was left to implementation, and the summary step depends on it.
- **Decision:**
  - `LlmUnavailableError` (network, timeout, 5xx, 429, also 408 and 409) is a class of its own, not shared with the transcriber: providers fail independently and `FallbackTranscriptionProvider` switches precisely on `TranscriberUnavailableError`. `LlmAuthError` (401/403) is its subclass: the queue waits without spending an attempt (D-11) and the log shows what to fix. Other 4xx is `ProcessingError` (ordinary retry).
  - A response that does not look like a note (not JSON, not per schema, `refusal`, `status` not `completed`) gets one retry, then `ProcessingError`. A cut-off answer (`status: incomplete` or `incomplete_details`) is not retried (the same request would be cut again) and gives `llm: answer cut off (<code>)`, the code only if it is a short `[a-z_]` string, never response text. `LlmAuthError` is logged at `error` level, other unavailability at `warn`.
  - D-23 invariants are enforced by the zod schema, not the prompt: `has_content = false` implies `is_technical = false` and an empty `call_summary`; `has_content = true` with an empty summary is an invalid response (retry).
  - Request `POST /v1/responses`: `store: false`, `text.format` = strict `json_schema`, `max_output_tokens = 500` (raised later, D-72), `reasoning.effort = none`, `text.verbosity = low`. Verified manually in Postman and with a script on fictional data: the API accepts a strict schema where `ticket_id` and `request_type` are `type: [<type>, 'null']` with an `enum` containing `null`, `enum: [null]` when there are no candidates or types, and `maxItems: 0` for an empty product dictionary.
  - `OPENAI_API_KEY` and `OPENAI_MODEL` are required while `PROCESSING_ENABLED=true`.
- **Consequences:** Not verified on other candidate models: a model that rejects a parameter gives HTTP 400 and calls go to `failed`. Empty input and `refusal` handling were not tested against the live API.

### D-54. The `summarizing` step: what is written without the LLM and how errors return the call
- **Status:** accepted; refines D-19, D-23
- **Context:** The summary-step task left these details to implementation.
- **Decision:**
  - A transcript empty after `trim`: the LLM is not called; `has_content = false`, `is_technical = false`, `call_summary = ''`, `done`.
  - `LlmUnavailableError` (and `LlmAuthError`) lead to `postpone`: the call returns to `transcribed` for 1 min without spending an attempt, so under long LLM unavailability it retries without limit (D-11). Other errors go to `retryLater`; after 3 attempts the call is `failed`, the transcript stays, and the transcriber is not called again.
  - A `transcribed` call with no transcript row (should not happen) is an attempt error (`transcript is missing`), not a no-content call.
  - A late result of a stalled attempt writes nothing (conditional transition); `finish` returns `false` and the log says "result is late, dropped".
  - One call per `tick`: first `transcribed`, then `pending`.
- **Consequences:** Ordering rules of D-22 are applied at claim time.

### D-55. Writing the result into a ticket: what `finish` does in edge cases
- **Status:** accepted; the "closed ticket is not updated" point was changed by D-60
- **Context:** These details were left to implementation of ticket writing.
- **Decision:**
  - A ticket chosen by the LLM is created anew if it no longer exists or its `contact` differs from the call's phone (a guard against changes between candidate selection and writing). A `DONE` ticket used to be included here; D-60 reverses that.
  - **A late result writes nothing, including the ticket.** The conditional transition in `finish` goes first; if it fails, nothing is created or updated.
  - A product or type name that is not in the dictionary is an attempt error: the transaction is rolled back and the call returns to `transcribed` (`retryLater`). The message does not contain the name, since it comes from the model.
  - A call with content but no `phone` or `started_at` is not processed: `ProcessingError` ("call has no phone or start time"), `retryLater`, `failed` after 3 attempts. Call time for `opened_at`, `last_call_at`, `closed_at` is `started_at` (no `received_at` fallback). An empty transcript for such a call passes as an ordinary no-content call (D-23).
  - A resting call (`postpone`, `retryLater`) stays `transcribed` and blocks later calls of the same number (cost of D-22); other numbers do not wait: the claim takes the oldest unblocked call.
  - `closed_at` is the call time if the status becomes `DONE`, else `null`; `updated_at` is the write time.
- **Consequences:** The D-24 migration also clears `error`, `next_attempt_at`, `processing_started_at`; back up the volume before `migrate deploy` in production.

### D-57. Ticket type "Error" renamed to "Software error"
- **Status:** accepted; refines D-10
- **Context:** "Error" was too vague in real data and the LLM sees only the type names.
- **Decision:** A migration with one `UPDATE "request_types"`; `id` and the relation `tickets.request_type_id` stay, so the schema does not change and the prompt needs no edit. The name is an example that can be changed by the same kind of `UPDATE` (like product descriptions, D-27).
- **Consequences:** Existing tickets reference the type by `id`, so their displayed name changes with the dictionary.

### D-58. "Done" means resolved during the call; type follows the main reason of the call
- **Status:** refined by D-59, then D-60
- **Context:** The first check on 19 real calls showed many tickets stuck at `IN_PROGRESS` although the maintainer had closed them: the rule required client confirmation. A consultation with a side matter in one call was typed by the side matter, while the main reason (consultation) should decide.
- **Decision:**
  - Status in `ANALYSIS_INSTRUCTIONS`: `DONE` when the question was resolved during the call and nothing is left to do; client confirmation in words is not required, but an unknown outcome (the client will go and check) is not `DONE`. `TASK_ASSIGNED` outranks `IN_PROGRESS` when someone else performs the action. A decision "not now" without an agreed next step is not an open action. `IN_PROGRESS` only when the conversation clearly left an unfinished action. `TASK_ASSIGNED` is unchanged (D-25).
  - Type follows the main reason for the call (what the client came with), not every operator action; side matters go to `products` and the ticket summary.
  - The earlier requirement "Done only when the client confirmed" no longer applies.
- **Consequences:** More closed tickets and wider fragmentation of related questions (D-45, later D-60); fewer `IN_PROGRESS`. Existing tickets keep old statuses unless reprocessed.

### D-59. "Done" when our side owes nothing; a visit booking does not determine the type
- **Status:** refines D-58, D-25; refined by D-60 (a promise of an invoice or letter is `DONE`; "Organizational")
- **Context:** The second check on real calls. The maintainer closes a ticket when our side owes the client nothing; waiting for a client action (payment, visit, call) does not keep it open. A visit booking was typed "Organizational" although the main matter was issuing a key.
- **Decision:**
  - `DONE`: our side owes nothing: the question is resolved or the client performs the next action (pay, visit, try, call back if needed). A client who will check on their own without our promise is `DONE`; a promise to check or notify is not. `IN_PROGRESS` only when we owe something; `TASK_ASSIGNED` takes priority when another person acts. `DONE` only when neither we nor another executor (developer, vendor, department) owe anything; handing the problem over is `TASK_ASSIGNED`.
  - Type: a visit booking, an invoice or a payment does not determine the type; the substance does. "License/payment" only when the substance is the license or its payment.
  - The `analyze-calls` script gets the ticket id per call line and `--runs N` (1-5) to check model stability (a verdict only with at least 2 successful runs; `is_technical` is compared too).
  - Rule "client acts, then we must do something, so `IN_PROGRESS`" was cancelled by D-60.
- **Consequences:** Even more "done"; a repeat call by the same client may create a new ticket under D-45 (changed by D-60). `--runs N` multiplies the number of paid requests by `N`.

### D-60. A closed ticket is a candidate again; tickets close by default
- **Status:** accepted; changes D-45, D-55; refines D-58, D-59
- **Context:** Maintainer decision: he takes every call, consults, and if he promised to send an invoice, the ticket is closed. A matter planned for later or additional questions is another ticket. When a client calls again, the maintainer decides whether it is the same question; if so, no new ticket is created. A run showed that pairs of calls about one question would split into two tickets (a closed ticket was not a candidate).
- **Decision:**
  - **Candidates** (`findCandidates`): the "not `DONE`" condition is removed; the rest as D-20 (same `contact`, `last_call_at` within `TICKET_CANDIDATE_DAYS`, up to 5, `last_call_at` desc, `id` desc). The LLM sees the status. Open tickets take priority within the five places (up to five open first, the rest closed), result ordered by `lastCallAt`.
  - **`apply`:** the chosen ticket is updated even when `DONE`. Status is the model's; `closed_at` is this call's time if `DONE`, else `null` (reopening resets it) and never moves backward; `last_call_at` is the later; `is_technical` is OR; the full product set is replaced; the summary comes from the model. The check `contact` = call phone stays.
  - **Prompt:** `ticket_id` is set if the client calls about the same question (closed ticket included); a new, different or deferred matter is `null`. `ticket_status` is `DONE` by default; `TASK_ASSIGNED` when a developer, vendor or other department must answer; `IN_PROGRESS` only when the conversation clearly left our own unfinished action on that question that is not an invoice or letter; a promise to send an invoice, letter or document is `DONE`; client actions do not hold a ticket and do not create a new one. A thank-you about an open candidate belongs to it; a thank-you about a closed ticket or with no candidate has no content. An offer of goods or services to us, spam, and campaigns have no content. "Organizational" means a question about booking, address, schedule or documents at our center.
  - `analyze-calls` does not supply candidates, so it does not check this.
  - A client sending documents or a screenshot after which we act is also `DONE` (D-59's rule is cancelled for it); the follow-up is a separate matter.
  - The CRM note is **updated, not duplicated** when a closed ticket changes (resolved as the "note update" question; mechanism in D-75, D-77, D-80).
- **Consequences:** Wrongly attaching a call is costlier: it rewrites the summary of a closed ticket and may reopen it. It is harder for the model to tell "same question" from new; to be checked on real calls.

### D-61. The gateway returns companies by phone
- **Status:** accepted; refines D-47, D-49; extended by D-65, D-83
- **Context:** `call-journal` must store the company's tax code (EDRPOU) in a ticket. Uspacy finds a contact by phone and returns related companies; choosing which one the call is about is the LLM's job (D-62), the gateway only fetches candidates. The maintainer allowed the new route (a contract change of D-47/D-49) and lead search.
- **Decision:**
  - `POST /companies-by-phone` under a consumer key. Body `{ phone }`: exactly 12 digits (`380...`), else `400 bad_request`. The phone is only in the body, not the URL, since URLs reach logs.
  - Response `{ companies: [{ title, edrpou: string | null }], source: "contact" | "company" | "lead" | "none" }`. No `id`, phone, email, `owner`, `contacts`. Order as in Uspacy (`updated_at desc`).
  - Sources by priority: (1) contacts from `GET /search/v1/search?q=`, then for each `GET /crm/v1/entities/contacts/{id}/related/companies/` (merged without duplicates by `id`); (2) if contacts give no companies, companies returned by the search itself (`edrpou: null` at this stage); (3) otherwise the first lead's `company_name` (`edrpou: null`); a lead without it gives `source: "none"`. A search company without a title is skipped.
  - EDRPOU comes from the custom field `uf_crm_1632905074` of the company. The raw value may be a string, number, array or object; cleaning is D-64.
  - Limits: 3 contacts, 1 lead, 20 companies per contact (`list=20`), first page only.
  - Errors as D-49 (`503 uspacy_unavailable`, `502 uspacy_auth`, `502 uspacy_contract`) with no Uspacy body; phones and company names stay out of logs.
  - `uspacy-client` endpoints `searchByPhoneEndpoint`, `contactCompaniesEndpoint`, `leadCompanyEndpoint` are functions that build the path with the query; the endpoint name is constant and free of data.
- **Consequences:** The field id is specific to this Uspacy portal. Several contacts per phone: only the first 3. An error in one contact fails the whole request (`Promise.all`), deliberately, so a company is never chosen from an incomplete list. Whether `list` above 20 or later pages work was not verified.

### D-62. Company and EDRPOU in a ticket
- **Status:** accepted; refines D-20, D-48, D-60, D-61
- **Context:** The maintainer wants the company's EDRPOU stored on the ticket. The gateway (D-61) returns companies by phone; a contact may have several, so the LLM picks the one the call is about.
- **Decision:**
  - Schema: `tickets.edrpou` and `tickets.company_title` (TEXT, null).
  - The `summarize` step for a call with a non-empty transcript calls `POST /companies-by-phone` before `analyzeCall`; the list (up to 20, `title`, `edrpou` or `null`) goes to the LLM with the transcript and candidates. An empty transcript (D-23) causes no gateway or LLM call.
  - The LLM returns `company_index`: a 1-based number from the list or `null` (strict schema: an integer from the list's numbers plus `null`; with no list only `null`). Rules: one company, take it unless the conversation is clearly about another; several, decide by name or code from the talk or context; unclear, `null` (a wrong company is worse than empty); with a candidate, the same company as the candidate's if it is in the list.
  - Writing (`TicketsService.apply`, same transaction): values are taken from our list by index, never from model text; an out-of-range index or empty list writes no company and is not an error. A new ticket gets the company or `null`; an existing one is overwritten by the chosen company, `null` keeps the current. The same company (same `title`) without a code does not erase an existing `edrpou`.
  - Gateway failures: unavailable (network, timeout, `uspacy_unavailable`, 502/503/504) is `postpone` without spending an attempt (D-11); a rejected key (`unauthorized`, 401) is a configuration error: `ProcessingError` via `retryLater` (3 attempts, then `failed`) so it is visible instead of silently stopping the queue; the same for `uspacy_auth`, `uspacy_contract`, `bad_request`, invalid response shape.
  - The gateway response is read leniently: an invalid `edrpou` is `null`; a company without `title` is skipped; more than 20, take the first 20; any `source` is accepted. Without a gateway but with the Whisper fallback (`WHISPER_URL`) the list is empty, without error. `analyze-calls` passes no companies.
- **Consequences:** Company names (a sole proprietor's name is a person's surname) and EDRPOU go to OpenAI like the transcript (`store: false`, D-16). The gateway call adds latency to every call with a conversation, and a Uspacy outage slows the summarize step (calls pile up in `transcribed`); "write without a company" was rejected as less complete. `postpone` has no limit (D-11). A lead's EDRPOU field is almost always empty. A wrong company chosen by the LLM is visible in the data.

### D-63. Ticket summary from the summaries of all calls; short; a new ticket takes `call_summary`
- **Status:** refines D-20, D-60; length ("short") changed by D-72
- **Context:** In a real two-call ticket the summary lost everything from the first call: the model rewrote it from only the previous summary and the new transcript, and "1-3 sentences" forced compression. The ticket summary becomes the CRM note (D-9, D-45), so a manager must grasp it in seconds.
- **Decision:**
  - The candidate carries `calls`: summaries of its calls (non-empty, `startedAt` not null), up to the 10 latest, oldest first in the prompt, as `  - dd.mm.yyyy hh:mm: <summary>` with `Europe/Kyiv` time, in a block after `summary:`; no calls, no block. It is the same `findMany` with `include`, no N+1.
  - Rule for `ticket_summary`: short, chronological "problem, what was done, what is expected", keep the essentials (cause, key action, result), drop trivia and repeats, only what is in the summaries and the conversation. For a candidate the summary is recomposed from all its calls and this one. `call_summary` is untouched.
  - A new ticket (`ticket_id = null`): the model returns an empty `ticket_summary` and the summary equals `call_summary` (`TicketsService.apply`). The JSON schema is unchanged (still a required string); validation no longer demands a non-empty `ticket_summary`. For a candidate with an empty `ticket_summary` the existing summary is kept. A non-empty text for a new ticket is also accepted.
- **Consequences:** The prompt grows by the candidate's calls (a few hundred tokens), but there is still one LLM call per call. If the model ignores "empty for new", its text is used instead of `call_summary`. Existing tickets keep old summaries until recomputed.

### D-64. EDRPOU: 8, 10 or 12 digits, cleaned at the gateway
- **Status:** accepted; refines D-61, D-62
- **Context:** The Uspacy field is text and values are dirty (spaces, dashes, text around digits; in one real card it was an HTML fragment `<span ...>code</span>` of about 126 characters). The gateway accepted only exactly 8 or 10 digits, so a company was found but its code was lost. Codes have 8, 10 and rarely 12 digits.
- **Decision:**
  - The gateway function `edrpouOf` (`apps/uspacy-gateway/src/companies/edrpou.ts`) takes a string or number and finds the first sequence of exactly 12, 10 or 8 digits that is not part of a longer one: first in the value as is, then after joining digits separated by spaces, non-breaking spaces and dashes (`44 31 33 70` becomes `44313370`). Nothing found (9, 11, 13+ digits, free text, not a string or number) gives `null`. Only the code leaves the gateway, never the surrounding text.
  - `call-journal` treats an invalid code from the gateway as `null`; valid lengths are 8, 10 or 12.
- **Consequences:** The first sequence wins; a second code in the text is lost. The digit-joining pass is a fallback only, so two codes separated by a space are not merged, but free text with scattered numbers may give a false match.

### D-65. EDRPOU of a company found by search: the company card
- **Status:** accepted; refines D-61, D-64
- **Context:** Two tickets had a company name without a code. The search returns only the title, so under D-61 the code was `null`, but the code is in the company's card.
- **Decision:** For companies found by search (`source: "company"`), up to 5 (after dropping those without a title and duplicates), the gateway fetches `GET /gateway/v1/companies/{id}` in parallel (`companyCardEndpoint` in `uspacy-client`, schema only `entity.uf_crm_1632905074`) and cleans the code with `edrpouOf` (D-64). The title stays from the search. A card without the field or with an unrecognised value gives `edrpou: null`. A card request error behaves like a contact error: `503 uspacy_unavailable` (or `502` for auth and contract) for the whole request, so the call is postponed and the code is not silently lost.
- **Consequences:** Up to 5 extra Uspacy requests, only when there are no contact companies. Lead companies (`source: "lead"`) still have no code (D-83 improves this). The sixth and further search companies are not returned.

### D-66. Note rules from real runs: short, written as the operator
- **Status:** refines D-9, D-58, D-60, D-63; length and prohibitions changed by D-72; operator voice and the rest stay
- **Context:** Checks on real calls and evaluation by the maintainer showed notes were too long and narrative for sales and support colleagues. In certificate-issuing tickets the model treated remote-desktop help as technical, wrote advice to the client, operator explanations, visit date and time, and empty phrases. The maintainer's live notes (74 lines): median 82 characters, 59 of 74 under 200.
- **Decision:** (changes only the prompt constants in `llm.prompt.ts`; schema and contract are unchanged)
  - Form and document numbers and a short error name stay (colleagues recognise the case); client phones and EDRPOU are not written.
  - Everything that is part of issuing or renewing a key (request, key files, invoice, payment) is not technical even when done together by remote desktop; technical means registration with the tax authority or program setup, work inside the program. The way of working (remote desktop) is not written. An invoice promised is "invoice by email", without future tense.
  - A visit booking is named by purpose; date and time are not written.
  - Not written: advice to the client, guesses about causes, explanations of why something works, empty phrases.
  - Voice: the operator writes in his own name; own actions in singular, joint ones in plural; no client gender. This replaced the earlier "no gender" rule, which produced impersonal forms where the operator acted himself.
- **Consequences:** Length was only prompt-based, with no code check or `maxLength`. The grammatical gender is built for one operator; with more operators it must come from their data. The model is unstable in transcription details (months, amounts, names should be checked by hand).

### D-67. Ticket rows in Google Sheets: key, columns, statuses
- **Status:** refines D-18, D-20
- **Context:** The maintainer keeps several sheets and writes manually in some; automation must not overwrite his entries.
- **Decision:**
  - **Journal sheet (first n8n workflow):** the row key is the ticket `id` in the last column; rows without `id` are not touched and the "Comment" column is not written. New rows are appended under the last filled row, date `dd.mm.yyyy` in Kyiv time. The company is written only as EDRPOU, empty if none. Statuses use the maintainer's dictionary: `DONE` is Resolved, `TASK_ASSIGNED` is Escalated, `IN_PROGRESS` is In progress. Tickets opened from 21.12.2026 are included.
  - **Shared sheet:** only technical tickets (`isTechnical`) from the same date; the key is a hidden `id` column (date plus phone was rejected: n8n matches a row by one column only). The tab is the month of `openedAt` in Kyiv time; the next month's tab is created in advance (copy of the previous) or the write fails at the node (error output, the journal is unaffected). Columns: date, EDRPOU, summary, contact, products, a fixed "responsible" value from n8n settings, status (Done / In progress / Task assigned), close date. Empty placeholder rows under the data must have no `-` in "responsible" and "status" or the new row lands below them. Colleagues' manual rows are never touched.
  - **Polling, not a webhook:** n8n polls `call-journal` (D-1); a missed run is picked up by the next.
  - **Schedule and window:** Mon-Fri every 10 minutes from 09:00 to 19:50 Kyiv time; `updatedSince` = "3 days ago": upsert by `id` makes the overlap safe and three days cover weekends.
- **Consequences:** Limiting what n8n execution data stores (phones) was not yet configured.

### D-68. `callSeconds` in the `GET /api/tickets` response
- **Status:** accepted; refines D-1, D-67
- **Context:** The maintainer needs the time spent on calls per ticket; telephony statistics give only totals without a link to a ticket.
- **Decision:** The response gains `callSeconds`: the sum of `duration_sec` (`secondsTalk` from the telephony provider) of the ticket's calls, in seconds; a call without duration adds 0. n8n computes minutes: `Math.round($json.callSeconds / 60)`.
- **Consequences:** It is talk time only; work outside the call is invisible. Calls skipped as `no conversation` are not attached to tickets and so are not in the sum.

### D-69. `PATCH /api/tickets/:id`: manual ticket correction
- **Status:** accepted; refines D-1, D-62, D-63
- **Context:** The EDRPOU sometimes does not get filled, and the maintainer had to change it in two sheets; the database is the source of truth and the sheets read it through the API.
- **Decision:**
  - A keyed route (D-1) changes `edrpou`, `companyTitle`, `summary`, `status`, `isTechnical` (at least one field); contact, dates and calls do not change. The code is 8, 10 or 12 digits (D-64), `null` clears it.
  - `updatedAt` is set explicitly; `closedAt` follows the queue rule: `DONE` gives `lastCallAt`, otherwise `null`.
  - Editing is done through an n8n form (Form Trigger to HTTP Request).
  - Conditional write `?ifNoEdrpou=true` returns `409` if the ticket already has a code (used by D-78).
- **Consequences:** There is no table of manual fields and no migration: a new call on the ticket can overwrite `summary`, `status`, `isTechnical` (D-63) and `edrpou` (when the model picks a company with a code or a different company without one). Protecting manual fields is a separate decision when it becomes a problem.

### D-70. `GET /api/stats/daily`: per-day counters for the hours sheet
- **Status:** accepted; refines D-1, D-67
- **Context:** The maintainer enters daily by hand the number of calls from the telephony provider and technical tickets; both numbers are in the database.
- **Decision:** A keyed route (D-1) over a date range (Kyiv time, up to 62 days) returns per day `calls` (all calls in the database, any direction and status) and `technicalTickets` (technical tickets created that day by `openedAt`). The day of a call is by `startedAt`, else by `receivedAt`. A separate n8n workflow writes them into the sheet.
- **Consequences:** "Closed technical tickets" in the sheet is counted by created, as the maintainer keeps it. Calls of other operators are not counted because the webhook does not store them. Invoices (new deals, D-71) and "tasks done" are not automated.

### D-71. `GET /deals/created-count`: number of deals created per day
- **Status:** accepted; extends D-47, D-49, D-70
- **Context:** In the hours sheet "invoices issued" is the new deals the maintainer created that day in Uspacy; the gateway is the only door to Uspacy (D-48), so n8n does not call it directly.
- **Decision:** Keyed gateway route `GET /deals/created-count?date=YYYY-MM-DD` returns `{ date, count }`. The gateway converts the Kyiv day to Unix seconds and asks Uspacy for a deal list filtered by `owner = USPACY_OWNER_ID` and `created_at` in range; from the response it reads only `meta.total` (`list=1`), never deal or client names. `USPACY_OWNER_ID` is a required gateway variable (a user id, not a secret, but not in the repository). Writing to the sheet is the n8n workflow of D-70.
- **Consequences:** Uspacy filters by responsible, not author: a deal created by a colleague and assigned to the maintainer is counted (accepted). The filter and `meta.total` come from the web UI's request shape; API docs are unavailable, so it was verified only against a fake Uspacy and the first real run must be compared with the deal list. It is an unofficial endpoint like the rest.

### D-72. A CRM note as the case history: reason and agreements, not a short record
- **Status:** changes D-66, D-63; refines D-9, D-60
- **Context:** The maintainer wants a note he would not be embarrassed to leave in a company card: what the client came with, what was done, how it ended; if the call left an agreement or something is not done, that is in the note too (why, whether it will be done, who does it). The shortening of D-66 (median 82 characters; no reason, advice, plan, versions) became too poor for a card: the cause, recommendation and agreements were lost, and a summary of several calls did not match the conversation.
- **Decision:** (only `llm.prompt.ts` and token limits in `openai.llm.provider.ts`; schema and contract unchanged)
  - `call_summary` and `ticket_summary` order: what the client came with, what was done, how it ended, what remains open. Length: a simple case 1-2 sentences (80-250 characters), usually 2-3 (up to 350), up to 500 for a complex one; a ticket summary over several calls 2-4 sentences up to 600 characters. (Was 200/300 and 250 in D-66; a first draft allowing 700/900 was judged too long on a real call.) Secondary details (program output, unverified guesses, small steps, repeats) are not written.
  - Now allowed (forbidden in D-66): an established or clearly stated cause (operator guesses only as guesses); an operator recommendation that is part of the result; an agreement from the call; program versions and error names; deadlines and urgency; different state per company or key. For "not done": what, why, whether it will be done and by whom, only what was said.
  - Reliability: every claim rests on the conversation; a promise does not become a performed action, a guess does not become fact; operator and client are often swapped in transcripts, so who calls whom is written neutrally; future actions of our side in "we" or impersonal form.
  - D-66 stays for: no names, phones, EDRPOU, prices, date and time of a booking, list of visit documents, working method; no client gender; operator gender.
  - A closed ticket (D-60): a thank-you that confirms a result not yet in the candidate's summary is content; a plain thank-you stays no content.
  - Status: the assignee (`TASK_ASSIGNED`) is only our side: developer, vendor, another of our departments. A client's administrator, IT department or contractor is the client's side: if the client turns to them, that is the client's action and the ticket is `DONE`. Refines D-25, D-59. This was not confirmed on the production model.
  - `MAX_OUTPUT_TOKENS` 500 to 800, `MAX_ANALYSIS_TOKENS` 1000 to 2000: notes grow and a cut-off answer is not retried (the same request would be cut again): it is a `ProcessingError`, the queue retries on schedule and after 3 attempts the call is `failed`.
- **Consequences:** Checked on 43 real calls (29 tickets) with a Claude sonnet model acting as the LLM and an independent reviewer; transcripts stayed in a temporary folder outside git. Single-call tickets: first draft 10 ok / 11 minor / 0 bad, after fixes 13 / 8 / 0; multi-call (8): 1 / 5 / 2 bad, both bad ones fixed after two prompt changes. Not run on the production model (`OPENAI_MODEL`), so wording may differ there; a pass on it is needed. The transcript does not distinguish operator from client, so role errors are softened, not removed. Length is prompt-only, with no code check. The request still uses `text.verbosity: 'low'` (D-53); if the production model shortens notes, raise to `medium`. Existing tickets keep old notes until reset.

### D-74. Gateway: CRM records, notes, deal products, documents and dictionaries
- **Status:** refines D-15, D-40, D-45, D-47, D-49; lookup order, `ambiguous` and the shape of the `by-requisites`/`resolve` responses were changed by D-76 (the rest stands)
- **Context:** The maintainer recorded in the Uspacy web UI (two HAR captures) creation and editing of company, contact, lead and deal, notes, search by requisites and an invoice from a template; deal products and creation of a deal with a product list come from his own script. Notes in the card are written by n8n through the gateway (D-45), so the gateway needs all these operations, not only reading. No new dependencies.
- **Decision:** (all routes under a consumer key; a contract change of D-47/D-49 was allowed)
  - **Records:** `POST /entities/:kind`, `GET|PATCH|DELETE /entities/:kind/:id`, `kind` in `companies|contacts|leads|deals`. The body is checked by zod against a field list (`entity-schemas.ts`); an extra field is `400`. For people and EDRPOU the gateway accepts a convenient form (`phone: ["380..."]`, `email: ["..."]`, `edrpou: "..."`, 8, 10 or 12 digits) and builds what Uspacy expects. A list in a patch **replaces** the whole list. Deal budget in hryvnias (`amount_of_the_deal`). Also `GET /entities/companies/:id/deals`, `GET /entities/contacts/:id/leads`.
  - **Search** (POST because phone, email and code are personal data, like D-61): `POST /search/companies {edrpou}` (Uspacy `like` filter, then the gateway keeps companies whose cleaned code, D-64, equals the query); `POST /search/contacts {phone}` or `{email}`. Responses contain only `id`, `title`, `owner` (and `edrpou`), no phones or emails.
  - **Notes:** `POST /notes {entity, entity_id, message, notify_user_ids?}`, `GET /notes?entity&entity_id`, `PATCH /notes/:id`, `DELETE /notes/:id`. A note is a comment of the `comments/v1/comments` service; `entityType` singular (`company|contact|lead|deal`), `rootParent` repeats the card (the gateway reads its `title` before writing, like the web UI). A patch sends `activityType: "note"`, `authorId` = `USPACY_OWNER_ID`, and `date` (**required**: the date of the stored note from `GET /notes`, so an edit does not rewrite its time).
  - **Notes by requisites:** `POST /notes/by-requisites {edrpou?, phone?, message}` and `POST /notes/resolve {edrpou?, phone?}`; the lookup order and result shape were replaced by D-76.
  - **Deal products:** `GET /products` (catalog), `GET /deals/:id/products`, `POST /deals/:id/products {items:[{product_id, price_kopecks, quantity}]}`: a composite operation following the maintainer's script (D-40): deal product list, then `POST /crm/v1/static/list-products` for each item, then `PATCH .../entity-product-lists/:id {amount_total, is_automatic_calculation: 1}`. Prices in kopecks; `price_kopecks` is **required** (no default from catalog). A product without a price or unit in the catalog is `502 uspacy_contract`, not guessed values. An item already in the list (by `product_id`) is skipped (`skipped`), so a retry after a failure does not duplicate.
  - **Documents:** `GET /documents/templates?funnel_id=`, `POST /documents {deal_id, template_id}` (Uspacy builds the invoice from template and requisites), `GET /documents/:id/files` (id, name, size only), `DELETE /documents/:id`.
  - **Dictionaries:** `GET /funnels/deals|leads`, `GET /requisites`, `GET /users` (id, name, active; no email).
  - `uspacy-client`: endpoints in `crm.ts`, `notes.ts`, `products.ts`, `documents.ts`; an empty response (`204` on `DELETE`) is read as `undefined` and a `z.undefined()` schema accepts it, while for a record response an empty body is still `uspacy_contract`.
- **Consequences:**
  - Everything was built from the HAR captures and a script and verified only against a fake Uspacy; the first real write should be careful and on a test record. The API is internal and may change.
  - Not confirmed by the captures: `list-products` (shape from the script, response not read), `amount = price x quantity` for quantity above 1, whether a note `PATCH` without `authorId`/`date` also passes, whether `meta`/pagination is readable (first page, 20).
  - The deal budget is not recalculated after adding products. Products are added one by one: a failure mid-list leaves earlier items and `amount_total` not updated; the consumer reads the list and adds the rest. Uspacy offers no atomicity.
  - Not done: downloading a document file (the signed link is not given to consumers), sending a letter with an attachment, entity field lists and free custom fields.
  - `DELETE` erases a CRM record without recovery: the routes exist, but n8n flows should not use them without need.

### D-75. A ticket's CRM note: `crm_note_id` and `crm_synced_at` on `tickets`
- **Status:** accepted; `crm_note_id` and the route `PUT .../crm-note` were replaced by D-77 (`crm_synced_at` stands)
- **Context:** So that n8n does not write duplicates into Uspacy and can update the note when a ticket is closed again (D-60), the system needs a "what is already in the CRM" state. A boolean is not enough because the ticket changes after writing.
- **Decision:**
  - New optional columns `tickets.crm_note_id` and `tickets.crm_synced_at`; old rows unchanged.
  - `GET /api/tickets?crmPending=true`: `DONE` and (no `crm_note_id`, or no `crm_synced_at`, or `updated_at > crm_synced_at`). The comparison of two columns is done in code, not in `where` (tickets are few).
  - `PUT /api/tickets/:id/crm-note {noteId, syncedAt}`: `syncedAt` is the `updatedAt` that n8n read, not `now()`: an edit during writing leaves the ticket "newer" and it is not lost. The route does not change `updatedAt`, or the ticket would become pending again at once.
  - `PUT` is conditional: `syncedAt` not older than the stored one (else 409; repeating the same time is 200) and not later than `updatedAt` (else 400). `crmPending` cannot be combined with `updatedSince` (400): a cursor would hide a ticket whose write failed once.
- **Consequences:** Editing an existing note (`PATCH /notes/:id`) was confirmed to work. `ambiguous` no longer exists (D-76).

### D-76. Note by phone and EDRPOU: first match, two cards, company duplicates visible
- **Status:** accepted; changes D-74
- **Context:** Maintainer decision: it does not matter which of several cards gets the note (a client consults, not names a company), so "ambiguous" stopped writing for no benefit; and the note is needed both in the card found by phone and in the company by code. Several companies with one EDRPOU are duplicates in the CRM that the maintainer merges by hand, so they must be visible.
- **Decision:**
  - **Phone:** first contact, else first company, else first lead (order of the `search/v1/search` response). Contacts' companies are no longer read; the 3-contact limit and `ambiguous` are removed.
  - **EDRPOU:** the first (most recent by `updated_at`) company with exactly this code (D-64). If several, the response has `duplicates: {edrpou, companies:[{id,title}]}`.
  - The note goes into both cards; if they are one card, one note. A requisite without a card does not stop the other: it goes into `missing`; `result` is `written` if at least one was written.
  - `by-requisites` and `resolve` responses changed (`notes`/`targets` instead of `target`, plus `missing`, `duplicates`). If the second of two notes fails but the first succeeds, the response is 200 with `failed: [card]`, not an error, since repeating the call would write the first again. If neither is written, the Uspacy error is returned as is (503/502).
  - `missing` is not an error: `result: written` with `missing: ['edrpou']` means no card for the code (typo or not created yet) while the write went by phone; n8n must see it.
  - Duplicates by EDRPOU are sent to the maintainer in Telegram (a notification task).
  - Confirmed by the maintainer: `search/v1/search` matches the number exactly; `PATCH /notes/:id` passes in real Uspacy. Both are his statements, not verified by us.
- **Consequences:** One note per ticket is no longer enough since there can be two cards: D-77 replaces the column with a table. The search by EDRPOU reads only the first page (100 records), so duplicates beyond it are invisible.

### D-77. Ticket CRM notes: table `ticket_crm_notes`, filter `withoutEdrpou`
- **Status:** accepted; changes D-75
- **Context:** Under D-76 a note goes into two cards, so one `crm_note_id` column is not enough; the EDRPOU binder needs tickets without a code. The maintainer agreed to a migration on the condition "do not erase data".
- **Decision:**
  - Migration `20261223150000_add_ticket_crm_notes` only **adds** the table `ticket_crm_notes` (`ticket_id` with cascade delete, `entity`: `companies|contacts|leads`, `entity_id`, `note_id`, `created_at`; unique on `ticket_id + entity + entity_id`). No column is dropped or changed: `tickets.crm_note_id` stays but is unused; `tickets.crm_synced_at` stays and means "notes were written for this `updatedAt`".
  - `GET /api/tickets` returns `crmNotes: [{entity, entityId, noteId}]` instead of `crmNoteId`; `crmPending=true` is now `DONE` and (`crm_synced_at` empty or `updated_at > crm_synced_at`); new filter `withoutEdrpou=true`.
  - `PUT /api/tickets/:id/crm-note` is replaced by `PUT /api/tickets/:id/crm-notes {notes:[{entity, entityId, noteId}], syncedAt?}`: notes are stored per card; `syncedAt` (the `updatedAt` n8n read) is optional: without it the ticket stays pending. All in one transaction. `notes` must have at least one entry: a ticket is not marked written when nothing was written.
  - Old `crm_note_id` values are not migrated (one id does not say which card it belongs to); nobody wrote them.
  - Concurrent writes: `PUT .../crm-notes` checks `syncedAt` and writes in one SQLite transaction (one writer at a time), and n8n polls on a schedule without parallel runs; there is no condition in the `UPDATE` itself.
- **Consequences:** `crm_note_id` can be dropped by a later migration once confirmed empty.

### D-78. EDRPOU binder: n8n takes the code from the CRM by phone for tickets without one
- **Status:** accepted; refines D-62, D-76
- **Context:** Maintainer decision: every ticket must carry an EDRPOU. A new lead calls before the card exists, and the model sometimes omits the code although the company is in the CRM. The code is a stable identifier from the state register, so it does not change.
- **Decision:** A workflow `infra/n8n/workflows/bind-edrpou.json` every 15 minutes (working days 9-19:45): tickets without a code from the last 7 days (`withoutEdrpou=true`, D-77), then `POST /companies-by-phone`, then the first company with a code (if one, that one), then `PATCH /api/tickets/:id {edrpou, companyTitle}`.
  - The model speaks first (D-62; the binder does not touch tickets with a code), then the CRM. It does not matter which of several companies gets the ticket, so the first is taken; there is no "guessed" mark.
  - No LLM search: no tokens are spent.
  - The write is `PATCH ...?ifNoEdrpou=true`: if a code appeared meanwhile, the answer is 409 and it is not overwritten. Lookups go one per second (up to 8 Uspacy requests per ticket) to stay within rate limits.
  - Company duplicates by phone are not reported.
  - No company (lead or contact only): the ticket stays without a code and the binder retries while it was updated within 7 days.
- **Consequences:** A wrong code means the note goes to the wrong company; the maintainer fixes the code (`PATCH`) and deletes the note by hand. The order of companies in the `companies-by-phone` response is the CRM order, not `updated_at`. The workflow was not run in n8n at the time of writing.

### D-79. A call where the client only asks whether we phoned is without content
- **Status:** accepted; refines D-60
- **Context:** A real call ("did you call me? no, we did not, I called back just in case") was judged by the model to have content although the client had no question or matter, which produced an empty ticket. The prompt gets only a general rule, not the example (tokens and client data).
- **Decision:** The "no content" list in `llm.prompt.ts` (D-60) gets "a call only to find out whether we phoned" (about 10 words). The rest of the list is unchanged.
- **Consequences:** Tickets already created from such calls are fixed by hand; `has_content` for such an old call stays as is until reprocessed.

### D-80. Writing ticket notes to the CRM: `POST /notes/sync` in the gateway and workflow `crm-notes`
- **Status:** accepted; refines D-45, D-76, D-77; the 2-hour delay was removed by D-82
- **Context:** A closed ticket must reach the CRM as a note, and on re-closing the note is updated, not duplicated (D-60). Whether to create or edit, in which card and with which date is a composite "as Uspacy requires" operation (D-40), so it is in the gateway, while n8n only selects tickets and stores the result.
- **Decision:**
  - **Gateway:** `POST /notes/sync {edrpou?, phone?, message, existing?}`: cards by D-76; in a card where the ticket already has a note (`existing`) the note is edited (the saved date is taken from the card's note list, last 100), otherwise created; a vanished note is created again; a failed edit does not become a second note; a failure of one card while another succeeded is `failed` (as D-76). `GET /notes` also returns `date`.
  - **n8n `crm-notes.json`:** every 15 minutes (working days 9-19:45): `crmPending` (D-77), filter: has EDRPOU, closed within 7 days, after the start date, then `notes/sync` one per second, then `PUT .../crm-notes`. A ticket is marked written (`syncedAt` = the read `updatedAt`) only when at least one card was written and none failed; a requisite without a card (`missing`, for example a lead not created yet) keeps it unwritten for a day after closing. Up to 20 tickets per run (a run ends before the next, no overlap); a phone goes only if it has 12 digits. A card failure is logged (card and error type, no text).
  - The note text is the ticket's `summary` unchanged, no title and date (D-72).
  - The start date is a placeholder `REPLACE_WITH_START_DATE`: until replaced, nothing is written (a safe first run; existing tickets are not flooded).
  - The 2-hour delay originally in the filter was replaced by D-82; the card for a new lead is created by the maintainer first and the code is set by D-78.
- **Consequences:** At the time of writing, the workflow had not been run in n8n (item pairing, `batching`); duplicate companies (`duplicates`) are not yet shown to the maintainer; a ticket closed more than 7 days ago without a card stays without a note.

### D-81. CRM note appearance: phone, tab, text in the Uspacy editor markup
- **Status:** accepted; refines D-72, D-80
- **Context:** Maintainer decision: the note starts with the client's phone, then a tab and the text (as he writes notes by hand; markup taken from a sample of the Uspacy web UI). Plain text in an HTML editor would collapse the tab to one space.
- **Decision:** The "ready to write" node in `crm-notes.json` builds `message` as `<p class="PlaygroundEditorTheme__paragraph" dir="ltr">` with `<span style="white-space: pre-wrap;">` around the phone, the tab and the text; `<`, `>`, `&` are escaped; with no valid phone only the text. The gateway does not change the text. Editing a note (re-closing) writes the same form.
- **Consequences:** The maintainer's sample also had the EDRPOU before the phone; only the phone was requested. Adding the code is one line in the node. How Uspacy displays a message from our request is verified by the first write.

### D-82. The CRM note is written right after closing, without a 2-hour delay
- **Status:** accepted; changes D-80
- **Context:** Maintainer decision. The delay existed so he could create a card for a new lead and set the code. Other rules already guarantee the order: the note is not written until the ticket has an EDRPOU (set by the model, the binder within 15 minutes, or the maintainer); a requisite without a card (`missing`) keeps the ticket unwritten for a day after closing and later runs edit existing notes and create in the new card; a corrected code moves `updatedAt`, so the ticket becomes "not written" again (D-77).
- **Decision:** The condition "closed at least 2 h ago" is removed from the "ready to write" node of `crm-notes.json`; the other filters (code, 7 days, start date, 20 per run) stay.
- **Consequences:** If the binder set a wrong company (a contact has several), the note goes there at once instead of after two hours in which the maintainer could have corrected the code; the old note is then deleted by hand. The risk is small since the maintainer creates the company and sets the code during the call.

### D-83. Company lookup by phone: for a lead, the companies linked to it first; their EDRPOU comes from the card
- **Status:** accepted; refines D-61, D-65
- **Context:** During a call the maintainer links a company card to the lead (the lead's `companies` field) and leaves `company_name` empty. The gateway read only `company_name`, so the result was `none` and the ticket stayed without a code. A code is mandatory on a ticket (D-76); a name without it does not help.
- **Decision:** In `POST /companies-by-phone` the "lead" step (the last) reads the first lead's card: `companies` (up to 5, with titles), then the card of each, giving `{title, edrpou}` with `source: lead`; if none are linked, as before `company_name` with `edrpou: null`. The response contract is unchanged. The lead schema in `uspacy-client` accepts `companies` as an array or an empty string (as Uspacy answers).
- **Consequences:** Contacts' companies of a lead are not taken (they may be someone else's). If the phone search finds no lead at all, that is a separate problem (number format in the card). The ticket field `company_title` stays; it is shown by the API and in the model's prompt about earlier tickets, and on saving the model's result the code is kept only when the title matches (`tickets.service.ts`).

### D-84. n8n failure alerts go to Telegram through one error workflow, with a service identifier in every message
- **Status:** accepted
- **Context:** Maintainer decision: the bot will notify about more than this project, so messages must say where they come from and be understandable. A reason: a 401 while saving notes notified nobody because the node skipped the error.
- **Decision:** `infra/n8n/workflows/error-to-telegram.json`: Error Trigger, Code (text), Telegram. Text: `[support-copilot] n8n failure`, workflow name, node, a short error (up to 300 characters), a link to the execution. No execution data or stack; numbers of 9+ digits are replaced by "...". Plain text without `parse_mode`, no n8n attribution. The token and chat id are set at import (credential **Telegram account**, `REPLACE_WITH_CHAT_ID`).
- **Consequences:** The error workflow must be assigned manually in each workflow's settings (an id binding not kept in git); errors that a node skips with `onError: continueRegularOutput` are not seen. A separate bot application is unnecessary: the n8n Telegram node suffices; a custom service would be needed only if the bot must accept commands.

### D-85. `/health` monitoring in n8n: poll every 5 minutes, notify only on state change
- **Status:** accepted
- **Context:** The maintainer wants to learn about a service failure from Telegram, not from colleagues (D-26, D-41); the bot is shared by several projects, so messages carry the identifier `[support-copilot]` (D-84).
- **Decision:** `infra/n8n/workflows/monitor-health.json`: Schedule (5 min), Code "Services" (list of addresses), HTTP to each (timeout 5 s; any code is a response, no response is an error that does not stop the others), Code "State changes", Telegram. States: `up`, `degraded` (`whisper: down` with `ok`), `down` (no response or not `200`/`ok`) with a reason from the response words (`auth_failed`, `unavailable`, `db: down`). The previous state is in the workflow's static data; a message only on a change of state or reason; the first look at a healthy service is silent. Addresses, error texts and data never reach messages.
- **Consequences:** Static data is updated only in scheduled runs (the workflow must be published). If the PC with n8n is off, nothing is reported (accepted risk). A service that runs but does not process the queue is covered by D-86.

### D-86. Call event journal (`call_events`) and container log rotation
- **Status:** accepted; extends D-19, D-29, D-84, D-85
- **Context:** The maintainer must be able to follow execution: where a call is now, how many attempts, why it is stuck or failed. Logs went only to container stdout without rotation or per-call history; a call's path could be found only with grep. Options were shown and the maintainer chose a database table, docker log rotation, an API and n8n alerts.
- **Decision:**
  - Table `call_events`: `call_id`, `at`, `from_status` (null: the call was just received), `to_status`, `attempt` (attempts spent after the change), `detail`. A row is written **in the same transaction** as the state change: a rollback rolls back the event and a late result (D-19) writes none. Write points: receiving (`createIfNew`), claim (`claimNext`, `claimTranscribed`) and `transition` (`complete`, `finish`, `skip`, `retryLater`, `postpone`, `releaseStale`).
  - `detail` is the same safe text as `calls.error` (error class or `ProcessingError` message), or `no content` for a call without content. **No phones, transcripts, links or note texts in events.** An event is deleted with its call (`ON DELETE CASCADE`).
  - Events older than `EVENTS_KEEP_DAYS` (90 by default, 1-3650) are deleted nightly at 03:45 Kyiv time, only with `NODE_ENV=production` (`CallEventsCleanupService`).
  - Compose: every service has `logging: json-file`, `max-size: 10m`, `max-file: 5`; logs stay on disk and do not grow unbounded; view with `docker logs` or `npm run compose -- logs`.
  - **Read API** (`X-API-Key`; no phones, links or payload): `GET /api/calls/:id/events` (call state and its events in order; 400 for an invalid `id`, 404 `{ error: "not found" }`); `GET /api/queue` (`counts` by state; `waiting` with `due`, `resting`, `oldestDueAt`; `stale`, meaning `transcribing`/`summarizing` over 10 min; `failedLast24h`; `attention`, up to 20 calls, oldest first).
  - **Alerts:** workflow `monitor-queue` reads `GET /api/queue` every 10 minutes and writes to Telegram only on change: a new `failed` (with `id` and safe reason), stuck calls, a stalled queue (a ready call waiting over 30 min), a rejected key. The previous state is in the workflow's static data.
- **Consequences:** One extra insert per state change (a few rows per call, dozens per day); claim is now in a transaction. The table grows up to 90 days. Events do not replace logs: gateway or n8n failures are still visible only there. There is deliberately no file logger in the app; Docker provides rotation. The structured JSON log format is unchanged.

### D-87. n8n workflows go to git and back through a script: sanitising, placeholders, pre-write checks
- **Status:** accepted; refines D-14
- **Context:** Manual handling (download, clean, replace links) made files drift from n8n quickly; on another machine the workflows would have to be rebuilt from scratch.
- **Decision:**
  - `npm run n8n:export` and `npm run n8n:import` (`infra/n8n/sync.mjs`, pure functions in `sanitize.mjs`, tests `n8n-sync.spec.ts`) use the n8n CLI inside the container: `export:workflow --all --separate`, `import:workflow --separate --activeState=fromJson`.
  - Real values (sheet links, Telegram chat, a surname) live only in `infra/n8n/local.json` (git-ignored); in git files they are replaced by `REPLACE_WITH_...` and import puts them back.
  - Export sanitises the workflow (no `instanceId`, dates, versions, owners, `pinData`, connection `id`s) and **writes nothing** if after sanitising there remains a Google sheet link, a Telegram chat that is not a placeholder, or something that looks like a phone, email or token; the message names the place, not the value. The raw export stays only in a temporary folder and is erased at once.
  - Workflow `id` and `active` stay in files: import updates existing ones and publishes those that were published.
  - `npm run n8n:check` (`check.mjs`, a CI step and test `n8n-workflows.spec.ts`) admits only clean files in `workflows/` and refuses `local.json`; a token is a long string containing digits (long words without digits, like class names in markup, do not count).
- **Consequences:** Credentials and secrets stay only in n8n; the script commits nothing. "Automatic" means a scheduled run and `git diff` before commit: the script never writes to `main`. Whether import picks up credentials by name was not verified. Backup of the `n8n-data` volume is a separate open task.

### D-88. `GET /api/tickets/:id/context`: a ticket with calls, summaries and transcripts for the maintainer and an AI assistant
- **Status:** accepted; refines D-1, D-86
- **Context:** When the maintainer does not know how to solve a ticket's task, he hands the whole ticket to an AI assistant. The rest of the API does not return transcripts (so n8n does not carry them), hence a separate route.
- **Decision:**
  - `GET /api/tickets/:id/context` with the same `X-API-Key` returns `{ ticket, calls }`. `ticket`: summary, status, type, products, company, EDRPOU, dates. `calls` (oldest first): call summary, duration, direction, processing state and the **transcript**.
  - **The phone is hidden by default** (`...0001`), and in summary and transcript texts every long number (9 or more digits, with spaces, brackets, dashes) is replaced by `...`. The full form only with `?phone=full` (maintainer decision).
  - `?format=markdown` returns one text (`text/markdown`) for pasting into an AI chat; default `json`. An unknown parameter gives `400 { error, fields }` without quoting the value.
  - **Never returned:** a recording link, `raw_payload`, the operator's extension, `unitalk_call_id`.
  - Workflow `ticket-context` (`GET http://127.0.0.1:5678/webhook/ticket-context?id=12`, `&phone=full`) calls the route with the key and returns the text; executions are not saved. It has no own authentication: protection is `127.0.0.1` and the tunnel not leading to n8n.
- **Consequences:** The route is for a person; n8n only relays its text. A hidden phone does not protect names, emails and other details inside the conversation: before pasting into a third-party AI the maintainer is responsible for that. There is no separate key for this route: the same key, the port on `127.0.0.1` only.
