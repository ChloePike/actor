-- Accounts that blocked a viewer, dropped from that viewer's post lists in SQL (graph.excludedAuthors)
CREATE INDEX blocks_target ON blocks (target_id, kind, account_id);
