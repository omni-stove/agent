# @agent/agent

Commands run from the repo root (`make <task>`; list them with `mise tasks`).

## Local setup

1. `cp apps/agent/.env.example apps/agent/.env` and fill in the secrets.
2. `make db-migrate` applies `migrations/` to the local D1 database. Run it again after adding a migration.
3. `make dev`

## GitHub App

`AGENT_GH_APP_ID` / `AGENT_GH_APP_PRIVATE_KEY` are the `omni-stove-agent` App. It must be installed on every
repo a channel is bound to, and on this repo (channel bindings are changed by pull request), with these
repository permissions: Issues, Contents and Pull requests read and write.

## Generated files

Commit these after regenerating; do not edit them by hand.

| File                        | Source                                                             | Regenerate           |
| --------------------------- | ------------------------------------------------------------------ | -------------------- |
| `worker-configuration.d.ts` | `wrangler.jsonc`                                                   | `make cf-typegen`    |
| `src/planner/types.ts`      | `src/planner/schemas/` (copies of `omni-stove/.github` `schemas/`) | `make planner-types` |

The schemas in `src/planner/schemas/` are kept byte-for-byte as in `omni-stove/.github`, which owns them:
replace the files from there rather than editing them, then regenerate.
