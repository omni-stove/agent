# @agent/agent

Commands run from the repo root (`make <task>`; list them with `mise tasks`).

## Local setup

1. `cp apps/agent/.env.example apps/agent/.env` and fill in the secrets.
2. `make db-migrate` applies `migrations/` to the local D1 database. Run it again after adding a migration.
3. `make dev`

## Routes

| Route                         | Caller                                                                |
| ----------------------------- | --------------------------------------------------------------------- |
| `GET /`                       | Anyone: the agent's status. 503 lists the unset secrets by name.      |
| `POST /webhooks/slack`        | Slack: the Request URL of both Event Subscriptions and Interactivity. |
| `GET /api/planner/references` | planner.yml: its `agent-api-url` is the Worker's origin + `/api`.     |
| `POST /webhooks/planner`      | planner.yml: its `webhook-url`.                                       |
| `POST /webhooks/results`      | The callers' post-json action: its `url` (issue-worker, CI Gate).     |
| `POST /webhooks/github`       | The `omni-stove-agent` App's Webhook URL.                             |
| `GET /oauth/google/start`     | A user's browser, from the link `connect_google` shows them alone.    |
| `GET /oauth/google/callback`  | Google: the OAuth client's authorized redirect URI.                   |

The Slack app subscribes to the bot events `app_mention` and `message.channels` (plus `message.groups` for
private channels), so that replies in a thread the agent was mentioned in reach it.

## GitHub App

`AGENT_GH_APP_ID` / `AGENT_GH_APP_PRIVATE_KEY` are the `omni-stove-agent` App. It must be installed on every
repo a channel is bound to, and on this repo (channel bindings are changed by pull request), with these
repository permissions: Issues, Contents and Pull requests read and write, and Actions read (the reconciliation
reads runs). Its webhook is set to `POST /webhooks/github` with `GITHUB_WEBHOOK_SECRET` as the secret, and
subscribes to the Issues, Pull request and Workflow run events.

## Notion

`NOTION_TOKEN` is an internal integration's secret. The integration needs the capabilities "Read content"
(「コンテンツを読み取る」), to read pages given as material, and "Insert content" (「コンテンツを挿入」), for
`create_notion_page` to create pages. A page or database is reached only once it is shared with the integration
(its 「接続」 menu); a new page is created under one of those, by the integration, not as the user who asked.

## Google

`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` are a web application OAuth client whose authorized
redirect URI is the Worker's origin + `/oauth/google/callback`. Its Google Cloud project must have the Drive,
Sheets and Slides APIs enabled (Slides is used only to create slides), and its OAuth consent screen must list
these scopes:

- `openid` and `email`: telling which account was linked.
- `https://www.googleapis.com/auth/drive.readonly`: reading Docs, Slides and Drive files given as material.
- `https://www.googleapis.com/auth/spreadsheets.readonly`: reading Sheets given as material.
- `https://www.googleapis.com/auth/drive.file`: `create_google_doc`, `create_google_sheet` and
  `create_google_slides`.

`drive.file` reaches only the files the agent created. A user who linked Google before it was asked for has a
link without it: they can still read, but creating a file fails with a reason that asks them to link again
(「Google と連携して」), which asks for every scope above.

## Generated files

Commit these after regenerating; do not edit them by hand.

| File                        | Source                                                             | Regenerate           |
| --------------------------- | ------------------------------------------------------------------ | -------------------- |
| `worker-configuration.d.ts` | `wrangler.jsonc`                                                   | `make cf-typegen`    |
| `src/planner/types.ts`      | `src/planner/schemas/` (copies of `omni-stove/.github` `schemas/`) | `make planner-types` |
| `src/results/types.ts`      | `src/results/schemas/` (copies of `omni-stove/.github` `schemas/`) | `make result-types`  |

The schemas in `src/planner/schemas/` and `src/results/schemas/` are kept byte-for-byte as in
`omni-stove/.github`, which owns them: replace the files from there rather than editing them, then regenerate.
`src/results/schemas/` was written here first and is copied into `omni-stove/.github` once; until then this
repo's copy is the only one. Their validator is the planner's (`src/planner/validate.ts`), so they may only
use the keywords that validator supports.
