-- 0079-afk-spells.sql — afk-switch: the operator's AFK switch per project, one row per spell. A spell is open
-- while ended_at is null (at most one per project); until_at null means "until I'm back". ended_by says how it
-- ended: `off` (switched off) or `time` (it reached until_at). Read through bin/loop/squad/afk.ts, which also
-- checks until_at, so a stopped loop never leaves AFK on past its time.
CREATE TABLE afk_spells (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project    TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  until_at   INTEGER,
  note       TEXT,
  started_by TEXT NOT NULL,
  ended_at   INTEGER,
  ended_by   TEXT
);
CREATE UNIQUE INDEX afk_spells_open ON afk_spells (project) WHERE ended_at IS NULL;
