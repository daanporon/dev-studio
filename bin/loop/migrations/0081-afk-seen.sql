-- 0081-afk-seen.sql — afk-quieter: the "While you were away" list is a report, not a to-do list. `seen_at` is when
-- the operator pressed Seen on it (the row leaves Needs you); `asked` is the operator's request a plan decided
-- during a spell was written for. Written through bin/loop/squad/afk.ts.
ALTER TABLE afk_decisions ADD COLUMN seen_at INTEGER;
ALTER TABLE afk_decisions ADD COLUMN asked TEXT;
-- A decision kept or settled before this column existed was read: it does not come back as unread.
UPDATE afk_decisions SET seen_at = COALESCE(verdict_at, decided_at) WHERE verdict = 'keep' OR settled_at IS NOT NULL;
