-- Heat pool runs read a month's rate limits, suspensions and takedowns across all accounts (people restricted then
-- earn no one heat; creators with a strike in the month get no share).
CREATE INDEX account_penalties_window ON account_penalties (created_at) WHERE kind IN ('restrict', 'suspend', 'takedown') AND reversed_at IS NULL;
