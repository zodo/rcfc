-- The words API's keys (worker/api.ts): one per account, made by the app
-- (Words → Your AI) and replaced there; the key stands for the sync code.
CREATE TABLE api_keys (
  user_code   TEXT PRIMARY KEY,
  api_key     TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL
);
