-- 0078-observed-tickets.sql — watch-ticket-mentions U3: observed_linear becomes observed_tickets, the open tickets
-- assigned to the key's user that the ticket watch reads (bin/loop/observers/ticket-watch.ts), one row per ticket of
-- each source, host-wide. The same columns plus `source` (the provider, linear), keyed by (source, ticket). Every
-- observed_linear row is copied as source linear with its first_seen_at, seen_at and gone_at, so proposal order and
-- gone detection carry over, and the old table is dropped. A ticket missing from a complete answer gets gone_at; it
-- is cleared when the ticket comes back. A failed read changes no row. first_seen_at is set once and kept.
CREATE TABLE observed_tickets (
  source        TEXT NOT NULL,            -- the provider: linear
  ticket        TEXT NOT NULL,            -- the identifier, PRD-26962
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
  observed_at   INTEGER NOT NULL,
  PRIMARY KEY (source, ticket)
);
INSERT INTO observed_tickets (source, ticket, team, title, url, description, priority, state, state_type, assigned_by,
    assigned_at, by_other, first_seen_at, seen_at, gone_at, observed_at)
  SELECT 'linear', ticket, team, title, url, description, priority, state, state_type, assigned_by,
    assigned_at, by_other, first_seen_at, seen_at, gone_at, observed_at FROM observed_linear;
DROP TABLE observed_linear;
CREATE INDEX observed_tickets_open ON observed_tickets (gone_at, source, team);
