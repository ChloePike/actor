-- Sign-in code sends per hashed IP and per email in a fixed window (auth.startEmailOtp)
CREATE TABLE otp_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  n INTEGER NOT NULL
);
CREATE INDEX otp_limits_window ON otp_limits (window_start);
