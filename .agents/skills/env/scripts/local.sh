#!/usr/bin/env bash
# Prepare apps/agent for `make dev`: create .env from .env.example if missing, apply the D1 migrations to the
# local database, and print the name of each key in .env that has no value yet, one per line.
# usage: local.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

env_file=apps/agent/.env
[ -f "$env_file" ] || cp apps/agent/.env.example "$env_file"
make db-migrate >/dev/null

# A value left as in .env.example's placeholders counts as unset.
grep -E '^[A-Z_]+=' "$env_file" | while IFS='=' read -r key value; do
  case "$value" in
    '' | '""' | 'xoxb-...') echo "$key" ;;
  esac
done
