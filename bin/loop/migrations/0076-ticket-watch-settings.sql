-- 0076-ticket-watch-settings.sql — ticket-watch U1: `ticket_watch` (where the ticket watch reads,
-- `<provider>:<scope>` entries such as `linear:PRD,OPS`) replaces `linear_watch` (Linear team keys), next to
-- `ticket_watch_events` (what reaches agents; unset is `assigned`, today's behaviour). Each project's
-- `linear_watch <teams>` row becomes `ticket_watch linear:<TEAMS>`, unless the project already has a `ticket_watch`
-- row (that one is kept); a `-` or empty row becomes nothing. Then every project's `linear_watch` row goes. Each
-- change gets a config_history row by actor `migration`. The project '' rows follow conventions/limits.conf through
-- the config observer, and an old export's `linear_watch` row is rewritten the same way on import
-- (bin/loop/squad/ticket-watch-config.ts, retireLinearWatch).
INSERT INTO config_history (project, file, key, old_value, new_value, actor, at)
  SELECT project, 'limits.conf', 'ticket_watch', NULL, 'linear:' || UPPER(REPLACE(TRIM(value), ' ', '')), 'migration',
         CAST(strftime('%s', 'now') AS INTEGER)
  FROM config c
  WHERE project <> '' AND file = 'limits.conf' AND key = 'linear_watch' AND TRIM(value) NOT IN ('', '-')
    AND NOT EXISTS (SELECT 1 FROM config t WHERE t.project = c.project AND t.file = 'limits.conf' AND t.key = 'ticket_watch')
  ORDER BY project;

INSERT INTO config (project, file, key, value, comment, observed_at)
  SELECT project, 'limits.conf', 'ticket_watch', 'linear:' || UPPER(REPLACE(TRIM(value), ' ', '')), NULL,
         CAST(strftime('%s', 'now') AS INTEGER)
  FROM config c
  WHERE project <> '' AND file = 'limits.conf' AND key = 'linear_watch' AND TRIM(value) NOT IN ('', '-')
    AND NOT EXISTS (SELECT 1 FROM config t WHERE t.project = c.project AND t.file = 'limits.conf' AND t.key = 'ticket_watch');

INSERT INTO config_history (project, file, key, old_value, new_value, actor, at)
  SELECT project, 'limits.conf', 'linear_watch', value, NULL, 'migration', CAST(strftime('%s', 'now') AS INTEGER)
  FROM config WHERE project <> '' AND file = 'limits.conf' AND key = 'linear_watch' ORDER BY project;

DELETE FROM config WHERE project <> '' AND file = 'limits.conf' AND key = 'linear_watch';
