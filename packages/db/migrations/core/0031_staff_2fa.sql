-- Staff two-factor sign-in for the admin console: an authenticator app (TOTP) and passkeys (WebAuthn), plus one-time
-- recovery codes. TOTP secrets are sealed with a key derived from the STAFF_2FA_KEY secret; recovery codes are kept
-- as keyed hashes. A TOTP row with enabled_at NULL was shown to the staff member but not yet confirmed with a code.
CREATE TABLE staff_factors (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('totp', 'passkey')),
  name          TEXT,
  secret        TEXT,
  -- Last accepted 30 s step: a code works once, and never one older than the last used
  last_step     INTEGER,
  credential_id TEXT,
  public_key    TEXT,
  alg           INTEGER,
  sign_count    INTEGER NOT NULL DEFAULT 0,
  enabled_at    INTEGER,
  last_used_at  INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX staff_factors_account ON staff_factors (account_id);
CREATE UNIQUE INDEX staff_factors_credential ON staff_factors (credential_id) WHERE credential_id IS NOT NULL;

CREATE TABLE staff_recovery_codes (
  account_id TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  used_at    INTEGER,
  PRIMARY KEY (account_id, code_hash)
) WITHOUT ROWID;

-- WebAuthn challenges, deleted when used; expired ones are swept whenever a new one is issued
CREATE TABLE staff_webauthn_challenges (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  purpose    TEXT NOT NULL CHECK (purpose IN ('register', 'authenticate')),
  challenge  TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 0: app session, whose access tokens carry no staff role; 1: console session signed in with the email code alone;
-- 2: console session that passed a second factor. A level 1 session stops refreshing once staff.require_2fa is on.
-- Console sessions issued before this migration are 0 and must sign in again.
ALTER TABLE sessions ADD COLUMN staff INTEGER NOT NULL DEFAULT 0;
