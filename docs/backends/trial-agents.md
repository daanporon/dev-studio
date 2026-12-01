# Trial: Codex and Muse on tmux (orca-backend-alternatives U31)

**Status: runbook ready; the live trial is pending.** The operator has no Codex or Muse account for now and will run it when they have them. The Record below is empty until then; every "not run" cell is that gap.

The trial answers issue #129's Done list: a squad on `tmux` whose roster names Codex and Muse starts, runs a
unit and is restarted after a crash; `spawn-squad` no longer refuses those rows; Builders can fall back to
Codex or Muse on tmux. The launch lines come from U29 and the screen reads from U30
([agents.md](agents.md), [local-reads.md](local-reads.md)).

## Runbook

The project is a throwaway one on the dev-studio repo; the operator's steps go on the board one at a time.

1. **Accounts on.** The operator turns on one Codex and one Muse account for the trial only. Before the
   squad starts, the Muse account must pass `muse usage --json` and one short headless Muse call. U30's
   Muse login answered a billing error (402) before any work, so an account that cannot run is no use.
2. **Bring up.** `ds up <dev-studio repo> --label agents-trial --backend tmux --worktree git`. Set the
   roster rows for this project: Builder on Codex, Tester on Muse, Lead, Thinker and the rest on Claude.
   The default Builder row falls back to Muse, which is not what the trial wants, so set it explicitly.
3. **Start the squad** with a framing of the small tasks below, and approve its plan.
4. **Tasks.** (a) A Builder unit on Codex: a small docs or shellcheck fix in dev-studio. (b) A Tester run on
   Muse over that unit's PR (`tests/pr-title.sh` and one `tests/loop` file). (c) Capture Muse's working screen
   (`tmux capture-pane -e`) and add it to U30's fixtures; if it gives a clear sign, replace the
   moving-output read.
5. **Crash drill**, once per agent: kill the Codex Builder's agent process, then the Muse Tester's, by pid
   only (never `pkill`). Note the kill time and the `member_started` event time.
6. **Take down.** The operator turns both accounts off again. `ds remove-project agents-trial` passes.

## Record

| Step | Result |
|---|---|
| Start (squad wished to Codex Builder first output) | not run |
| Codex Builder unit and PR | not run |
| Muse Tester run | not run |
| Codex crash: killed / restarted / seconds | not run |
| Muse crash: killed / restarted / seconds | not run |
| Muse working screen captured | not run |
| Accounts back as they were; project removed | not run |
