-- 0071-feedback-planned.sql — dev-studio-self-improvement-loop U2: a review round marks the notes it handled
-- (`ds feedback triage`, bin/loop/feedback/notes.ts triage). feedback_notes gains the state `planned` (a squad
-- will build it) and the column `planned_in`, the squad topic it was planned in; the note keeps that topic when
-- it moves on to fixed or dismissed. SQLite cannot widen a CHECK in place, so the table is rebuilt: every row is
-- copied as it is, under the same id, then the indexes are made again. No table references feedback_notes, so
-- the drop is safe with foreign keys on (the migration runs in one transaction, store.ts migrate).
CREATE TABLE feedback_notes_new (
  id          INTEGER PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,
  project     TEXT NOT NULL,            -- the member's project label, '-' outside a member, '?' unknown (import)
  squad       TEXT,
  role        TEXT,                     -- <role[-suffix]>
  member      TEXT,                     -- <project>/<squad>/<role[-suffix]>, NULL outside a member
  wt          TEXT,                     -- the worktree it was jotted in, when known
  text        TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('cli', 'import')),
  state       TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'drafted', 'project-only', 'already-fixed', 'planned', 'filed', 'fixed', 'closed', 'dismissed')),
  draft_id    INTEGER REFERENCES feedback_drafts (id),
  evidence    TEXT,                     -- already-fixed: the commit or path the drafter found; a triage's `#<pr>`
  reason      TEXT,                     -- why it stays new, is project-only, was dismissed, or a triage's why
  planned_in  TEXT,                     -- planned: the squad topic that builds it (kept when it moves on)
  at          INTEGER NOT NULL,         -- when the note was jotted
  updated_at  INTEGER NOT NULL
);
INSERT INTO feedback_notes_new (id, key, project, squad, role, member, wt, text, source, state, draft_id, evidence, reason, at, updated_at)
  SELECT id, key, project, squad, role, member, wt, text, source, state, draft_id, evidence, reason, at, updated_at FROM feedback_notes;
DROP TABLE feedback_notes;
ALTER TABLE feedback_notes_new RENAME TO feedback_notes;
CREATE INDEX feedback_notes_state ON feedback_notes (state, id);
CREATE INDEX feedback_notes_draft ON feedback_notes (draft_id);
