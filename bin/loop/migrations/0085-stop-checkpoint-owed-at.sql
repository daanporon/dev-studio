-- 0085-stop-checkpoint-owed-at.sql — when a stop checkpoint's stop was last owed (bin/loop/pause/stop-checkpoint.ts):
-- an ask nobody has answered yet is dropped GRACE_S after it, and a verified or failed one is reused for the same stop until
-- CHECKPOINT_S after it. While a row is asking, a tick on a busy agent counts too (its fallback move is only seen idle).
-- NULL on a row from before this column: asked_at or settled_at stands in.
ALTER TABLE stop_checkpoints ADD COLUMN owed_at INTEGER;
