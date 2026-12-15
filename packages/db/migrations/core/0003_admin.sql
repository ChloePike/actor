-- Admin console: disabling OIDC clients, account lookup by email and by status
ALTER TABLE oidc_clients ADD COLUMN disabled_at INTEGER;
CREATE INDEX identities_email ON identities (email) WHERE email IS NOT NULL;
CREATE INDEX accounts_status ON accounts (status, id DESC);
