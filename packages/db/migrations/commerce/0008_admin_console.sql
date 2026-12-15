-- Admin console: dashboard revenue by day, subscription records by status.
CREATE INDEX orders_paid ON orders (paid_at) WHERE paid_at IS NOT NULL;
CREATE INDEX subscriptions_list ON subscriptions (status, id DESC);
