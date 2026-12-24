-- 0086 The five copy tables of 0056 go: no reader ever moved to them, and every write to squads,
-- coordinators, dispatches, observed_workers and pause_members paid for a second one. The triggers sit on
-- those source tables, so they go first: a trigger that outlives its copy table fails every write to its
-- source. The source tables and `orca_calls` stay as they are.
DROP TRIGGER squads_orca_runs_ins;
DROP TRIGGER squads_orca_runs_upd;
DROP TRIGGER coordinators_orca_ins;
DROP TRIGGER coordinators_orca_upd;
DROP TRIGGER coordinators_orca_del;
DROP TRIGGER dispatches_orca_ins;
DROP TRIGGER dispatches_orca_upd;
DROP TRIGGER observed_workers_orca_ins;
DROP TRIGGER observed_workers_orca_upd;
DROP TRIGGER pause_members_orca_ins;
DROP TRIGGER pause_members_orca_upd;
DROP TABLE orca_runs;
DROP TABLE orca_coordinators;
DROP TABLE orca_dispatches;
DROP TABLE orca_workers;
DROP TABLE orca_pauses;
