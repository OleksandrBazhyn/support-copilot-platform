# Contributing

How to work in this repository. It is an npm-workspaces monorepo:
`apps/call-journal`, `apps/uspacy-gateway`, `packages/uspacy-client`, and `infra/`
(docker compose and n8n workflows). Per-component setup lives in each README.

## Branches

Branch from `main` and use a prefix that says what the change is:

- `feat/<id>-<short-name>` — new behaviour, for example `feat/tel-4-1-llm-provider`
- `fix/` — a bug fix
- `docs/` — documentation only
- `chore/` — tooling, dependencies, housekeeping
- `test/` — tests only
- `refactor/` — a change that does not alter behaviour

If a task depends on an unmerged one, branch from that branch and open the pull
request against it. Independent tasks can go in parallel. Nothing is pushed to
`main` directly: it changes only by merging a pull request.

## Commits

- Write the subject in English, in the imperative mood, as the existing history
  does (for example, `Add retry limit to the transcription queue`).
- Do not add AI co-author trailers, `Generated with` lines or `Claude-Session:`
  lines. The `commit-msg` hook (`.husky/commit-msg`) rejects such commits.
- The `pre-commit` hook runs `lint-staged` (prettier and oxlint on the staged
  TypeScript and JSON files of the two apps).

## Pull requests

- One subtask, one branch, one pull request, small enough to read in 10-15
  minutes.
- Fill in the template in `.github/pull_request_template.md`: summary, what
  changed and why, acceptance, decisions made while working, how it was checked,
  review notes, questions for the reviewer, and what is out of scope.
- Do not weaken or skip tests (no `skip` or `only` left behind). Add a failing
  test first for a bug or for new behaviour.

## Checks before you push

Run these from the repository root:

```bash
npm run lint
npm test
npm run test:e2e
npm run build
```

For changes to n8n workflows or to `infra/n8n/` also run:

```bash
npm run n8n:check
```

CI (`.github/workflows/ci.yml`) runs `n8n:check`, `lint`, `test` and `build` on
every pull request.

## Secrets and personal data

Never commit secrets or real personal data: `.env` files, the `data/` folder,
databases, tokens, passwords, real phone numbers, transcripts, call recordings or
links to recordings (a link is itself a secret). Tests and examples use made-up
fixtures such as `380000000001`.

## n8n workflows

Workflows live in the `n8n-data` volume of the running n8n and reach git only
through the sync script, never by hand-copying files.

```bash
npm run n8n:export                 # n8n -> infra/n8n/workflows/*.json (sanitized)
npm run n8n:import                 # infra/n8n/workflows/*.json -> n8n
npm run n8n:import -- --dry-run    # only list placeholders that have no value
```

Before the first use, copy `infra/n8n/local.example.json` to
`infra/n8n/local.json` (it is git-ignored) and fill in the real values.

What the export sanitizes:

- removes `instanceId`, dates, versions, owners, pinned data and connection `id`
  values (the connection name stays);
- replaces the real values from `local.json` (spreadsheet links, the Telegram
  chat id, the responsible person's name, the CRM start date) with
  `REPLACE_WITH_…` placeholders;
- keeps the workflow `id` and the `active` flag, so that an import updates the
  workflow instead of duplicating it and publishes it again;
- refuses to write anything if a file still contains something that looks like a
  spreadsheet link, a Telegram chat, a phone, an email or a token that is not in
  `local.json`; it names the workflow and the place, never the value.

The import substitutes the values from `local.json` back, imports the files and
publishes the workflows that were published. `npm run n8n:check` repeats the
sensitive-data checks in CI and verifies that `infra/n8n/local.json` is not in
git. The export commits nothing: review `git diff` and open a pull request as
usual. Details are in [infra/n8n/README.md](infra/n8n/README.md).

## Destructive actions

Do not force-push, rewrite published history, or run destructive commands
(`git reset --hard`, `git clean`, deleting branches, removing Docker volumes or
databases) without an explicit decision by the maintainer.
