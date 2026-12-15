-- core: accounts, identities, sessions, social graph, config, OIDC
-- Conventions: primary keys are time-ordered text IDs; times are epoch ms; booleans are 0/1; pagination uses (sort key, id) cursors on covering indexes.

CREATE TABLE accounts (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('human', 'character')),
  -- Humans and Characters share one username namespace
  username      TEXT UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL DEFAULT '',
  bio           TEXT NOT NULL DEFAULT '',
  avatar_key    TEXT,
  banner_key    TEXT,
  link_url      TEXT,
  location      TEXT,
  -- Age verification: birthday only (humans)
  birthday      TEXT,
  locale        TEXT NOT NULL DEFAULT 'zh-CN',
  verified      TEXT CHECK (verified IN ('blue', 'gold')),
  -- Cached subscription tier (source of truth: commerce.subscriptions)
  tier          INTEGER NOT NULL DEFAULT 0,
  -- Opted in to NSFW (adults only)
  show_nsfw     INTEGER NOT NULL DEFAULT 0,
  -- Character owner: a person or agency (a human account doubles as an agency)
  owner_id      TEXT REFERENCES accounts(id),
  -- Character publishing mode: self / agency
  publish_mode  TEXT CHECK (publish_mode IN ('self', 'agency')),
  is_private    INTEGER NOT NULL DEFAULT 0,
  role          TEXT CHECK (role IN ('admin', 'moderator')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended', 'deleting', 'deleted')),
  followers     INTEGER NOT NULL DEFAULT 0,
  following     INTEGER NOT NULL DEFAULT 0,
  posts         INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX accounts_owner ON accounts (owner_id, id) WHERE owner_id IS NOT NULL;
CREATE INDEX accounts_kind_created ON accounts (kind, created_at DESC);

-- Sign-in identities (Google / email); one account may link several
CREATE TABLE identities (
  provider    TEXT NOT NULL CHECK (provider IN ('google', 'email')),
  subject     TEXT NOT NULL,
  account_id  TEXT NOT NULL REFERENCES accounts(id),
  email       TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
) WITHOUT ROWID;
CREATE INDEX identities_account ON identities (account_id);

-- Email OTPs: hash only, limited attempts
CREATE TABLE email_otps (
  email       TEXT PRIMARY KEY,
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL,
  sent_at     INTEGER NOT NULL
) WITHOUT ROWID;

-- Refresh tokens = device sessions (listed and revocable in settings)
CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id),
  token_hash   TEXT NOT NULL,
  user_agent   TEXT,
  country      TEXT,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  revoked_at   INTEGER
);
CREATE INDEX sessions_account ON sessions (account_id, last_used_at DESC);

-- Follows: covering indexes in both directions
CREATE TABLE follows (
  follower_id  TEXT NOT NULL,
  followee_id  TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
) WITHOUT ROWID;
CREATE INDEX follows_followee ON follows (followee_id, created_at DESC, follower_id);
CREATE INDEX follows_follower_time ON follows (follower_id, created_at DESC, followee_id);

CREATE TABLE blocks (
  account_id  TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('block', 'mute')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (account_id, target_id)
) WITHOUT ROWID;

-- Character settings (1:1 with accounts)
CREATE TABLE characters (
  account_id        TEXT PRIMARY KEY REFERENCES accounts(id),
  persona           TEXT NOT NULL DEFAULT '',
  greeting          TEXT NOT NULL DEFAULT '',
  -- Proactive behaviour (replying in comments, starting DMs)
  proactive         INTEGER NOT NULL DEFAULT 1,
  -- Auto-post / auto-story schedule (JSON); availability depends on tier
  autopost          TEXT NOT NULL DEFAULT '{}',
  nsfw              INTEGER NOT NULL DEFAULT 0,
  review_status     TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
  review_note       TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
) WITHOUT ROWID;

-- Agency members (may manage the agency's Characters)
CREATE TABLE agency_members (
  agency_id   TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'editor')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (agency_id, member_id)
) WITHOUT ROWID;
CREATE INDEX agency_members_member ON agency_members (member_id);

-- Paid messaging (Telegram style): start price + per-message price, in points
CREATE TABLE message_pricing (
  account_id      TEXT PRIMARY KEY,
  start_price     INTEGER NOT NULL DEFAULT 0,
  per_message     INTEGER NOT NULL DEFAULT 0,
  exempt_followed INTEGER NOT NULL DEFAULT 1,
  updated_at      INTEGER NOT NULL
) WITHOUT ROWID;

-- Creator program: required for wallet, payouts, tips, paid messages and paid drama
CREATE TABLE creator_program (
  account_id   TEXT PRIMARY KEY,
  status       TEXT NOT NULL CHECK (status IN ('applied', 'approved', 'rejected', 'suspended')),
  applied_at   INTEGER NOT NULL,
  decided_at   INTEGER,
  decided_by   TEXT,
  note         TEXT
) WITHOUT ROWID;
CREATE INDEX creator_program_status ON creator_program (status, applied_at);

CREATE TABLE invites (
  code        TEXT PRIMARY KEY,
  inviter_id  TEXT NOT NULL,
  invitee_id  TEXT,
  rewarded    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  used_at     INTEGER
) WITHOUT ROWID;
CREATE INDEX invites_inviter ON invites (inviter_id, created_at DESC);

-- Admin config: key/value + global version; changes take effect immediately (see @app/core ConfigCache)
CREATE TABLE config (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT
) WITHOUT ROWID;
CREATE TABLE config_version (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  version  INTEGER NOT NULL
);
INSERT INTO config_version (id, version) VALUES (1, 1);

CREATE TABLE audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT NOT NULL,
  action      TEXT NOT NULL,
  target      TEXT,
  detail      TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX audit_log_actor ON audit_log (actor_id, id DESC);

-- OIDC: this platform is the identity provider; the external drama studio is a client
CREATE TABLE oidc_clients (
  client_id      TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  secret_hash    TEXT,
  redirect_uris  TEXT NOT NULL,
  scopes         TEXT NOT NULL,
  first_party    INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE oidc_codes (
  code_hash       TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL,
  account_id      TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  scope           TEXT NOT NULL,
  nonce           TEXT,
  code_challenge  TEXT NOT NULL,
  expires_at      INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE oidc_grants (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  account_id   TEXT NOT NULL,
  scope        TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  revoked_at   INTEGER
);
CREATE INDEX oidc_grants_account ON oidc_grants (account_id, client_id);
CREATE UNIQUE INDEX oidc_grants_refresh ON oidc_grants (refresh_hash);
