CREATE TABLE IF NOT EXISTS users (
  discord_id   text PRIMARY KEY,
  username     text NOT NULL,
  global_name  text,
  avatar       text,
  token_hash   text UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);

-- One row per user, UTC day, provider and model. The client sends absolute totals, so a re-send
-- overwrites instead of adding.
CREATE TABLE IF NOT EXISTS usage_days (
  user_id     text NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
  day         date NOT NULL,
  provider    text NOT NULL,
  model       text NOT NULL,
  input       bigint NOT NULL DEFAULT 0,
  cache_write bigint NOT NULL DEFAULT 0,
  cache_read  bigint NOT NULL DEFAULT 0,
  output      bigint NOT NULL DEFAULT 0,
  calls       integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day, provider, model)
);
CREATE INDEX IF NOT EXISTS usage_days_day_idx ON usage_days(day);

-- v0.2+ clients: one row per user, computer, UTC day, provider and model. Each computer sends its
-- absolute totals, which can raise a row but never lower it, so deleted local logs don't shrink a
-- score. Rankings add up a user's computers, and for each day, provider and model use the larger of
-- that sum and usage_days, so totals sent by older clients still count without double counting.
CREATE TABLE IF NOT EXISTS device_days (
  user_id     text NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
  device_id   text NOT NULL,
  day         date NOT NULL,
  provider    text NOT NULL,
  model       text NOT NULL,
  input       bigint NOT NULL DEFAULT 0,
  cache_write bigint NOT NULL DEFAULT 0,
  cache_read  bigint NOT NULL DEFAULT 0,
  output      bigint NOT NULL DEFAULT 0,
  calls       integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, device_id, day, provider, model)
);
CREATE INDEX IF NOT EXISTS device_days_day_idx ON device_days(day);

-- Hands an API token to the local script after it signs in with Discord. Rows live a few minutes.
CREATE TABLE IF NOT EXISTS link_codes (
  code       text PRIMARY KEY,
  token      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
