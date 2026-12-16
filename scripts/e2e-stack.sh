#!/usr/bin/env bash
# Starts the local stack for the e2e suite in the background, in the order of docs/dev.md, on a fresh or existing
# local state, and makes the admin account the admin specs use (E2E_ADMIN_EMAIL). Used by CI (.github/workflows/ci.yml).
#   scripts/e2e-stack.sh                     logs and process groups in $E2E_LOGS (default .cloudflare/e2e)
#   scripts/e2e-stack.sh stop                stops what it started
# A second stack next to a running one needs other ports and its own dev registry:
#   DEV_PORT_OFFSET=1000 CLOUDFLARE_DEV_REGISTRY_PATH=/tmp/e2e-registry scripts/e2e-stack.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="${E2E_LOGS:-$ROOT/.cloudflare/e2e}"
OFF="${DEV_PORT_OFFSET:-0}"
cd "$ROOT"

if [ "${1:-}" = "stop" ]; then
  [ -f "$LOGS/pids" ] && while read -r pid; do kill -- "-$pid" 2>/dev/null || true; done < "$LOGS/pids"
  rm -f "$LOGS/pids"
  exit 0
fi

mkdir -p "$LOGS"
: > "$LOGS/pids"
for a in api realtime web jobs; do [ -f "apps/$a/.dev.vars" ] || cp "apps/$a/.dev.vars.example" "apps/$a/.dev.vars"; done
if [ "$OFF" != 0 ]; then
  # The api names the web and admin origins (sandbox checkout returns, admin CORS)
  sed -i -e "s#^PUBLIC_ORIGIN=.*#PUBLIC_ORIGIN=http://localhost:$((5173 + OFF))#" -e "s#^ADMIN_ORIGIN=.*#ADMIN_ORIGIN=http://localhost:$((5174 + OFF))#" apps/api/.dev.vars
fi
scripts/migrate.sh --local

wait_port() {
  for _ in $(seq 1 240); do
    curl -s -o /dev/null "http://localhost:$1/" && return 0
    sleep 1
  done
  echo "port $1 did not open; last log lines:" >&2
  tail -n 40 "$LOGS/$2.log" >&2
  exit 1
}

# Each server in its own process group, so stop ends the vite and workerd children too
start() {
  setsid pnpm "dev:$1" > "$LOGS/$1.log" 2>&1 < /dev/null &
  echo $! >> "$LOGS/pids"
  wait_port "$2" "$1"
}
start realtime $((8788 + OFF))
start jobs $((8789 + OFF))
start api $((8787 + OFF))
start web $((5173 + OFF))
start admin $((5174 + OFF))

id="$(E2E_JOBS_LOG="$LOGS/jobs.log" E2E_BASE_URL="http://localhost:$((5173 + OFF))" node --experimental-transform-types --no-warnings e2e/admin-account.ts | tail -n 1)"
apps/api/node_modules/.bin/cf d1 raw 00000000-0000-4000-8000-000000000001 --local --persist-to .cloudflare/state \
  --sql "UPDATE accounts SET role = 'admin' WHERE id = '$id'" > /dev/null
echo "stack up; admin account $id; jobs log $LOGS/jobs.log"
