-- Accounts whose server copy was deleted from Settings ("Online" slider, Delete them):
-- their events are gone, and push / pull / the connector answer 410 from then on,
-- so a phone still using the code stops syncing instead of filling it up again.
CREATE TABLE closed_codes (
  user_code  TEXT PRIMARY KEY,
  closed_at  INTEGER NOT NULL
);
