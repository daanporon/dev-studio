# How standing agents wake

A standing agent (a Lead, a Thinker, the Studio) has to act on things that arrive when it
isn't looking: a message in its inbox, a worker that died silently. An LLM can't hold a
foreground loop open forever, so "just watch in a loop" is not enough — the loop stops when
the turn ends. So something outside the turn wakes it: on a squad the dev-studio loop runs, the
loop's poke; on a squad it does not run, Orca's push plus the rewake Stop hook. The Studio has the
rewake hook, and the loop also types a few lines into it (such as a reload).

## Two wakes: Orca's push-on-idle (primary) + a poll-with-gaps Stop hook (fallback)

Which one wakes a Lead depends on who runs its squad:

| Squad | Wakes the Lead | Rewake hook |
|---|---|---|
| The loop runs it (a `coordinators` row with a `run_id`) | the loop's poke for new message rows ("N new messages for you", `bin/loop/reconcilers/messages.ts`) | off: `bin/hooks/rewake-hook.sh` `loop_squad` exits at once |
| The loop does not run it | Orca's push, plus the Stop hook below | on |

**Never park in `check --wait`.** Orca caps concurrent long-polls at **16** (half its 32-slot
connection budget), and a `check --wait` is a long-poll. A hook that sat blocked in one held a
slot **per agent, continuously** — with ~17 agents that alone exceeds 16 (`runtime_busy`), and it
also **disabled Orca's free push** (Orca treats a parked unfiltered waiter as "this mailbox is
owned, don't push"). So we don't park; agents idle at their prompt holding **zero** slots.

On a loop root (U276) every message is a `loop.db` row (`ds msg`): the loop writes a worker's Run
mail to its Lead as one, wakes the receiver with one poke per batch, and `watch.sh` reads and acks the
rows; nothing below reads an Orca inbox there. The two wakes below are for a squad the loop does not run.

1. **Orca push-on-idle (primary, zero-cost).** When mail arrives and the agent is sitting idle,
   the Orca runtime types its inbox command into the agent's terminal and submits it —
   a push that holds no slot. The agent wakes, reads the message, handles it. This is confirmed
   working for Claude Code agents (verified live). It only fires when the agent is **idle** and
   its pane is **Run-bound or Dispatch-owned** — which dev-studio agents already are (the Lead
   `run-use`s its Run; every other role is a `worker-start` dispatch).
2. **The asyncRewake Stop hook (fallback).** After the turn ends it does a **non-blocking peek**
   (`watch.sh --poll`, a short RPC that holds no slot) then **sleeps** a gap (default 20s), looping
   over its window. It **exits 2** the moment a peek finds a real message — waking the same session
   (no new session, nothing piles up). Between peeks the agent is idle, so push can wake it first;
   the peek just catches anything Orca didn't push. On a long window with nothing, a Lead exits 2
   once to reconcile (catch a silently dead Builder); every other agent gets a short keepalive
   turn that re-arms the hook (below).
   A Lead's peek also wakes it when a Builder has **sat** idle 15m+ (and again at 45m) with
   its unit not done — once per stage, so a sitting Builder costs two Lead turns, not a
   drumbeat (`roles/lead.md`). On a squad the loop runs, the loop dispatches ready units'
   Builders itself (`bin/loop/reconcilers/ready.ts`).

`bin/hooks/arm-rewake.sh <worktree_id> -- <watch-args>` installs it (writing
`<worktree>/.claude/settings.local.json` with `asyncRewake: true` + a long timeout);
`bin/hooks/rewake-hook.sh` is the hook body. One mechanism, every standing agent, differing only
in what it watches:

| Agent | Watches | Armed by |
|---|---|---|
| Lead | its squad Run | `arm-rewake <lead_wt> -- <project> <topic>` |
| Thinker | its own worktree inbox | `arm-rewake <wt> -- --worktree` |
| Studio | its own worktree inbox + `requests/_studio/` | `up.sh` → `arm-rewake <studio_wt> -- --worktree --requests <label>` |
| every other worker (Builder, Tester, …) | its own worktree inbox | `arm-rewake <wt> -- --worktree` |

It is armed from outside (never by the agent itself — a wedged agent never reaches its own
arm step). On a loop root only `up.sh` arms it, for the Studio: the loop starts squad members
without it and wakes them with its own poke, and the hook exits at once on a loop squad. The
squad rows are for a squad the loop does not run. There is no heartbeat, no clock, no `automations`.

**Everyone stays wakeable while they have work; a finished Builder goes dark.** On the long
window elapsing with no message, an agent **re-arms** (exits 2 → a brief turn → stops → a new
hook), so it stays wakeable indefinitely — a Lead also reconciles, a Thinker/Studio/working
Builder just re-arms. The one exception: a **Builder whose unit is marked `done`** exits 0
and goes dark (its work is finished — `arm-rewake … --done-check <state> <wt>` gives the hook
the unit to check). So a Builder waiting on a dependency stays pokeable in the SAME session
(no churn); only a done Builder sleeps, and only a genuinely-gone worker needs `restart-role`.

## The picker hook (terminal pickers onto the board)

A second hook pair lives next to the rewake Stop hook in every squad role's worktree
(`.claude/settings.local.json`): PreToolUse + PostToolUse with matcher `AskUserQuestion`,
armed by `bin/hooks/arm-picker.sh <wt> <state> <role>`. Every member start and resume the loop makes
arms them in the member's worktree before the agent launches (on Orca `bin/backend/orca.ts`, on the
other backends `bin/loop/core/actuator.ts`, on a side host `bin/link/channels/contract.ts`), and
`reassert-roles.sh` re-arms each live squad role (`/ds-update`, through the loop's `reassert-roles`
request). A Codex or Muse that Orca launches itself on Orca is not armed at start.
The Studio is not a squad role and is never armed. Both entries carry `timeout: 15`.

- **Pre** (`bin/hooks/picker-hook.sh pre <state> <role> <wt>`) copies its hook JSON to a temp file,
  queues a `picker-…` entry through `ask-operator.sh` **detached**, and exits at once — backend
  latency never delays the picker. It skips when the question is already queued: a blocking
  entry for this worktree (the role asked through `ask-operator.sh` first), or a picker
  question whose text contains a queued entry's title (`/ds-q` and the Lead's engage flow
  start each picker question with the title). It resolves any earlier `picker-…` entry for the
  worktree first — a role has at most one live picker.
- **Post** (`… post …`) resolves the `picker-…` entry once the picker records an answer — but
  only an entry with `source:"picker"`, so a picker the pre hook skipped never clears someone
  else's question.
- **Board answers** go in as keystrokes, never prose: the board server files an `answer` request and
  the loop's answer fulfiller (`bin/loop/fulfil/answer.ts`) types it: a digit with no
  Enter (`$BACKEND keys`) picks that option, free text is the "Type something." digit then
  the text, then Enter as its own send (Orca refuses text + Enter in one send while a picker
  shows) — prose + Enter into a live picker would select the highlighted option.
  The server first checks the state observer's picker mirror (`observed_pickers`; a closed or
  unknown picker gets nothing, 409) and the fulfiller checks the transcript for a `tool_result` on
  the entry's `tool_use_id` before each key; the server refuses a multi-question or multiSelect picker
  (`picker_answerable:false` — "answer it in the terminal"), and leaves resolving to Post.

**Safety-check prompts** use a third entry, `PermissionRequest` with matcher `*` (`… permission …`,
armed the same way, `timeout: 15`). A role runs with permissions skipped, so the prompts left are
Claude's safety checks. The hook returns no decision and queues a `picker-…` entry with
`picker_kind: "permission"` holding the command or file change, even beside an open blocking
question. The board shows it; for a Bash or file-tool prompt it can show in full the operator
answers Yes or No there (the answer fulfiller presses the digit only while the screen still shows
that prompt), otherwise it sends them to the role's terminal. The loop's picker sweep clears the
entry once the call has a result or the role stops waiting (`docs/scripts.md`).

Like rewake, the hooks always exit 0 and print nothing to the agent: a hook failure must
never block the picker. Detached-run output goes to `state/<label>/picker-hook.log`.

## After a compaction (re-read hook)

A compaction leaves an agent's role rules as a summary, so every squad role's worktree also carries a
`SessionStart` hook with matcher `compact` (`bin/hooks/compact-reread-hook.sh <role>`, armed by `arm-picker.sh` with
the picker hooks). Right after Claude compacts, from the loop's `/compact` or its own auto-compaction, the hook
prints a line telling the agent to re-read `~/.dev-studio/AGENTS.md`, its role file and its project's rules files
(and its journal briefing), and clears the worktree's `_instr-seen` record, so the next `watch.sh` tick says
`INSTRUCTIONS: changed (context compacted) — re-read …` instead of `unchanged`. A `/clear` is not matched: the brief is
sent again after one. An agent without the hook (a Muse fallback) gets the same tick line when the loop's own
`wake:compact` episode for its worktree is newer than the record. The Studio is not armed.

## The broad-kill guard (Claude only)

A third hook lives next to the picker pair in every squad role's worktree
(`.claude/settings.local.json`): PreToolUse with matcher `Bash`,
`bin/hooks/no-broad-kill-hook.sh`. It blocks a command that runs `pkill`, `killall`, or
`kill` fed by `pgrep`/`pidof` (not `kill <pid>` or `kill %job`) — exit 2 with a
reason naming `ds stop-mine`, the worktree-scoped way to stop your own processes
(`bin/commands/stop-mine.ts`). The same hook blocks skipping git hooks outside quotes: `--no-verify` on `commit`, `push`, `merge`, `rebase`, `am`, `cherry-pick` or `revert`, `git commit -n`, `git -c core.hooksPath=…` and `git config core.hooksPath <value>` (reading it is allowed) — exit 2 with a reason that hooks are the project's checks, to fix what they report or ask the Lead. It also blocks moving the host checkout (the real path of `~/.dev-studio`, shared by every squad): `git pull`, `reset`, `checkout`, `switch`, `merge`, `rebase`, `restore`, `clean` and `stash` aimed there by `git -C`, by an earlier `cd` in the same command, or from a payload `cwd` inside it; the reason names `/ds-update`, and reading it (`fetch`, `show`, `log`, `diff`, `status`) passes. It is armed with the picker hooks (above: every member start and
`reassert-roles.sh`); the merge is idempotent and keeps foreign Bash entries.
Unlike the picker hooks it *does* block: exit 2 is the documented Claude Code
PreToolUse refusal, and anything the guard cannot parse it allows (exit 0), so a
guard failure never stops legitimate work.

Codex and Muse have no per-worktree blocking hook dev-studio controls — their
hooks are Orca-owned global files (`~/.codex/hooks.json`,
`~/.orca/agent-hooks/muse-hooks.json`) whose handlers always exit 0 — so on those
agents only the role rule (`roles/builder.md`, `AGENTS.md`) and `ds stop-mine` apply.

## What makes it work (host facts)

Rewake rests on two Orca/Claude-Code facts, both **confirmed on the host**:

1. a `worker-start` session honors the worktree's `.claude/settings.local.json` Stop hook;
2. this Claude Code build supports `asyncRewake`, so a Stop hook can run after the turn ends
   and its **exit 2 wakes the idle session** (verified live: a message woke an idle Lead).

If a worktree is on a remote host whose filesystem isn't local, `arm-rewake` can't write the
file and prints a notice (a no-op) — arm it on the host where the worktree lives.

## The agent loop, with rewake

Every standing agent does the same thing on each wake: **pull once, handle, ack, stop.**
It does *not* sit in a long blocking `watch.sh` call or re-run ticks forever — it handles
what's in the inbox and ends its turn; the hook re-arms and wakes it on the next message.
A woken agent must **ack** a message it handles (`watch.sh … --ack <id>`) or the same
message re-wakes it (the hook backs off, then retries, rather than spinning or going dormant).

The wake banner prints the full message plus the exact commands to run: a `READ:` line
(`watch.sh <same args> 4000`) and an `ACK:` line (with `--ack <id>` when the peek carried
one). If the re-read comes back empty, Orca's push already delivered it — handle what the
banner printed and ack. Bodies are never truncated (a long body costs context; that is
accepted). To re-read an already-consumed message, add `--all` to any `watch.sh` shape
(`inbox-all` / `inbox-all-self` underneath) — it prints the whole inbox with no `ACK-ID`.

## Loop messages (`ds msg`)

On a root the loop owns, `send-role.sh` and `send-peer.sh` write one `messages` row in loop.db
(U45), not Orca mail. The `messages` reconciler wakes the receiver's live worktree with one
`wake()` poke per batch of new rows ("N new messages for you", with their text when short), under wake()'s
rules: a busy Claude member is still poked, a gone, paused or limited one is not and its rows
wait. The rows are written `sending_at` before the poke and `delivered_at` after it; a poke Orca
refused is retried on wake()'s doubling gap, and a row a loop crash left sending is settled
delivered after `DOUBT_S` (120 s) rather than poked again. The receiver reads with `ds msg inbox`
(also listed by `watch.sh --worktree`) and acks with `ds msg ack <id>`; acking does not wake anyone.

**Short messages arrive with their text** (reduce-token-spend U1). When the whole poke fits 2,500
characters, it carries every message in full, so the receiver starts on them without a read call:
a sender line (`#<id> [<kind>] from <squad>/<role> — <subject>`) above each body, and every body
line starting with `| ` (the text of the sender named above it; the operator only for an operator question),
so no body line can read as the operator's board line
(`dev-studio board, the operator says: …`); control characters are stripped. A longer batch, or
one holding a `ticket` or `threads` message (those quote people from outside), keeps the listing
that points to `ds msg inbox`. Either way the rows stay unread until the receiver acks or answers
them (`ds msg reply` marks the message read), so the chase below still works; the poke says to
reply or ack in the same turn as the first action on a message. `ds msg inbox --ack` prints the
unread messages and marks exactly those read, never a row that landed while they printed. The
chase (`msg_chase_min`) is built by the same text builder, so it carries the bodies too.

## The loop and watchdog

`bin/host/install.sh` installs the loop for every project together (a systemd user unit where
there is a user session, a LaunchAgent on a Mac with a desktop login) and a crontab line running `bin/loop/loop.sh --ensure` every minute. `--check` fails if migrated state or
the watchdog is missing. The loop owns liveness, PR changes, merge completion,
ready-unit messages, limits, compaction, spend and cleanup. Its durable observations
and episodes are in `state/loop.db`; runtime limit and spend files are under
`state/<label>/loop/`. The board reports a stopped or stalled loop, and the watchdog
restarts it. Historical switch and rollback evidence remains in `docs/runbooks/loop-switch.md`.

## How this compares to firstmate

firstmate runs a dedicated hook-armed watcher process plus a supervision daemon — a lot of
machinery, because it supports ~14 harnesses. dev-studio needs far less per agent: on a squad
the loop runs, one host-wide loop pokes the agent; elsewhere Orca's push is the wake, and the
asyncRewake Stop hook's `watch.sh --poll` peek *is* the watcher, in the agent's own
session. Same outcome — wake on work, not on a clock — with a fraction of the code.

## Paused roles

Durable project, squad and member pause intents suppress ordinary wake, assignment, rebind,
restart, phase, compaction and retirement paths. The loop delivers one generation-bound pause
control instruction through an idempotent prompt to the exact live agent terminal, including
an idle standing role whose dispatch is done. The role finishes its current local work and
runs the supplied journal checkpoint helper; only matching acknowledgment plus positive idle
permits agent terminal closure. Shells and loop/Studio control terminals remain.

After confirmed delivery the loop only observes the checkpoint and closure; it sends no
reminder turns. Paused Lead mail remains queued with its retry clocks frozen. Dependency
waits use observed tracked units/PRs and explicit human holds, never agent polling. Resume
clears intent and invalidates pending closure; the loop starts unfinished roles fresh from
their retained journals. Capacity waits remain Resuming with a reason.
