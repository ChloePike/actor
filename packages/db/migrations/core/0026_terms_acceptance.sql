-- The terms version each account accepted at sign-up (TERMS_VERSION in packages/i18n/src/legal). Later versions
-- apply on continued use after notice in the app, so nobody is asked again. NULL: accounts from before this migration.
ALTER TABLE accounts ADD COLUMN terms_version TEXT;
ALTER TABLE accounts ADD COLUMN terms_accepted_at INTEGER;
