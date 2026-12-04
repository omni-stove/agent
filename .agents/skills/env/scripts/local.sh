#!/usr/bin/env bash
# Prepare apps/agent for `make dev`: create .env from .env.example if missing, apply the D1 migrations to the
# local database, and print the name of each key in .env that has no value yet, one per line. The keys of Teams
# and Discord are printed only for a platform some of whose keys are set, as either platform may be left out.
# usage: local.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

env_file=apps/agent/.env
[ -f "$env_file" ] || cp apps/agent/.env.example "$env_file"
make db-migrate >/dev/null

# Each entry holds the keys one optional platform needs, all of them or none.
platform_keys=(
  "TEAMS_APP_ID TEAMS_APP_PASSWORD TEAMS_APP_TENANT_ID"
  "DISCORD_BOT_TOKEN DISCORD_PUBLIC_KEY DISCORD_APPLICATION_ID DISCORD_GUILD_ID"
)
# Keys of those platforms that have a default, so that leaving them unset is never a mistake.
platform_optional_keys="TEAMS_SERVICE_URL TEAMS_ADMINS DISCORD_ALLOWED_ROLES DISCORD_ADMIN_ROLES"

present_keys=$(grep -E '^[A-Z_]+=' "$env_file" | cut -d= -f1)
# A value left as in .env.example's placeholders counts as unset.
unset_keys=$(grep -E '^[A-Z_]+=' "$env_file" | while IFS='=' read -r key value; do
  case "$value" in
    '' | '""' | 'xoxb-...') echo "$key" ;;
  esac
done)

listed() {
  printf '%s\n' "$2" | grep -qxF -- "$1"
}

is_set() {
  listed "$1" "$present_keys" && ! listed "$1" "$unset_keys"
}

platform_all=" $platform_optional_keys ${platform_keys[*]} "
for key in $unset_keys; do
  case "$platform_all" in
    *" $key "*) ;;
    *) echo "$key" ;;
  esac
done

for keys in "${platform_keys[@]}"; do
  partly_set=false
  for key in $keys; do
    if is_set "$key"; then
      partly_set=true
    fi
  done
  if [ "$partly_set" = true ]; then
    for key in $keys; do
      is_set "$key" || echo "$key"
    done
  fi
done
