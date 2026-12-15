-- Staff roles finance and config, and the admin console's staff inbox.

-- The role CHECK changes by swapping the column, not by rebuilding the table: D1 cannot turn foreign keys off, and
-- dropping accounts with them on deletes or fails every row that references it. ADD COLUMN checks its CHECK
-- against the existing rows; DROP COLUMN rewrites rows in place. Nothing indexes or triggers on role.
ALTER TABLE accounts ADD COLUMN staff_role TEXT CHECK (staff_role IN ('admin', 'moderator', 'finance', 'config'));
UPDATE accounts SET staff_role = role WHERE role IS NOT NULL;
ALTER TABLE accounts DROP COLUMN role;
ALTER TABLE accounts RENAME COLUMN staff_role TO role;

-- Alerts for staff (cost overruns so far), shown in the console to the roles that hold `area` (STAFF_AREAS in
-- contracts). Also emailed; the inbox keeps them after the mail.
CREATE TABLE staff_notices (
  id          TEXT PRIMARY KEY,
  area        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  data        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX staff_notices_area ON staff_notices (area, id DESC);

-- Unread = notices newer than the staff member's last visit to the inbox.
CREATE TABLE staff_inbox_reads (
  account_id  TEXT PRIMARY KEY,
  read_at     INTEGER NOT NULL
) WITHOUT ROWID;
