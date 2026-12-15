-- Audit entries of one target (the account panel's "view audit log")
CREATE INDEX audit_log_target ON audit_log (target, id DESC);
