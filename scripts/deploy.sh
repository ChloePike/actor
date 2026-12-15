#!/usr/bin/env bash
# Deploy order matters: realtime exports the Durable Objects that api and jobs bind to.
set -euo pipefail
cd "$(dirname "$0")/.."
for app in realtime jobs api web admin; do
  (cd "apps/$app" && cf deploy)
done
