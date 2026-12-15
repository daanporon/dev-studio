-- 0082-host-fence-cleared.sql — a side host reported the same fence time twice after main had cleared it, and
-- main fenced it again under a `host.return` episode that was already done: the host stayed shut out. `fence_cleared_at`
-- is the newest `fenced_at` a `host.return` has cleared for the host; the link server ignores a reported fence time
-- that is not newer (bin/link/server.ts hostUp, bin/loop/fulfil/host-fence.ts). Adds the column only: no backfill.
ALTER TABLE hosts ADD COLUMN fence_cleared_at INTEGER;
