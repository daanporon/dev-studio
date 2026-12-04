-- 0074-observed-linear.sql — linear-watch U1: the open Linear tickets assigned to the API key's user in the
-- teams some project's `linear_watch` names (bin/loop/observers/linear-watch.ts), one row per ticket, host-wide.
-- A ticket missing from a complete answer gets gone_at; it is cleared when the ticket comes back. A failed read
-- changes no row. first_seen_at is set once and kept through gone_at and its clearing.
CREATE TABLE observed_linear (
  ticket        TEXT PRIMARY KEY,         -- the identifier, PRD-26962
  team          TEXT NOT NULL,            -- the team key, PRD
  title         TEXT NOT NULL,
  url           TEXT,
  description   TEXT,                     -- cut to 8 KiB
  priority      INTEGER,                  -- Linear's 0 (none) .. 4 (low)
  state         TEXT,                     -- the workflow state's name, In Progress
  state_type    TEXT,                     -- its type: triage, backlog, unstarted, started
  assigned_by   TEXT,                     -- the name of who assigned it; NULL when unknown or an automation
  assigned_at   INTEGER,                  -- epoch seconds of that assignment (the ticket's creation when the creator assigned it)
  by_other      INTEGER NOT NULL DEFAULT 0,   -- 1: someone other than the key's user assigned it
  first_seen_at INTEGER NOT NULL,
  seen_at       INTEGER NOT NULL,         -- the last complete answer that held it
  gone_at       INTEGER,                  -- the first complete answer that did not
  observed_at   INTEGER NOT NULL
);
CREATE INDEX observed_linear_open ON observed_linear (gone_at, team);
