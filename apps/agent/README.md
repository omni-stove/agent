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
