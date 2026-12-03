-- questions-pane-content-leak U2: the operator cleared this question card from the Questions page (unix seconds; NULL =
-- shown). Set only on a root operator question (asked.ts clearAsked); the card is hidden while cleared_at >= its
-- activity, so a later answer or follow-up shows it again with no write. Nothing is deleted.
ALTER TABLE messages ADD COLUMN cleared_at INTEGER;
