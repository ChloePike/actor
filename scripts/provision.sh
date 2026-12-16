#!/usr/bin/env bash
# One-time resource creation in YOUR Cloudflare account. Run it yourself after `cf auth login`.
# D1 databases are created with read replication enabled (replicas are free; reads use the Sessions API).
set -euo pipefail

LOCATION="${PRIMARY_LOCATION:-apac}"   # wnam | enam | weur | eeur | apac | oc

for db in sp-core sp-content sp-commerce; do
  cf d1 create --name "$db" --primary-location-hint "$LOCATION" --read-replication-mode auto
done

cf r2 buckets create --name sp-media --location-hint "$LOCATION"
# Private: never attach a custom domain or enable r2.dev on it (episodes are served by the web Worker).
cf r2 buckets create --name sp-episodes --location-hint "$LOCATION"
# Account data exports expire after EXPORT_RETENTION_DAYS (packages/core/src/playback.ts: 7 days = 604800 s), after
# which the API stops issuing download links. `replace` overwrites every rule, so R2's default multipart abort is kept.
cf r2 buckets lifecycle replace sp-episodes --force --rules '[
  {"id": "expire-exports", "enabled": true, "conditions": {"prefix": "exports/"},
   "deleteObjectsTransition": {"condition": {"type": "Age", "maxAge": 604800}}},
  {"id": "abort-multipart", "enabled": true, "conditions": {"prefix": ""},
   "abortMultipartUploadsTransition": {"condition": {"type": "Age", "maxAge": 604800}}}
]'
# Public snapshots (signed-out lists, post pages, profiles). Put the id it prints in PUBLIC_CACHE_KV_ID before deploying.
cf kv namespaces create --title sp-public-cache
cf queues create --queue-name sp-jobs
cf queues create --queue-name sp-jobs-dlq
# Character memory vectors (bge-m3: 1024 dimensions); recall filters on the person and the scope
cf vectorize create --name sp-memory --index-config-dimensions 1024 --index-config-metric cosine
for p in user scope; do cf vectorize metadata-indexes create sp-memory --property-name "$p" --index-type string; done
# Recommendation vectors (bge-m3, 1024 dims). Metadata indexes must exist before vectors are inserted.
cf vectorize create --name sp-content-vectors --index-config-dimensions 1024 --index-config-metric cosine
cf vectorize metadata-indexes create sp-content-vectors --property-name kind --index-type string
cf vectorize metadata-indexes create sp-content-vectors --property-name nsfw --index-type boolean
cf vectorize metadata-indexes create sp-content-vectors --property-name created_at --index-type number
cf vectorize metadata-indexes create sp-content-vectors --property-name lang --index-type string

echo
echo "Next: run scripts/migrate.sh, then set secrets (see README)."
