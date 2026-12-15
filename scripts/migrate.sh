#!/usr/bin/env bash
# Apply D1 migrations. Use --local to apply them to the local simulation used by `cf dev`.
set -euo pipefail
cd "$(dirname "$0")/../packages/db"
LOCAL_FLAG="${1:-}"

id_of() {
  cf d1 list --name "$1" --fields uuid --fields name | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const rows = JSON.parse(s); const list = Array.isArray(rows) ? rows : rows.result ?? [];
      const hit = list.find((r) => r.name === process.argv[1]); if (!hit) process.exit(1); console.log(hit.uuid);
    });' "$1"
}

for pair in core:sp-core content:sp-content commerce:sp-commerce; do
  dir="${pair%%:*}"; name="${pair##*:}"
  if [ "$LOCAL_FLAG" = "--local" ]; then
    cf d1 migrations apply "$name" --dir "migrations/$dir" --local
  else
    cf d1 migrations apply "$(id_of "$name")" --dir "migrations/$dir"
  fi
done
