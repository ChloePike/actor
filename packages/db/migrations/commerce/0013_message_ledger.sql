-- Admin paid message ledger: the payees' earn rows of paid messages, newest first, across accounts
CREATE INDEX points_ledger_message ON points_ledger (id DESC) WHERE reason = 'message_received';
