-- 0075-proposal-withdrawn.sql — linear-watch U2: a project proposal can be `withdrawn`, which only the loop sets: the
-- Linear ticket a `linear` proposal came from was reassigned, closed or picked up by a squad
-- (bin/loop/squad/linear-proposals.ts), so its card leaves the board. `from` may now also be `linear`. SQLite cannot
-- widen a CHECK in place, so the table is rebuilt: every row is copied as it is, under the same project and id, then
-- the index is made again. No table references project_proposals, so the drop is safe with foreign keys on (the
-- migration runs in one transaction, store.ts migrate).
CREATE TABLE project_proposals_new (
  project TEXT NOT NULL,
  id TEXT NOT NULL,
  "from" TEXT NOT NULL,
  slug TEXT,
  framing TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'feature' CHECK (type IN ('feature', 'testing')),
  start TEXT,
  autonomy TEXT NOT NULL DEFAULT 'checkpoints',
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'spawned', 'dismissed', 'withdrawn')),
  spawned_as TEXT,
  why TEXT,                 -- dismissed: the operator's reason; withdrawn: the loop's
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project, id)
);
INSERT INTO project_proposals_new (project, id, "from", slug, framing, type, start, autonomy, status, spawned_as, why, created_at, updated_at)
  SELECT project, id, "from", slug, framing, type, start, autonomy, status, spawned_as, why, created_at, updated_at FROM project_proposals;
DROP TABLE project_proposals;
ALTER TABLE project_proposals_new RENAME TO project_proposals;
CREATE INDEX project_proposals_from ON project_proposals(project, "from", status);
