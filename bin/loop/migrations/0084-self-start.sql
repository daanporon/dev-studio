-- 0084-self-start.sql — small-plans-start-themselves (squad/self-start.ts): a small plan the store started without an
-- approval question is a decision row of kind `self-start`; NULL is a decision taken while the operator was away
-- (squad/afk.ts). `direction_seq` is the questions row of the operator's answer it started on, used once.
ALTER TABLE afk_decisions ADD COLUMN kind TEXT;
ALTER TABLE afk_decisions ADD COLUMN direction_seq INTEGER;
