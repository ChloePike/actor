-- Notification categories the account switched off, one bit each (packages/domain/src/accounts/notifications.ts).
-- 0 = everything on. Read by the notify job together with the block check, so muted notifications never wake a UserHub.
ALTER TABLE accounts ADD COLUMN notify_off INTEGER NOT NULL DEFAULT 0;

-- Audit log viewer: filter by action (exact, or an area prefix such as "config.") newest first.
CREATE INDEX audit_log_action ON audit_log (action, id DESC);
