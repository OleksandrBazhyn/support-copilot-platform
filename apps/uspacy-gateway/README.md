# uspacy-gateway

A gateway to Uspacy: a single session with the gateway's account, shared by all
consumers (`call-journal`, n8n, scripts). Consumers never see the Uspacy token;
each one has its own key.

- decisions (including the response contract): D-47, D-48, D-49, D-61, D-74
- Uspacy client: [packages/uspacy-client](../../packages/uspacy-client)

All commands below are run **from the repository root**.

## What exists now

- `POST /transcribe`: transcription from a recording link (the host must be on the allow list).
- `POST /companies-by-phone`: the client's companies by phone (D-61). Body `{ "phone": "380000000001" }` (12 digits; the phone only in the body, not in the URL). Response `{ "companies": [{ "title": "...", "edrpou": "12345678" | null }], "source": "contact" | "company" | "lead" | "none" }`: first the companies of contacts (with EDRPOU), otherwise companies from the search (`source: company`, up to 5; EDRPOU from the company card, D-65) or companies linked to the first lead (`source: lead`, up to 5; EDRPOU from the company card, D-83); only when there are none, the company name from the lead's field (`edrpou: null`). `edrpou` is only a code of 8, 10 or 12 digits: the gateway cleans up the Uspacy text field and discards the rest (D-64).
- `GET /deals/created-count?date=YYYY-MM-DD`: how many deals were created on a Kyiv day whose responsible user is the user `USPACY_OWNER_ID` (D-71). Response `{ "date": "2026-12-22", "count": 3 }`; Uspacy is asked only for the count (`meta.total`), the gateway does not read deals or clients. A different date, a time, or an extra parameter gives `400 bad_request`.
- CRM records (D-74): `POST /entities/:kind`, `GET|PATCH|DELETE /entities/:kind/:id` (`kind` — `companies`, `contacts`, `leads`, `deals`); `GET /entities/companies/:id/deals`, `GET /entities/contacts/:id/leads`. Phones in the body as `["380000000001"]`, EDRPOU as `edrpou`; an extra field is `400`.
- Search (POST, data only in the body): `POST /search/companies {"edrpou": "12345678"}`, `POST /search/contacts {"phone": "380000000001"}` or `{"email": "…"}`.
- Notes on a card: `POST /notes {entity, entity_id, message}`, `GET /notes?entity=&entity_id=`, `PATCH /notes/:id`, `DELETE /notes/:id`.
- A note by requisites (D-76): `POST /notes/by-requisites {"edrpou"?, "phone"?, "message"}` writes a note to **every** card found: by phone — the first contact, otherwise the first company, otherwise the first lead; by EDRPOU — the first (most recent) company with exactly this code. If it is the same card, there is one note. Response: `{"result":"written"|"not_found","notes":[{"target":{"entity","id","by"},"note_id"}],"failed":[{"entity","id","by"}],"missing":["phone"|"edrpou"],"duplicates"?:{"edrpou","companies":[{"id","title"}]}}`. `missing` — requisites that found no card (the other requisite still writes); `duplicates` is present only when more than one company has this code. `POST /notes/resolve` names the cards (`targets`) and writes nothing. `failed` — cards where the write failed while another card got its note (the response is then 200, so that a retry does not write the first note a second time; re-write only these cards through `POST /notes`). When no write succeeded, the Uspacy error is returned as is (503/502). `written` with a non-empty `missing` is not full success: n8n must check this.
- A ticket note: `POST /notes/sync {"edrpou"?, "phone"?, "message", "existing"?: [{"entity", "entity_id", "note_id"}]}` (D-80) — the same cards as in `by-requisites`, but in a card where the ticket already has a note (`existing`) the note is **edited** (the old date is taken from the card), otherwise it is created; if the old one is no longer in the card (deleted, or deeper than the latest 100), a new one is created. Response `{"result":"written"|"not_found","notes":[{"target","note_id","action":"created"|"updated"}],"failed":[…],"missing":[…],"duplicates"?}`; `failed` and the error when none succeeded work as in `by-requisites`. A failed edit never becomes a second note. `GET /notes` also returns the `date` (Unix seconds) of each note.
- Deal products and documents: `GET /products`, `GET|POST /deals/:id/products` (price in kopiykas), `GET /documents/templates?funnel_id=`, `POST /documents {deal_id, template_id}`, `GET /documents/:id/files`, `DELETE /documents/:id`.
- Dictionaries: `GET /funnels/deals|leads`, `GET /requisites`, `GET /users`.
- `GET /health`: whether Uspacy responds to the gateway; no key needed.

Everything else is protected by the consumer's key (the `x-api-key` header). The
codes and the shape of the responses are described in D-49; a detailed
description of the routes will appear together with Swagger.

## Setup

```bash
cp apps/uspacy-gateway/.env.example apps/uspacy-gateway/.env
```

Fill in `.env`, every variable is described in [.env.example](.env.example).
`USPACY_OWNER_ID` is the numeric id of your user in Uspacy (the one used in the
"responsible" filter of the deals list). Consumer keys can be generated like this:

```bash
echo "GATEWAY_KEYS=call-journal:$(openssl rand -hex 32),n8n:$(openssl rand -hex 32)"
```

Without the right variables the gateway does not start and names the missing
ones. The `.env` file is not committed to git.

## Running

```bash
npm run compose -- up -d --build uspacy-gateway
curl -i http://127.0.0.1:3001/health   # 200 {"status":"ok"}
```

The port is open only to this PC (`127.0.0.1:3001`), and `call-journal` in the
compose network sees the gateway as `http://uspacy-gateway:3001`. Without Docker:
`npm run start:dev:gateway`.

Log: `npm run compose -- logs -f uspacy-gateway`. Stop:
`npm run compose -- stop uspacy-gateway` (if a transcription is running, it waits
for it to finish, up to 13 minutes).

A new consumer: add a `name:key` pair to `GATEWAY_KEYS` and recreate the
container: `npm run compose -- up -d --force-recreate uspacy-gateway`. To revoke
a key: remove the pair and recreate the container.

## Tests

```bash
npm test
npm run test:e2e
npm run lint
npm run build
```

E2E tests run against a fake Uspacy (`test/support/fake-uspacy.ts`): there are no
real requests, credentials or writes to them.
