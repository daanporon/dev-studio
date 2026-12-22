-- 0083-watched-changes.sql — watched folders U2: the changes others merged into a project's `watch_folders` that got a
-- decision, one row per change. A change without a row is undecided and `ds watched` lists it again, for up to 7 days.
-- bin/loop/squad/watched-changes.ts owns the rows.
--   change        as `ds watched` prints it: `<owner>/<repo>#<pr>`, or `<owner>/<repo>@<sha, 10 characters>` without a PR
--   merged_at     when it was merged (unix seconds)
--   window_since  the start of the brief window it was first decided in; the project's earliest one bounds the catch-up
--   proposal      the project proposal (`project_proposals.id`, `from` = `watch`) that holds it, or
--   skipped       why it cannot matter: one of the two is set, never both
--   link, title, author   as GitHub gave them, for the proposal's list of changes
CREATE TABLE watched_changes (
  project      TEXT NOT NULL,
  change       TEXT NOT NULL,
  merged_at    INTEGER NOT NULL,
  window_since INTEGER NOT NULL,
  proposal     TEXT,
  skipped      TEXT,
  link         TEXT NOT NULL,
  title        TEXT NOT NULL,
  author       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (project, change),
  CHECK (proposal IS NULL OR skipped IS NULL)
);
CREATE INDEX watched_changes_proposal ON watched_changes (project, proposal);
