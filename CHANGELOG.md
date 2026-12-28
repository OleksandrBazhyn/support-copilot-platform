# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-24

The first release. A phone call from the telephony provider becomes a support ticket with a note, reporting sheets and a CRM record, with no manual work.

### Added

- **Calls.** Webhook from the telephony provider, a processing queue with retries, transcription through the CRM gateway (a local Whisper container as a fallback), and an LLM step that produces a ticket with the essence, status, type, products and company. Several calls from one client are collected into one ticket.
- **`uspacy-gateway`.** One CRM session shared by every consumer, one API key per consumer. Transcription, companies by phone, CRM records, notes and deals.
- **n8n workflows.** The tickets journal and a shared sheet, a daily hours report, binding a tax code to tickets, CRM notes written into client cards, a form to edit a ticket and a form to book an office visit.
- **Monitoring.** `/health` of both services, the queue state (`failed`, stuck, queue standing) and failure notifications from n8n to Telegram. An event log of every call (`GET /api/calls/:id/events`, `GET /api/queue`) and rotation of container logs.
- **Ticket context for AI.** `GET /api/tickets/:id/context` and the `ticket-context` workflow return a ticket with all its calls, summaries and transcripts. The phone is masked unless `phone=full` is asked for.
- **Database backups.** On shutdown, before a migration, and daily at 03:30 (Kyiv time); the number of copies per kind is limited by `BACKUP_KEEP`.
- **n8n workflows in git.** `npm run n8n:export` and `npm run n8n:import` sanitize and restore the workflows; `npm run n8n:check` runs in CI and fails if a workflow holds a real link, chat id, phone, email or token.
- **Documentation.** Architecture overview and a decision log (`docs/architecture.md`, `docs/decisions.md`).

### Known limitations

- Manual edits of a ticket (`PATCH`) are not protected: the next call of the same ticket may overwrite them.
- Database backups and the `n8n-data` volume are on the same disk as the data.
- After a long LLM outage, the accumulated calls can delay new transcriptions.
- There is deliberately no UI. Calls in the `failed` status are not retried automatically.

### Upgrading

`git pull`, then `npm run compose -- up -d --build call-journal cloudflared uspacy-gateway`. Migrations are applied on start, after a backup of the database. For n8n: `npm run n8n:import` (values come from `infra/n8n/local.json`; the connections are created by hand).
