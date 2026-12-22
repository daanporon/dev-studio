-- 0084-tick-lookup-indexes.sql — lookups the tick repeats per member read a
-- whole table each time. Each index serves the statements named beside it;
-- tests/loop/hot-queries.test.ts fails if one stops using its index. No ANALYZE: not needed to pick them.
-- reconcilers/liveness.ts quietSince: MAX(at) of a member's deliveries.
CREATE INDEX IF NOT EXISTS deliveries_member_at ON deliveries (project, member, at);
-- reconcilers/liveness.ts, reconcilers/phases.ts, squad/member-ready.ts, core/decide.ts: a member's open
-- ('accepted') deliveries. Without it they would use the index above and read the member's whole history.
CREATE INDEX IF NOT EXISTS deliveries_member_open ON deliveries (project, member) WHERE state = 'accepted';
-- messages/messages.ts ANSWERED_BY and replyTo(): the replies to a message.
CREATE INDEX IF NOT EXISTS messages_reply_to ON messages (reply_to) WHERE reply_to IS NOT NULL;
-- reconcilers/messages.ts: the unanswered questions of a project (WAITING).
CREATE INDEX IF NOT EXISTS messages_needs_reply ON messages (project, id) WHERE needs_reply = 1;
-- squad/cancel.ts, reconcilers/members.ts, squad/studio.ts: the open terminals of a worktree.
CREATE INDEX IF NOT EXISTS observed_terminals_open ON observed_terminals (project, wt, handle) WHERE gone_at IS NULL;
-- capacity/pick.ts: the accounts of an agent's limited members.
CREATE INDEX IF NOT EXISTS members_limited ON members (agent, limited_until) WHERE limited_until IS NOT NULL;
-- squad/cancel.ts sharedBuilder: other units on the same builder worktree.
CREATE INDEX IF NOT EXISTS units_builder_wt ON units (builder_wt);
