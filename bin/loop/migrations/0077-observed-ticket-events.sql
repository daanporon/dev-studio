-- 0077-observed-ticket-events.sql — watch-ticket-mentions U2: the comments and mentions the ticket watch read
-- (bin/tracker/source.ts's TicketEvent), one row per event, host-wide: one event can reach squads and Studios of
-- several projects, so the row has no project. The key is the source's own id (a comment's id, or a description
-- mention's notification id), so a re-read or a restart never adds a second row. routed_at is set once the
-- router has sent it, with routed_to the JSON list of receivers (`<project>/<squad>/<role>`; `[]` is nobody).
CREATE TABLE observed_ticket_events (
  source     TEXT NOT NULL,              -- the provider: linear
  id         TEXT NOT NULL,              -- the source's id of the comment or notification
  ticket     TEXT NOT NULL,              -- the identifier, PRD-12
  team       TEXT NOT NULL,              -- the team key, PRD
  title      TEXT NOT NULL,              -- the ticket's title
  url        TEXT,                       -- the comment's link, else the ticket's
  kind       TEXT NOT NULL CHECK (kind IN ('comment', 'mention')),
  author     TEXT NOT NULL,              -- the author's name
  at         INTEGER NOT NULL,           -- epoch seconds the source gives the comment or mention
  body       TEXT NOT NULL,              -- the text, cut to 2 KB
  seen_at    INTEGER NOT NULL,           -- the read that stored it
  routed_at  INTEGER,                    -- NULL until the router sent it
  routed_to  TEXT,                       -- JSON list of receivers, set with routed_at
  PRIMARY KEY (source, id)
);
CREATE INDEX observed_ticket_events_routed ON observed_ticket_events (routed_at);
