-- 0083-review-findings.sql — what each code review found, kept after the review tool's run folder is gone.
-- review-unit.sh appends one line per complete review to <git-dir>/ds-review-findings (bin/lib/review-findings.ts);
-- bin/loop/observers/reviews.ts copies each line here once, for a dispatched unit's Builder worktree. Rows are
-- never changed or deleted by the loop (`ds remove-project` archives them), so reviews can be compared over time.
--   run, n     the review tool's run folder name; n = 0 is the review itself (count these to count reviews, one
--              with no findings has only this row), n = 1, 2, … are its findings
--   reviewers  a JSON array: on n = 0 the reviewers that ran, on a finding the ones that reported it
--   host       whose observer wrote the row: `local`, or the side host that uploaded it (bin/link/replica.ts)
CREATE TABLE review_findings (
  host         TEXT NOT NULL DEFAULT 'local',
  run          TEXT NOT NULL,
  n            INTEGER NOT NULL DEFAULT 0,
  project      TEXT NOT NULL,
  squad        TEXT NOT NULL,
  slug         TEXT NOT NULL,
  at           INTEGER NOT NULL,          -- when the review finished
  head         TEXT,                      -- the commit it reviewed
  title        TEXT,                      -- NULL on n = 0, as are severity, file, line and pre_existing
  severity     TEXT,                      -- P0 | P1 | P2 | P3, or whatever the report said
  file         TEXT,
  line         INTEGER,
  pre_existing INTEGER,                   -- 1: the problem was there before the change
  reviewers    TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (host, run, n)
);
CREATE INDEX review_findings_project ON review_findings (project, at);
