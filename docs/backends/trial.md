# Trial comparison: orca-lite, tmux, herdr (orca-backend-alternatives U16d, U26)

This page compares the three backends that can run a squad besides `orca` itself, and says which one
new squads should try next. Each backend has a trial doc with a runbook and a record. The page
reads what those records say.

**State of the evidence (2026-12-02).** Each backend has had one live trial squad, and a fourth trial ran the
worktree provider on tmux. A second, short herdr trial (U33) sampled the hard moments and the remote view. The records are in [orca-lite](trial-orca-lite.md#record-run-2026-11-24),
[tmux](trial-tmux.md) ("Record"), [herdr](trial-herdr.md#record-run-2026-11-24) (and [U33](trial-herdr.md#record-the-hard-moments-and-the-remote-view-u33-run-2026-12-02)) and
[treehouse](trial-treehouse.md) ("Record"). Every cell below is one of:

- **measured**: a number or result a live trial or drill produced, with the doc that holds it;
- **by design**: what the contract, the registry and the fake-backed tests show; no live squad has proved it;
- **not run**: the trial did not do that step, and the cell says why.

A "not run" cell is a gap in the evidence, not an open question about what to do next.

## The table

| | [orca-lite](trial-orca-lite.md) | [tmux](trial-tmux.md) | [herdr](trial-herdr.md) |
|---|---|---|---|
| What it is | Orca's terminals and worktrees with no Run, task or dispatch | One tmux server per project, one session per squad, one window per member | herdr 0.9.5 (pinned): one workspace per squad, one tab per member (the first trial saw one workspace per member; U33 saw one per squad) |
| Worktree tool | the `orca` provider (Orca makes them); not `treehouse` | `git` or `treehouse` | `git` or `treehouse` |
| Capabilities (`parents` / `state` / `turn_confirm` / `keys`) | native / native / native / native | groups / none / none / native | groups / native / none / native |
| Memory | measured: loop 181.9 MB with the squad up, 199.8 MB before the restart, 160.5 MB after, 144.9 MB at the end. Agents: Lead 312 to 327 MB, Thinker 358 to 363 MB, Builder 393 to 409 MB | measured: tmux server about 7.9 MB (8.3 MB earlier) with three windows; loop and agent RSS were not recorded | measured: herdr server 17.8 to 19.2 MB over the run; loop and agent RSS were not recorded |
| Calls per tick | measured: 7 to 14 Orca CLI spawns per tick (`terminal read`, `worker-list`, `terminal list`, `worktree ps`, inbox). The Orca cost stays | not run: not counted in the trial. By design one tmux call per member read, no Orca call. No `tick_slow` event came from the squad | not run: not counted in the trial. By design one socket call per read, no Orca call |
| Failures | measured: no `action_failed`; no call failed in the ledger (5 `terminal.create`, 3 `terminal.close`). The Thinker is not nested under the Lead (it sits beside it), no fix made | measured: three. A Builder window fell back to a bare `bash` and the brief was typed into it (follow-up: report a shell pane as agent-gone). 10 of 14 briefs raised a false "Poke not taken" card, and an idle member never read `idle`; U20b fixed both | measured: no `action_failed`. The first trial's layout was one workspace per member; U33's was one per squad. U33 found `herdr --session` (and so `--remote`) started a second server instead of reaching the loop's; fixed by linking herdr's session folder to the server's sockets |
| Crash restart | measured: Builder killed 17:55:46Z, started again 17:56:09Z (23 s), `member_started` #616868 | measured: Thinker killed 10:42:33Z, restarted (`member_started` #610666, `shadow_crash` #610668); the restart time was not recorded | measured: Builder killed 19:29:14Z, restarted 19:31:20Z (about 125 s, held by the host-load gate, not herdr), `member_started` #617787 |
| Loop restart | measured: `systemctl --user restart ds-loop`; Lead, Thinker and Builder pids were the same before and after, no `member_started` followed | measured: same; tmux server and all agent pids identical before and after | measured: same; Builder, Lead, Thinker pids and the herdr server (pid 721367) unchanged |
| Upgrade | not run: the Orca upgrade was moved to U24a | measured (drill): a tmux 3.8 client was not refused by a 3.4 server, the agent survived, the old client still answered. A release that changes the protocol version would refuse every call; the drill reports `refused`. The live upgrade was not run | not run: no newer stable release (0.9.5 is the latest). Whether an upgrade restarts agents stays unmeasured until the first newer pin |
| State detection | native, from Orca's pane state | none from the backend; the loop's own reader gives state (output, transcript, `esc to interrupt`). After U20b it reads an idle prompt as idle (faint suggestion text dropped) | native. 113 samples in the first trial, no wrong read among those checked. U33 checked the hard moments against the screen: a typed draft reads `idle` and the chat gate holds; `/exit` drops the tab and the loop restarts the member in about 12 s; a turn ended with no `worker_done` reads `idle` (tmux: `done`), handled alike. One wrong read: an open `/model` picker reads `idle`, and the chat gate holds only because it takes the picker row for a draft |
| Retirement after the merge | measured: `unit_done` #617060 then `member_closed` #617064 | measured: `unit_done` #615640 (32 s after the merge) then `member_closed` #615644 | measured: `unit_done` #618042 then `member_closed` #618046 |
| Set on a project with | `ds up <p> --backend orca-lite` | `ds up <p> --backend tmux` | `ds up <p> --backend herdr` |

Each backend's own row of tests is green on its fake or real binary (`tests/loop/backend-orca-lite.test.ts`,
`backend-tmux.test.ts`, `backend-herdr.test.ts`, the conformance suite in `backend-contract.test.ts`), so
the "by design" cells are what those tests prove and nothing more.

## Treehouse's measured speed gain

The worktree provider is the second choice, so it has its own trial ([trial-treehouse.md](trial-treehouse.md)),
run on a throwaway project on tmux with one git squad and one Treehouse squad (treehouse v3.1.8).

- **Measured, drill** (`bun install --frozen-lockfile && bun test tests/loop/kinds.test.ts`, n=3): a pooled
  worktree took a median 1758 ms (create 499, test 1415) and a fresh git worktree 1500 ms (create 123,
  test 1361). Fresh won, because a repo this small has little to keep warm.
- **Measured, live start to first test** (a Builder's start to its first `bun test`, all Treehouse slots cold):
  git 14.6, 23.9 and 28.5 s (median 23.9 s); treehouse 31.6, 36.4 and 37.1 s (median 36.4 s). Each Treehouse
  Builder leased a new slot, so the pool gave no head start. Treehouse was slower here (about 12 s), and no run
  shows the warm-slot gain the page was written to test. A reused slot was not timed.
- **Measured, leases:** a forced crash restart kept the same lease and the same slot, with one
  `worktree_created` event for the path. After close all five slots were `available`, `ds treehouse-drill leases`
  reported 0 problems, and the host tidy pass listed no pool slot. So the close, the forced
  crash restart and the host tidy checks of `tests/loop/contract-treehouse.test.ts` hold on a live squad; the
  leftover pass was not exercised live.
- **Not run:** a loop restart with leases (the host ran other live squads).
- **Found:** `ds remove-project` does not release a Treehouse pool; it refused on the five slot folders and
  suggested `git worktree remove`, which would leave treehouse's metadata wrong. A follow-up unit is needed.

## Codex and Muse on tmux

The agents trial ([trial-agents.md](trial-agents.md)) is written and waits for a Codex and a Muse account; its start time, crash and restart numbers are not measured yet.

## Recommendation

**Run herdr next, beside tmux, with `worktree_provider` left at `git`.** The first comparison put tmux first
because herdr's hard moments were unsampled. U33 sampled them and herdr read them right, with one miss that is
not herdr's: no backend without hooks tells Claude's `/model` picker from a prompt. Treehouse still does not
follow until a reused slot is shown faster, because the only live comparison put it about 12 s behind git.

Why herdr now:

- It gives native state and groups, which tmux does not. At the hard moments, the state was right (a draft, an exit, a
  turn ended) or as wrong as on any backend without hooks (an open menu).
- Its server costs 18 to 19 MB and needs no Orca call per member, like tmux.
- An agent that exits leaves no shell behind (U32's exec launch): the tab leaves herdr's list and the loop restarted the
  member in about 12 s.
- An operator can attach from another machine with one printed line (`herdr --remote … --session ds-herdr-<p>`),
  once this PR links herdr's session folder to the loop's server (checked live from another machine, U33 step c;
  answer No when herdr offers to restart the server).

Why tmux stays beside it:

- It is the only backend with a measured result on a risk the plan named: an upgrade does not stop agents
  (drill; the live upgrade was not run). herdr's upgrade is still unmeasured (no newer stable release than 0.9.5).
- Its live failures were fixed (U20b: false cards, idle read; #382: a window back at its shell is an agent gone).
- herdr adds a pinned third-party server; tmux carries the least new surface.

What would change the recommendation:

- A herdr upgrade that stops agents or refuses the old server's calls sends new squads back to tmux.
- A tmux or herdr squad that loses an agent on a loop restart or a crash restart goes back to orca-lite, the least
  change from today. None did in the trials.
- The `/model` miss is a follow-up for the Claude driver (`answerMenu` knowing Claude's selection menus), on every
  backend; it does not decide between them.
- A timed warm-slot Treehouse start that beats git by a clear margin on a real repo would bring Treehouse back.
- Whether any of these replaces `orca` as the default is decided at the clean-up's go (U18), not here.

Order of the next trials: herdr and tmux in parallel on their own trial projects, orca-lite beside them, and
Treehouse only after a warm-slot timing.
