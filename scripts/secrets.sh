#!/usr/bin/env bash
# Prompts for each secret and stores it on the Workers that need it. Values never touch the repo.
set -euo pipefail

put() { # worker name
  local worker="$1" name="$2"
  read -r -s -p "$name for $worker: " value; echo
  cf workers secrets update "$name" --worker "$worker" --text "$value" --type secret_text
}

TOKEN_SECRET="$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64url"))')"
for w in sp-api sp-realtime; do cf workers secrets update TOKEN_SECRET --worker "$w" --text "$TOKEN_SECRET" --type secret_text; done

# Episode playback tokens: signed by the API, checked by the web Worker.
PLAYBACK_SECRET="$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64url"))')"
for w in sp-api sp-web; do cf workers secrets update PLAYBACK_SECRET --worker "$w" --text "$PLAYBACK_SECRET" --type secret_text; done

# Staff two-factor sign-in: seals authenticator-app secrets and keys recovery-code hashes. Replacing it later voids
# every enrolled authenticator app (staff then sign in with a passkey or a recovery code, or an admin resets them).
cf workers secrets update STAFF_2FA_KEY --worker sp-api --text "$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64url"))')" --type secret_text

for name in GOOGLE_CLIENT_SECRET TURNSTILE_SECRET; do put sp-api "$name"; done
# Jobs needs the payment key too: it sends approved payouts to the provider.
for name in R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY PAYMENT_API_KEY PAYMENT_WEBHOOK_SECRET; do
  read -r -s -p "$name: " value; echo
  for w in sp-api sp-jobs; do cf workers secrets update "$name" --worker "$w" --text "$value" --type secret_text; done
done

# Key of the OpenAI-compatible model endpoint set in admin config `ai.openai` (optional; Workers AI needs none).
# The api Worker needs it for the composer's copywriting help.
read -r -s -p "LLM_API_KEY: " value; echo
for w in sp-api sp-jobs; do cf workers secrets update LLM_API_KEY --worker "$w" --text "$value" --type secret_text; done

# OIDC signing key (ES256) for the identity provider.
OIDC_JWK="$(node scripts/gen-oidc-key.mjs)"
cf workers secrets update OIDC_PRIVATE_JWK --worker sp-api --text "$OIDC_JWK" --type secret_text

# Web Push private key (base64url, from `npx web-push generate-vapid-keys`); its public key is VAPID_PUBLIC_KEY at deploy.
put sp-jobs VAPID_PRIVATE_KEY
