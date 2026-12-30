# n8n

Automations on top of `call-journal`. n8n runs in compose (`infra/docker-compose.yaml`), the image version is pinned; the UI is available only at `http://localhost:5678` (not on the internet). n8n data (connections, executions) lives in the `n8n-data` volume.

Workflows are kept in git in `workflows/` (D-14): they are JSON without secrets, spreadsheet links or internal connection IDs.

## Ticket for AI (`ticket-context`, D-88)

Produces the text of a ticket with all its calls, summaries and transcripts, to paste into an AI chat when you do not know how to solve a task.

- Open `http://127.0.0.1:5678/webhook/ticket-context?id=12` in a browser (`12` is the ticket number from the table or from `GET /api/tickets`) or run `curl "http://127.0.0.1:5678/webhook/ticket-context?id=12"`. The response is ready-made text (markdown) that can be copied as a whole.
- The phone in the text is masked (`…0001`). The full one: `&phone=full`.
- The workflow takes its data from `GET /api/tickets/:id/context` in `call-journal` (connection **Header Auth account CallJournal**). Errors are explained in text: no such ticket (404), invalid id (400), key rejected or `call-journal` did not respond (502).
- **Setup:** import the file, choose the connection in the "Звернення з дзвінками" node, **publish** the workflow (the `/webhook/…` address works only for a published workflow; the `/webhook-test/…` address is for the "Execute workflow" button).
- **Security:** the workflow has no authentication; it is protected only by the fact that n8n listens on `127.0.0.1:5678` and the `cloudflared` tunnel exposes only the `/webhook/*` of `call-journal`. Do not expose port 5678 to the outside. Workflow executions are not stored (`saveData…: none`), because they contain transcripts.

## Save and restore workflows (`npm run n8n:export`, `npm run n8n:import`)

D-87. Workflows live in the `n8n-data` volume; they get into git through the script `infra/n8n/sync.mjs`, not by hand.

**Once:** copy `infra/n8n/local.example.json` to `infra/n8n/local.json` (it is not in git, `.gitignore`) and fill in the real values: spreadsheet links, the Telegram chat `id`, the responsible person's surname. These are what the `REPLACE_WITH_…` placeholders stand for in the files.

**Save what is in n8n:** `npm run n8n:export` (n8n must be running in compose).
1. The script asks n8n to export all workflows (`n8n export:workflow --all --separate`) into a temporary folder in the container and copies it into a temporary folder on the PC outside the repository.
2. Each workflow is sanitized: no `instanceId`, dates, versions, owners, pinned data, or connection `id` values (their name stays); values from `local.json` are replaced with placeholders. The workflow `id` and the `active` flag (published) stay: the import uses them to update rather than duplicate, and to publish again.
3. A check before writing: if any file still contains a link to a Google spreadsheet that is not in `local.json`, a Telegram chat, or something that looks like a phone, an email or a token, **nothing is written**, and the script names the workflow and the place (without the value). Add the value to `local.json` and run again.
4. The raw export (with real links) is erased immediately, and only sanitized files reach the repository. A new workflow gets its file name from its title, an existing one is recognized by `id` or by node names. The script does not commit anything itself: review `git diff` and commit as usual (a PR).

**Restore on another machine:** `npm run compose -- up -d n8n`, create the connections in n8n (**Header Auth account CallJournal**, **Header Auth account Uspacy**, **Google Sheets account**, **Telegram account**: secrets are not stored in git), then `npm run n8n:import`. The script substitutes values from `local.json`, imports the files (`n8n import:workflow --separate --activeState=fromJson`) and publishes those that were published. `npm run n8n:import -- --dry-run` only lists placeholders that have no value.

**n8n defaults are not written to the files:** `batchInterval` (1000 ms by default), `minutesInterval` (5 by default), etc.; the semantics are the same, and the tests take this into account. The start date of CRM writing (`REPLACE_WITH_START_DATE` in `crm-notes`) is also taken from `local.json` (the key `REPLACE_WITH_START_DATE`), otherwise the export would write it into git, and an import without it would write nothing.

**Not verified on your n8n:** whether the import picks up connections by name. If not, choose them in the nodes once. Files without an `id` field (all those exported before this script) would be created anew by the import: run `npm run n8n:export` first so that the `id` values appear.

**CI does not let anything sensitive into git.** `npm run n8n:check` (a step in `.github/workflows/ci.yml` and a test in `n8n-workflows.spec.ts`) checks every file in `workflows/`: a link to a Google spreadsheet, a Telegram chat that is not a placeholder, something that looks like a phone, an email or a token (a long string with digits), `instanceId`, connection `id` values, pinned data; and that `infra/n8n/local.json` is not in git. It also checks the examples you put into `workflows/`. A red CI names the file and the place and does not show the value. CI cannot synchronize n8n itself: n8n runs on your PC (`127.0.0.1`), so you run the export (below).

**Automatically:** the script commits nothing itself. To keep the files up to date without your involvement, run `npm run n8n:export` on a schedule (cron / systemd timer) and look at `git diff` before committing.

## Ticket journal -> Google Sheets (`workflows/journal-to-sheet.json`)

On working days (Mon-Fri) from 9:00 to 19:50 Kyiv time, every 10 minutes (cron `*/10 9-19 * * 1-5`, workflow zone `Europe/Kyiv`), it calls `GET http://call-journal:3000/api/tickets?updatedSince=<3 days ago>` (key `X-API-Key`; three days, so that on Monday it picks up the changes from the weekend), drops tickets opened before 21.12.2026, and for each one writes a row to the "ЖУРНАЛ ЗВЕРНЕНЬ" (ticket journal) sheet of the operator's spreadsheet: it updates its own row by the `id` column or adds a new one below the last filled row.

| Spreadsheet column | From the API response |
| --- | --- |
| Дата (Date) | `openedAt`, `dd.mm.yyyy`, Kyiv |
| Канал (Channel) | `UniTalk` |
| Від кого (From whom) | `edrpou` (empty if there is none) |
| Суть звернення (Substance of the ticket) | `summary` |
| Контакт (Contact) | `contact` |
| Статус (Status) | `DONE` -> Вирішено (resolved), `TASK_ASSIGNED` -> Ескальовано (escalated), `IN_PROGRESS` -> В роботі (in progress) |
| Тип звернення (Ticket type) | `requestType` |
| Продукти (Products) | `products`, comma-separated |
| Технічне (Technical) | `isTechnical`: так / ні (yes / no) |
| Закрито (Closed) | `closedAt`, `dd.mm.yyyy` |
| Останній дзвінок (Last call) | `lastCallAt`, `dd.mm.yyyy` |
| `id` | the ticket `id` (the row key) |
| Коментар (Comment) | **not written**: the operator keeps it by hand |

Rules: the operator's own entries (rows without an `id`) are not touched by the workflow; the "Коментар" column is not changed (verified on 22.12.2026: a note stays after a run).

### Shared spreadsheet (the second branch of the same workflow)

Technical tickets (the "Технічне?" node) are written to the month's sheet of the shared spreadsheet ("Грудень Тех Підтр наші", etc.; the name comes from an expression based on `openedAt`). The row key is the hidden `id` column; colleagues' manual rows are not touched. Columns: Дата звернення (ticket date), ЄДРПОУ/ІПН (EDRPOU/tax number), Суть звернення (substance), Контакт (contact), Тип звернення (ticket type, = `products` comma-separated), Відповідальний (responsible, the value from `REPLACE_WITH_RESPONSIBLE`), Статус (Завершено / В роботі / Поставлено задачу: completed / in progress / task assigned), Дата закриття (closing date). "Компанія" (company), "Ліцензії" (licenses) and "Примітка" (remark) are not written.

Conditions: create the new month's sheet in advance as a copy of the previous one (with the `id` column); rows below the data have no `-` in "Відповідальний" and "Статус". The node has On Error -> Continue (using error output), so a failure of the shared spreadsheet does not stop the journal.

### Import
1. In n8n: Workflows -> menu -> **Import from file** -> `journal-to-sheet.json`.
2. Connections (credentials), their names in the file: **Header Auth account CallJournal** (`Name` = `X-API-Key`, `Value` = `N8N_API_KEY` from `apps/call-journal/.env`) and **Google Sheets account** (Google OAuth2, an account with "Editor" access to the spreadsheets). After the import, choose them in the nodes: connection IDs do not get into the file. The keys live only in n8n, not in git.
3. In the Google Sheets nodes replace `REPLACE_WITH_SPREADSHEET_URL` (journal) and `REPLACE_WITH_SHARED_SPREADSHEET_URL` (shared spreadsheet) with the spreadsheet links (By URL mode), and `REPLACE_WITH_RESPONSIBLE` in the "Звернення техпідтримка" node with a surname from the "Відповідальний" list.
4. Publish the workflow (Publish), otherwise the schedule does not work.

## Binding EDRPOU to tickets (`workflows/bind-edrpou.json`)

On working days from 9:00 to 19:45 Kyiv time, every 15 minutes (cron `*/15 9-19 * * 1-5`), it calls `GET http://call-journal:3000/api/tickets?withoutEdrpou=true&updatedSince=<7 days ago>` and for each ticket without a code asks the gateway `POST /companies-by-phone` (D-61) by `contact`. It takes **the first company that has a code** (in the order of the gateway response: first the companies of contacts); when there is one company, that one. The code and the name go into the ticket through `PATCH /api/tickets/:id?ifNoEdrpou=true` (`edrpou`, `companyTitle`; D-69): if the operator or the model managed to set a code, the response is 409 and the code does not change. Searches go one at a time, once per second. After that the ticket gets into the spreadsheet with the code.

Rules (D-78):
- A code already set by the model (D-62) or by the operator is not touched: only tickets without a code are selected.
- No company with a code (only a contact or a lead, `edrpou: null`) — nothing is written; the next run tries again while the ticket was updated no more than 7 days ago. After that the ticket stays without a code (visible in the spreadsheet as an empty "Від кого"); there is no notification about this yet.
- A failure of the search or the write for one ticket (the nodes continue) does not stop the rest. While there are no notifications, a gateway failure is not visible: tickets simply stay without a code and are retried after 15 minutes (the "Обрати компанію" node marks such a case with `failed: true`).
- Duplicate companies by phone are not recorded; only duplicates by EDRPOU are reported.
- Executions are not stored (`saveDataSuccessExecution: none`), because they contain phones.

Connections: **Header Auth account CallJournal** and **Header Auth account Uspacy** (as in the other workflows). Import and publishing are as for the journal. **Not verified in n8n:** the file was written from the parameters of `httpRequest` 4.5 and `code` 2 nodes in the existing workflows; after the import, run it by hand (`Execute workflow`) and look at the output of the "Обрати компанію" node.

## Ticket notes -> CRM (`workflows/crm-notes.json`)

On working days from 9:00 to 19:45 Kyiv time, every 15 minutes (cron `*/15 9-19 * * 1-5`): `GET /api/tickets?crmPending=true` (closed tickets without an up-to-date note, D-77) -> the "Готові до запису" node keeps tickets that have an **EDRPOU** (set by the handler above), were closed **no more than 7 days ago** (that is how long we retry) and after the start date (there is no delay after closing, D-82) -> `POST http://uspacy-gateway:3001/notes/sync` (D-80): the gateway finds the cards itself (by phone — the first contact, otherwise a company, otherwise a lead; by EDRPOU — a company) and in each one creates a note or **edits its own** if the ticket was closed again -> `PUT /api/tickets/:id/crm-notes` stores the note ids per card and, when no card failed, the time `syncedAt` (= the `updatedAt` that n8n read; D-77). The note is written in the Uspacy editor markup (D-81): phone, a tab, text — the ticket `summary` unchanged (D-72); the tab is preserved by `white-space: pre-wrap`. Special characters in the text (`<`, `>`, `&`) are escaped, line breaks stay. If the phone does not have 12 digits, the note goes without it.

Rules (D-80):
- A note is not written while the ticket has no EDRPOU.
- Cards not found or the gateway is down — nothing is stored, and the ticket is retried while it is less than 7 days old. A card that failed while another one was written: the notes are stored, the time is not, so the ticket is retried (existing notes are edited, not duplicated).
- A note that is no longer in the card (deleted by hand or deeper than the latest 100) is created anew by the gateway. A note that exists but has no date is not duplicated: the card goes to `failed`.
- A requisite that found no card (for example, the lead is not yet created) keeps the ticket unwritten for a day after closing (notes are edited, not duplicated), then it is marked as written.
- Up to 20 tickets are taken per run, so that a run finishes before the next one (one per second). The phone is sent only if it is 12 digits, otherwise we write by the code.
- Duplicate companies by EDRPOU are returned by the gateway in `duplicates`; notifications from them (Telegram) are not implemented yet, for now only the response.
- Searches go one at a time, once per second; executions are not stored (they contain phones).

**Before publishing**, in the "Готові до запису" node replace `REPLACE_WITH_START_DATE` with the date from which tickets should go to the CRM (for example `2026-12-24T00:00:00.000Z`). While the placeholder is there, nothing is written: this way the first run does not flood client cards with all the existing tickets. Make the first run by hand (`Execute workflow`) on a test ticket and check the card in Uspacy. Connections: **Header Auth account CallJournal** and **Header Auth account Uspacy**. **Not verified in n8n:** the file was written from the node parameters of the existing workflows; the item pairing (`$('Готові до запису').item`) and `batching` are verified by the first run.

## Failure notifications -> Telegram (`workflows/error-to-telegram.json`)

A shared error workflow (D-84): when any workflow fails, a message arrives in Telegram:

```
[support-copilot] Збій у n8n
Workflow «Нотатки звернень → CRM» зупинився на кроці «Записати нотатки»
Помилка: Request failed with status code 502
Виконання: http://…/workflow/…/executions/…
```

(The message text is in Ukrainian: "Failure in n8n", "Workflow ... stopped at step ...", "Error: ...", "Execution: ...".)

The first line contains the service identifier (`SERVICE` at the start of the "Текст сповіщення" node): the bot can be connected to other projects, and you can see at once where a notification comes from. In another project change only this constant. The title, the node and a short error (up to 300 characters); execution data and the stack are not sent, and numbers of 9 or more digits in the error text are replaced with "…" (phones).

**Setup (once):**
1. In Telegram create a bot through @BotFather and save the token; write anything to the bot so that it can answer you. Your chat id: open `https://api.telegram.org/bot<token>/getUpdates` in a browser (show the token to nobody) and take `message.chat.id`.
2. In n8n create a **Telegram account** connection (type Telegram API, the bot token). The token lives only in n8n, not in git.
3. Import `error-to-telegram.json`, choose the connection in the "Сповістити в Telegram" node and replace `REPLACE_WITH_CHAT_ID` with your chat id. This workflow does not need to be published: an error workflow works without it.
4. In **every** workflow: menu **⋯ -> Settings -> Error workflow** -> "Сповіщення про збої → Telegram". Do the same for every new workflow. This setting is not stored in the files: it is bound to the workflow id in your n8n.

**Check:** in a test workflow add an HTTP Request node to a non-existent address, assign this error workflow to it and run it: exactly one message should arrive with the workflow and the node name. An error that n8n "skips" (`onError: continueRegularOutput`) is not seen by this workflow: such failures are visible only in the execution.

## Service monitoring -> Telegram (`workflows/monitor-health.json`)

D-85. Every 5 minutes the workflow asks `GET /health` of `call-journal` (`http://call-journal:3000/health`) and of `uspacy-gateway` (`http://uspacy-gateway:3001/health`), determines the state of each and writes to Telegram **only when the state has changed**:

| State | When |
| --- | --- |
| working | `200` and `status: ok` |
| working with a limitation | `200`, but `whisper: down` (the fallback transcriber) |
| not working | no response within 5 s, or not `200`: the reason from the response (no response, database unavailable, Uspacy unavailable, the gateway needs an action with the Uspacy password) |

Example: `[support-copilot] Сервіс «call-journal» не працює: немає відповіді (14:05)`, and then once `… відновився (14:20)` (the service «call-journal» is not working: no response; ... has recovered). There are no repeated reminders. The first look at a healthy service gives no message. A change of the reason (for example, from "Uspacy unavailable" to "action needed") gives a new message.

The list of addresses is in the "Сервіси" node (once, not in every node); to add a service, add an item there. The previous state is stored in the workflow's static data: it is updated only in scheduled runs when the workflow is **published**, not in a manual "Execute". The **Telegram account** connection and `REPLACE_WITH_CHAT_ID` are as in the error workflow; no key is needed for `/health` (the routes are open).

**Check:** `npm run compose -- stop call-journal` -> within 5 minutes one "not working" message; no new ones for another 15 minutes; `start` -> one "recovered". An unreachable `WHISPER_URL` (if it is enabled) -> one "working with a limitation".

**What it does not see:** services that are running but silently do not process the queue (an unavailable provider), and a switched-off PC with n8n.

## Queue monitoring -> Telegram (`workflows/monitor-queue.json`)

D-86. Every 10 minutes the workflow asks `GET http://call-journal:3000/api/queue` (key `X-API-Key`, connection **Header Auth account CallJournal**, as in the journal) and writes to Telegram **only when something has changed**:

| Event | When | Message |
| --- | --- | --- |
| A call ended with an error | a new `failed` appeared in `attention` (within the last day); all new ones in a run go in one message | the call `id` and a safe reason (`invalid answer`, `llm: …`; long numbers are masked), a hint `GET /api/calls/<id>/events` |
| Calls are stuck | `stale > 0`: over 10 minutes in `transcribing` / `summarizing` (the worker returns them itself) | once "stuck", once "no stuck ones" |
| The queue is standing | there are calls ready to be taken, and the oldest has waited over 30 minutes | once "standing" (count, age), once "being taken again" |
| Key rejected | a 401 response | once, and "accepted again" after the fix |

If `call-journal` does not respond, the workflow stays silent: `monitor-health` reports that; the previous state is kept. The state (which `failed` have already been reported, whether "stuck" and "standing" were sent) lives in the workflow's static data and is updated only in scheduled runs when the workflow is **published**. The **Telegram account** connection and `REPLACE_WITH_CHAT_ID` are as in the other workflows. The 30-minute threshold is the constant `WAIT_ALERT_MIN` in the "Зміни стану" node.

**Check:** disable `OPENAI_API_KEY` (a wrong one) -> a call does not get through `summarizing` and after 3 attempts becomes `failed` -> one message with the `id`; for details see `GET /api/calls/<id>/events`.

**What it does not do:** it does not say which provider is down (`/api/queue` does not split `waiting` by state) and does not see a switched-off PC with n8n.

## Manual ticket edit form (`workflows/edit-ticket.json`)

D-69. A form for correcting a ticket by hand. **Trigger:** an n8n form ("Правка звернення", node "On form submission"), protected by HTTP Basic Auth (connection type `httpBasicAuth`). It is not published in the file (`active: false`); publish it after the import.

| Form field | Meaning |
| --- | --- |
| `id` (required) | the ticket number |
| `edrpou`, `companyTitle`, `summary` | optional; an empty field is not sent |
| `status` | optional dropdown: `IN_PROGRESS`, `TASK_ASSIGNED`, `DONE` |

The "Edit Fields" node builds the request body from the non-empty fields, and the "Виправити звернення" node calls `PATCH http://call-journal:3000/api/tickets/<id>` (connection **Header Auth account CallJournal**). Nothing else is read or written. The workflow settings name an error workflow and set the time zone `Europe/Kyiv`.

**Setup:** import the file, choose the Basic Auth connection in the trigger and **Header Auth account CallJournal** in the HTTP node, then publish. The file needs no `REPLACE_WITH_*` placeholders.

## Office visit booking form (`workflows/n8n-zapys.json`)

A two-step n8n form "Запис на отримання ключів" (booking a visit to receive keys). It is not published in the file (`active: false`). The file does not say what the endpoint behind the URL is: the nodes only send it JSON and read the answer.

1. **Trigger:** the form "Дані клієнта" (customer data): EDRPOU/tax number, company name (required), additional information, contact person, phone (required), payment (dropdown: `лікпей` / `платіжка`), who booked it (defaults to a built-in name when empty).
2. The "Налаштування" node holds the endpoint address and a token (`REPLACE_WITH_ZAPYS_URL`, `REPLACE_WITH_ZAPYS_TOKEN`).
3. "Вільні години" sends `POST` to that address with `{ token, action: "slots" }` and gets the free days and times. "Список годин" turns them into a dropdown; if the token is rejected, the answer is not `ok` or there are no free times, the form ends with a message.
4. "Вибір часу" shows the dropdown. "Записати" sends `{ token, action: "book", date, time, ... }` with the form data.
5. "Результат" reads the answer: `ok` -> a completion message with the date and time; `busy` -> the time was just taken, the form goes back to step 3; anything else -> "no confirmation", the booking is not made.

It reads and writes only through that endpoint; it does not use `call-journal` or other connections. **Setup:** import the file, replace the two placeholders in the "Налаштування" node (values go into `infra/n8n/local.json`, see below), publish.

## `REPLACE_WITH_*` placeholders

The files in `workflows/` never contain the real values. `npm run n8n:export` replaces them with these placeholders from `infra/n8n/local.json`, and `npm run n8n:import` puts them back (see `local.example.json` for the shape of the file).

| Placeholder | Workflow | What to put in |
| --- | --- | --- |
| `REPLACE_WITH_SPREADSHEET_URL` | `journal-to-sheet`, `daily-hours-report` | link to the journal spreadsheet (`https://docs.google.com/spreadsheets/d/<id>/edit`) |
| `REPLACE_WITH_SHARED_SPREADSHEET_URL` | `journal-to-sheet` | link to the shared spreadsheet for technical tickets |
| `REPLACE_WITH_REPORT_SPREADSHEET_URL` | `daily-hours-report` | link to the reporting spreadsheet |
| `REPLACE_WITH_RESPONSIBLE` | `journal-to-sheet` | a surname from the "Відповідальний" (responsible) list of the shared spreadsheet |
| `REPLACE_WITH_CHAT_ID` | `error-to-telegram`, `monitor-health`, `monitor-queue` | the id of your Telegram chat (see "Setup" of the error workflow) |
| `REPLACE_WITH_START_DATE` | `crm-notes` | the date from which tickets go to the CRM, e.g. `2026-12-24T00:00:00+02:00` |
| `REPLACE_WITH_ZAPYS_URL` | `n8n-zapys` | the address of the booking endpoint |
| `REPLACE_WITH_ZAPYS_TOKEN` | `n8n-zapys` | the token that endpoint expects |

## Hours and calls -> reporting spreadsheet (`workflows/daily-hours-report.json`)

On working days at 17:20 Kyiv time (cron `20 17 * * 1-5`) it fills the day rows in the month's sheet of the reporting spreadsheet (the sheet is named by month: "Грудень" (December), etc.).

**Branch 1 — yesterday and today** (the same number of days that `GET /api/stats/daily?from&to` gives, D-70): for each date from 21.12.2026, the row found by the `Дата` column (day number) receives `Виконано дзвінків` (all calls in the Kyiv day), `Закрито технічних зверень` (technical tickets created that day) and `Виписано рахунків` (the gateway's `GET /deals/created-count?date=…`, D-71; 0 stays empty).

**Branch 2 — today only:**
- `Виконано завдань` — the number of rows for today in the "ІНШІ ПОСЛУГИ" (other services) sheet of the journal spreadsheet (0 leaves it empty, an existing value is not overwritten);
- `WH` — if the cell is empty: 8 minus the hours from "ОБЛІК ВІДСУТНОСТІ" (absence log) for today where "Без вирахування" (no deduction) = "Ні" (No). If a value is already there (for example 6 was entered), it stays.

Connections: **Header Auth account CallJournal**, **Header Auth account Uspacy** (`Name` = `x-api-key`, the value is the key of the `n8n:<key>` pair from the gateway's `GATEWAY_KEYS`; this is a different key than `N8N_API_KEY`) and **Google Sheets account**. In the nodes replace `REPLACE_WITH_REPORT_SPREADSHEET_URL` (the reporting spreadsheet) and `REPLACE_WITH_SPREADSHEET_URL` (the journal spreadsheet from which "ІНШІ ПОСЛУГИ" and "ОБЛІК ВІДСУТНОСТІ" are read). The gateway needs `USPACY_OWNER_ID`. Create the new month's sheet in advance as a copy of the previous one.

### How to update a file in git
After changes in n8n: workflow menu -> **Download**; replace the file, removing `meta.instanceId`, the `id` in `credentials`, and the spreadsheet links (`REPLACE_WITH_SPREADSHEET_URL`, `REPLACE_WITH_SHARED_SPREADSHEET_URL`, `REPLACE_WITH_REPORT_SPREADSHEET_URL`, `REPLACE_WITH_RESPONSIBLE`). Execution data (phones) does not get into the file if there is no pinned data (`pinData` must be `{}`).

### Known limitations (further)
- n8n execution data contains phones: in the workflow settings (Settings) saving of successful executions must be turned off; this is not yet set.
- The filter `openedAt >= 2026-12-20T22:00:00Z` (the If node) limits the journal to tickets from 21.12.2026.
