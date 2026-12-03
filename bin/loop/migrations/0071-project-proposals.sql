-- 0071-project-proposals.sql — squad-proposal-handoff U10: a proposal that belongs to the project, not to a squad
-- (an MCP client has no squad doc to file it in). bin/loop/squad/project-proposals.ts owns the rows.
--   id           `c<n>`, assigned per project and never reused
--   from         who filed it: `mcp:<client>`
--   slug         the topic it asks for, or NULL (the Start box names it); an open proposal with the same from and slug
--                is replaced under its id
--   framing      the briefing the operator reads on the card: at most 32 KiB, redacted, invisible characters removed
--   type         feature | testing; start: a start mode or NULL; autonomy: checkpoints (an MCP client asks for no more)
--   status       proposed (open), spawned (started from the board's Start box), dismissed (the board's Dismiss)
--   spawned_as   the topic the squad started under; why: the operator's dismiss reason, shown to the client
CREATE TABLE project_proposals (
  project TEXT NOT NULL,
  id TEXT NOT NULL,
  "from" TEXT NOT NULL,
  slug TEXT,
  framing TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'feature' CHECK (type IN ('feature', 'testing')),
  start TEXT,
  autonomy TEXT NOT NULL DEFAULT 'checkpoints',
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'spawned', 'dismissed')),
  spawned_as TEXT,
  why TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project, id)
);
CREATE INDEX project_proposals_from ON project_proposals(project, "from", status);
