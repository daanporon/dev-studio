# How it works

The longer version of the [README](../README.md): one topic end to end, then
what is inside a squad. It is built as instruction sets, conventions, a loop (one
Bun daemon) and the scripts the roles call. It runs terminals through one of four
backends: Orca (the default), `orca-lite`, tmux or herdr
([Which backend to pick](USAGE.md#which-backend-to-pick)).

## A full run of one topic

| # | Step | Who | Board shows |
|---|---|---|---|
| 1 | **Start** — `/ds-start-squad <topic>` in the Studio, or **Start squad** on the board, starts a Lead and a Thinker, each in its own worktree. | **you** | running |
| 2 | **Brainstorm and plan** — the Thinker first picks how to start: plan, brainstorm, ask, investigate or fix. You talk the topic through with it; it turns it into a plan of units (one PR each) with their build order, and scores the topic and each unit (which decides the models). | **you** + Thinker | running |
| 3 | **Approve the plan** — on the board, or visually in Lavish. Approve, or ask for changes and go back to 2. Nothing is built before this. | **you** | waiting on you |
| 4 | **Build** — the Lead orders the units, and Builders start in parallel where the order and the seats allow, each on an account with room for its model. Each Builder implements with tests, proves each new behaviour with a test that fails without it and lists those tests in the PR, simplifies, gets an independent code review and opens the PR. The loop then reads the PR and pokes the Builder about anything not merge-ready. At merge-ready the Lead merges the PR, or the loop does with `auto_merge` set; a PR whose work rests on a decision a Thinker took while you were away (AFK, `../conventions/afk.md`) and that you changed waits until the Thinker has settled it, and merges on the next tick after; a review or sign-off the repo requires from a person reaches you as a question. Review-bot threads the Builder answered go to the Thinker first (`thinker_threads`): it agrees (the loop answers and resolves the thread on GitHub), sends it back to the Builder, or passes it to you with its recommendation. A thread a person opened or wrote in is always yours. | Lead + Builders + Thinker | running |
| 5 | **Test and fix** — the Thinker decides whether the change is worth testing (borderline: it asks you — auto / by hand / skip). A Tester runs its scenarios. Blocking bugs become fix units (at most two fix → retest rounds, then it comes to you); minor bugs are fixed in the squad too, and parking one asks you first. The Thinker keeps a **Try it** page with the steps you can check yourself. | Thinker + Tester | running |
| 6 | **Done and close** — the Lead marks the squad done and pings you. A feature squad needs a current Try it page for that. You press **Close squad** (or `/ds-close-squad`): worktrees removed, squad archived off the board, branches and PRs kept. Chatting the Lead or Thinker of a done squad sets it running again until it is quiet (`reopen_idle_min`). | **you** | done |

At any point you can pause a squad (stops its agents), suspend it (removes its worktrees, keeps
state, branches and conversations) and resume it later, or restart a role that went wrong. An `lfg`
squad skips step 3: it decides, logs the assumption and carries on.

Details in `../roles/thinker.md`, `../roles/tester.md`, and `../conventions/squad-types.md`.

## Inside a squad

- **Lead** — the hub. Every blocking question from its team lands with it (on the `orca` backend
  it owns the squad's Orca Run), and it keeps the squad's state file the board reads. You never
  touch its Builders.
- **Thinker** — plans the topic, answers forwarded questions on its own inbox, decides what
  to test and which bugs block.
- **Builder** — one per unit; builds *and* ships it end to end. One unit = one PR.
- **On demand** — a **Tester** runs the Thinker's scenarios and files bugs (it never
  fixes), a **Reviewer** adds a pass on a risky PR, a **Researcher** digs into a question.

```mermaid
flowchart LR
    Thinker["Thinker<br/>plans, answers, triages"]
    Lead["Lead<br/>the hub, owns the Run"]
    Builders["Builders<br/>one unit = one PR"]
    OnDemand["Tester · Reviewer · Researcher<br/>on demand"]
    State[("Squad state<br/>one JSON file")]
    Board["Board"]
    GitHub[("GitHub")]
    Lead <-->|plan, questions, answers| Thinker
    Lead <-->|units, asks| Builders
    Lead -->|starts when needed| OnDemand
    Lead -->|status, questions| State
    State -.->|read| Board
    Builders -->|PR| GitHub
```

Each role runs on its own configurable model — see [Models and accounts](#models-and-accounts).

**Where a role's worktree starts.** Off Orca (tmux, herdr, orca-lite), each role gets a new worktree from
the project's repo: Lead, Thinker, Builder, Tester, and the Studio's worktree from `ds up`. It starts at
the newest commit of origin's default branch. The loop asks origin for the branch name, fetches that branch,
and makes the worktree from it. A side host does the same in its own clone. The main checkout is never
moved: its HEAD, branch and files stay as they are, and only its copy of the origin branch is updated. If
origin cannot be reached, the worktree starts at the newest copy of the default branch the host already has.
With no origin, or in a `local-only` project, it starts at the main checkout's HEAD. A branch that already
exists with no commits of its own moves up to that base; one with its own commits stays as it is. A worktree
that already exists is reused as it is. A Builder retrying a unit whose branch it pushed starts from that
branch. The `worktree_created` event records the base each new worktree used and why.

**When main is red.** Every five minutes the loop reads the finished runs on the default branch of each repo
your squads work in: runs from a push and from a schedule, not ones started by hand. A workflow that passed
before and then fails twice in a row, or whose newest run failed and stayed the newest for 45 minutes, puts
one card under **Needs you**, with the run and the first bad commit. A workflow the loop never saw pass gets
no card. The card has three answers:

- **Start a fix** starts one squad with the workflow, the run and the first bad commit in its brief.
- **Someone else has it** (**Dismiss** does the same) drops the card. If that workflow is still red 24 hours
  later, the card comes back once; answer it the same way and it stays away until main was green.
- **Ignore until green** drops the card and brings no reminder until the workflow passes again.

The card goes away by itself when the newest finished run passes, and a later break brings a new one. While
main is red, each running Lead whose squad works in that repo, in any project, gets one message: do not ask
the operator about it, do not start a fix, and put a unit that is red only because of main on wait. The squad
that fixes it does not get that message. The loop
never starts a fix without your answer and never reverts a commit on main. With several projects on one
repo, the card is on the first of them by name.

**A unit can wait for main to be green.** The Lead runs `wait-on <unit> main`, and can do so before any card
exists. The loop pauses that Builder, which frees its seat, and starts it again once the newest finished run of
every workflow passed. A workflow you ignore, or one that never passed, does not hold it. Neither do checks that
run only on pull requests: for a break there, the Lead waits on the PR that repairs it instead
(`wait-on <unit> --ext-dep <owner>/<repo>#<n>`). `wait-on` prints which workflows the loop reads red on main. It makes no difference
who has the fix: the unit waits the same after **Start a fix** and after **Someone else has it**. One wait lasts
one red spell: when it ends it is taken off the unit, so a later break pauses nobody by itself. If the loop could
not read the repo's runs for three reads in a row (15 minutes), the card for a wait that cannot end by itself
names the unit and the repo.

**A running Lead, Thinker or Studio stays on the current rules.** Its tick (`watch.sh`) fetches the default
branch, at most once every ten minutes per repo, and fast-forwards the role's own worktree. When the repo's
rules changed (an `AGENTS.md` or `CLAUDE.md`, or a file under `.claude/skills`, `.claude/rules` or
`.agents/skills`), one `REPO:` line names the files to re-read. A worktree with its own commits, an edit or an
untracked file in the way, a detached HEAD or another branch is not touched: the line says why and how to read
the newer files. Builder, Tester and Researcher worktrees, the main checkout and `local-only` projects are left
as they are.

## How a question finds its answer

A stuck Builder or Tester asks the **Lead**, which decides who answers:

- **routine** → the Lead answers right away;
- **topic or design** → forwarded to the **Thinker's** inbox;
- **a real decision, a scope change, or anything stored for later** → **you**, on the board,
  with options and a recommendation (while you are away, the Thinker decides the small ones: see below the table).

```mermaid
flowchart LR
    Asker["Builder or Tester<br/>is stuck"] -->|blocking ask| Lead{"Lead<br/>decides who answers"}
    Lead -->|routine| L1["Lead answers right away"]
    Lead -->|topic, design| T1["Thinker answers<br/>on its own inbox"]
    Lead -->|decision, scope| Y1["You answer<br/>on the board, with options"]
```

Every answer goes back through the Lead. Messages don't interrupt anyone: a message is a row
in `loop.db`, and the loop pokes the receiver once per batch when it is idle (for a squad the
loop does not run, Orca's push-on-idle and a rewake hook that peeks every 20 s do the same). The
loop also nudges a Builder that sits idle with an open unit and no PR (after 20 minutes,
`stale_min`), and then tells its Lead. A Builder, Tester or Researcher that ends its turn on a question
typed in its own terminal, where nobody reads it, is told within 3 minutes (`empty_turn_min`) to ask its Lead
instead, once per turn; a second such turn within the hour also tells its Lead.
It also notices a squad at rest: open units that none can move
(one waits on a cancelled unit, a Builder start failed, a plan lost its approval), every member idle for
`rest_min` (30 minutes), no question open and no PR on its way. The Lead gets one poke per stop; if it
never answers, a "Squad at rest: Lead did not answer" card goes to you. A parked squad (only held
work left) tells its Lead once per held set, after the same quiet spell.

| The squad decides | Always goes to you |
|---|---|
| Routine questions with one clear answer (Lead) | Approving the plan before any build starts |
| Topic and design questions (Thinker) | Scope changes: growing or cutting the plan |
| Fixing bugs inside the squad's own work | Anything stored for later: held units, tickets, issues |
| Unit order and which units run in parallel | Whether a borderline change is worth testing |
| Up to two fix and retest rounds on blocking bugs | A blocking bug still open after two rounds |
| Nudging or restarting a stuck Builder | Closing the squad |

While you are [away](USAGE.md#say-you-are-away), the Thinker also decides two things from the right column itself: what
happens to a follow-up (fix, file or drop) and a plan change of about one unit. You see each in the list and can change it.

## Models and accounts

Models are configuration, not code: `../conventions/roles.conf` holds the shared default (one
`name agent model spawn [effort] [fallbacks] [plan] [return]` line per role, rationale in
`../conventions/models.md`), and `/ds-roles` writes a per-project override.

- **Per role.** Every role has its own model and an optional ordered list of fallback
  models. A cheaper supervision model for the Lead, a stronger one for the Thinker, and so on.
- **Hard topics get a deep planning step.** The Thinker scores each topic. A **hard** one
  (spans repos, new architecture or migration, security/auth/payments/deletion, more than
  four units, or ambiguous enough to plan two very different ways) gets one planning step on
  the `thinker-deep` model — a one-shot call, never a terminal. When unsure, it scores easy.
  Rules: `../conventions/thinker-routing.md`.
- **Units are tiered.** The Thinker tiers each unit `standard` or `hard`. In `ce-pipeline`
  mode a standard unit builds on the `builder-standard` model, a hard one on `builder`.
  When unsure the Thinker picks `standard`; the Lead moves a struggling unit up to `hard`. A hard
  unit's full review runs on `builder-review` (Opus), a standard unit's on `builder-review-standard`
  (Sonnet) — that review is what makes a cheaper build safe.
- **A built unit is babysat on a cheaper model.** Once a Builder's PR is open and the Builder
  sits idle with nothing waiting for it, the loop restarts it fresh in the same worktree on the
  `builder-<tier>-babysit` row (sonnet), with a prompt naming the unit, branch, PR and journal.
  The babysitter makes checks green, answers review threads, rebases, re-runs the review after
  each fix and runs `finish-unit.sh` at merge-ready. A Builder is babysat once per unit.
- **The merge waits for the Builder's finish.** The loop merges a unit PR (or asks the Lead to) only
  once its Builder ran `finish-unit.sh` on the PR's current head, and no one sent it work since; a
  later message or push holds the merge until it finishes again. A Builder retired after the merge
  with uncommitted or unpushed work keeps its worktree and raises a card, and its Lead hears of it.
- **Accounts.** For every start the loop's picker (`bin/ds pick` prints its answer) tries the
  role's own model on each account of its agent, the one resetting soonest with room first, then
  each fallback in order. An account is skipped when it is switched off, a limit is still running,
  its weekly usage is at 95% (Claude and Muse), or the new member's expected load would not fit
  under 95% of its session window; unknown usage counts as free. Nothing free: the start waits
  for the earliest reset, and the board shows what it waits for.
- **Limits mid-run.** The loop notices a worker stuck at a cap, picks again with its account
  counted as full, and either **switches** it to another account or model (keeping its
  conversation) or **parks** it until the reset. It alerts you if the Studio itself runs out
  of credits.
- **Out of credits.** An account whose provider says billing failed (a 402, "out of credits") is
  held; while a member on it has nowhere else to go, Needs-you shows one card per account with
  the provider's notice and billing link: **Fixed** ends the hold, **Switch it off** turns the
  account off. The card clears itself when the hold ends or nobody is stuck; when everyone moved
  off, a note says where. The Accounts row reads `out of credits` with the link.
- **On the board.** The Accounts section shows each login's 5-hour and 7-day usage and reset times;
  each crew row names its account and whether it runs on a fallback; units and squads show their
  token spend.

```mermaid
flowchart LR
    subgraph start ["When a role starts"]
        S1["A role starts"] --> S2["Its own model<br/>on the freest account"]
        S2 -->|all full| S3["Fallback models<br/>in order"]
        S3 -->|all full| S4["Wait<br/>until a reset"]
    end
    subgraph limit ["When a worker hits a limit"]
        W1["Worker stuck<br/>at a cap"] --> W2["Loop picks again<br/>its account counts as full"]
        W2 -->|something free| W3["Switch<br/>other account or model,<br/>same conversation"]
        W2 -->|nothing free| W4["Wait<br/>told to carry on<br/>once the limit resets"]
    end
```

More accounts = more headroom: each `ds account add` on the host adds another login that
squads can use.

## The loop: what runs on its own

One Bun daemon, `bin/loop/main.ts`, runs every squad. Every few seconds it reads Orca, GitHub and
the project's files into `state/loop.db`, compares that with what was asked for, and acts on the
gap. Roles, scripts and the board never start or stop workers themselves: they write a row, and
the loop does it. It pokes a Builder when its PR changes, restarts a dead or limited worker on an
account with room, tells the Lead when a unit's prerequisites finish, and marks a unit done when
its PR merges. A watchdog (`bin/loop/loop.sh --ensure`, once a minute) brings it back if it
dies, and the board shows a banner while it is down.

**A second machine.** A side host runs worker seats (Builders, Testers, Researchers) when main is full
or braking. It runs its own loop, which dials main over a link, works on its own disk and sends what it
observes back, so `loop.db`, the board and every decision stay on main. When main loses a side host for
longer than its grace, it starts that host's units again elsewhere, from what had been pushed, and refuses
late calls from the old workers. Joining, draining and removing one, and what losing one costs:
[`runbooks/side-host.md`](runbooks/side-host.md).

How one tick works, what `loop.db` holds and how to find out why something is stuck are in
[`loop.md`](loop.md). The wake rules are in [`../conventions/wake.md`](../conventions/wake.md).

## The pieces

- **State** (`../conventions/state.md`) — each Lead writes its squad's status to disk, always, so the board is ground truth.
- **Escalation** (`../conventions/escalation.md`) — a squad question flows role → Lead, which answers it, asks the Thinker, or **pings you**; nothing gets buried.
- **Wake** (`../conventions/wake.md`) — the loop's poke, Orca's push-on-idle and an asyncRewake Stop hook wake each standing agent on an inbox message, in its own session. No clock, no heartbeat.
- **Loop** (`../bin/loop/main.ts`, [`loop.md`](loop.md), [above](#the-loop-what-runs-on-its-own)) — observes the studio, reconciles it with what was asked for and acts on the gap, with a watchdog to restore it.
- **Autonomy** (`../conventions/autonomy.md`) — checkpoints by default, `lfg` for fire-and-forget (decide, log the assumption, continue).
- **Journals** — the Lead, Thinker, Builders and Studio keep a journal (`../bin/role/journal.sh`); after a restart a session reads its pinned notes plus the latest decisions and picks up where it stopped.
- **Models and accounts** (`../conventions/models.md`, `../conventions/roles.conf`, `../conventions/thinker-routing.md`, `../conventions/plan-shape.md`) — per-role models with fallbacks, topic and unit scoring, account picking and limit handling (see above).
- **Notes** (`../conventions/learnings.md`) — every role start spec carries the command that prints that role's per-project notes (`../bin/role/notes.sh`) and the trigger to add one.
- **Project rules** (`../conventions/project-rules.md`) — on tickets, findings, PR text and lessons a repo's own rules beat dev-studio's defaults; you and the plan beat both. dev-studio keeps the coordination rules (never merge, questions through the Lead, one unit per Builder). Your own rules files for a project (`state/<project>/rules/`) rank above the repo and reach every role at start.
- **Shipping** (`../conventions/ship-modes.md`) — per project: `ce-pipeline` (default; the Builder ships via `ce-work` → `ce-simplify-code` → `review-unit.sh` (`ce-code-review`) → PR; the loop then pokes it until the PR is merge-ready), `no-mistakes`, `direct-PR`, or `local-only`. No mode skips the repo's own CI, branch protection or required checks.
- **Sequencing** (`../conventions/sequencing.md`) — the Lead orders its units from the Thinker's plan.
- **Backend** (`../conventions/backend.md`) — terminals sit behind one adapter per backend. A project picks one with `ds up <project> --backend <name>`, and its Studio and squads all use it.
- **Orca notes** (`orca-notes.md`) — durable facts about the Orca backend (the long-poll cap, nested-worker-depth, sender-terminal requirement) and the Orca-source improvement ideas we considered. Read before debugging a runtime stall.
- **Learnings** (`../conventions/learnings.md`) — `ce-compound` writes a project's lessons into that project's `docs/solutions/`, and lessons about dev-studio into this repo's, so both the projects and the orchestrator get smarter.

## Demo board

The README picture (`img/board.png`, and `img/board-full.png` behind its link) is taken from a fake project, never from a live board.
The board reads only `$DS_STATE_ROOT/loop.db`, so `../scripts/demo-board.sh` makes a temp state
root, seeds a fake `loop.db` in it (the `acme-shop` project: three squads, a blocking question,
accounts, machine figures, a brief and events; built the way `tests/board.sh` builds its boards)
and runs the real board against it. It copies no board code, never touches the live state or
real Orca, and removes the temp dir on exit.

- `scripts/demo-board.sh [port]` serves it on `http://127.0.0.1:8791/` (default port).
- `scripts/demo-board.sh --json` prints the board JSON once; `--events` prints the event log's rows.
- To re-take the pictures run `scripts/demo-board-shot.sh` (or `scripts/demo-board.sh --shot <dir>`). It
  serves the demo on a free port, checks in the page that each section (squads, flow, accounts, machine,
  briefs, events) has content and no "Loop down" banner shows, then writes `board.png` (the top, down to the
  Flow chart) and `board-full.png` (the whole page, `checkout-flow` expanded) at 1440 px wide, and stops what
  it started. It needs Node and a headless Chrome, so it is not in `tests/ci.sh`. While it serves,
  `scripts/demo-board-refresh.ts` keeps the temp db's heartbeat fresh, so the board never reads as down.
- `tests/demo-board.sh` keeps it working: it fails when a section (header tiles, Needs you,
  Squads, Flow, Accounts, Machine, Briefs, Event log) has no rows, and checks the run leaves
  the live state and a running board alone.
