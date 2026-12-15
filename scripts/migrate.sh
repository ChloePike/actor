#!/usr/bin/env bash
# Apply D1 migrations.
#   scripts/migrate.sh           remote databases, resolved by name to their IDs
#   scripts/migrate.sh --local   the shared local state used by `pnpm dev:*` (<repo>/.cloudflare/state)
# `cf d1 migrations apply` only accepts database IDs, also with --local; local IDs are fixed in infra/dev.ts.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/packages/db"
CF="$ROOT/apps/api/node_modules/.bin/cf"
LOCAL_FLAG="${1:-}"

id_of() {
  "$CF" d1 list --name "$1" --fields uuid --fields name | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const rows = JSON.parse(s); const list = Array.isArray(rows) ? rows : rows.result ?? [];
      const hit = list.find((r) => r.name === process.argv[1]); if (!hit) process.exit(1); console.log(hit.uuid);
    });' "$1"
}

local_id_of() {
  node --experimental-strip-types --no-warnings -e '
    import("'"$ROOT"'/infra/dev.ts").then(({ LOCAL_D1_IDS }) => {
      const id = LOCAL_D1_IDS[process.argv[1]]; if (!id) process.exit(1); console.log(id);
    });' "$1"
}

for pair in core:sp-core content:sp-content commerce:sp-commerce; do
  dir="${pair%%:*}"; name="${pair##*:}"
  if [ "$LOCAL_FLAG" = "--local" ]; then
    "$CF" d1 migrations apply "$(local_id_of "$name")" --dir "migrations/$dir" --local --persist-to "$ROOT/.cloudflare/state"
  else
    "$CF" d1 migrations apply "$(id_of "$name")" --dir "migrations/$dir"
  fi
done
