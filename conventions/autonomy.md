# Autonomy and checkpoints

A squad runs at one of two autonomy levels, chosen at spawn with
`bin/commands/spawn-squad.sh --autonomy checkpoints|lfg` (default `checkpoints`), recorded
in the squad state file, and shown on the board.

## Default: autonomous to checkpoints (R16)

The squad runs on its own and stops at natural checkpoints for the operator's
nod. A checkpoint that needs the operator is a question on the board — the board is where
they live, not the Lead's terminal — raised with `ask-operator.sh` (the id is the asker's own;
a plan approval uses `plan-<short-name>` and adds `--doc <plan-path>`):

```
~/.dev-studio/bin/role/ask-operator.sh <state> <id> <asker> true --title "<the decision>" --question "<how to resolve it>" --option … --recommend <n> --why "<why>"
```

It sets `waiting-on-you`, queues the question, pings, and prints an `ON BOARD` receipt. The
operator sees it under **Needs you** on the board and answers there or in the asker's
terminal (`conventions/escalation.md`). The asker then runs
`squad-state.sh <state> resolve-question <id> --answer "<answer>"`, which moves the status
back to `running` once no question is open. Never leave a decision only in the Lead's
terminal — if the operator has to read a worktree to find it, the board has failed its one job.
(`orch.sh` still has the `gate-create` and `gate-resolve` verbs, but checkpoints are not raised
with them: the board does not read Orca gates.)

The checkpoints:

1. **plan approval** — **the Thinker** owns this one: after it saves the plan it asks the
   operator for approval with `ask-operator.sh` and **waits**, and only hands the plan to the
   Lead once approved (`roles/thinker.md`). So the Lead always receives an already-approved plan;
   it does not ask again. Under `lfg` the Thinker skips the nod and hands straight over.
   With the project's `plan_self_start` on, a small plan that does only what the operator picked starts by itself (below).
2. **the loop's PR questions** — once only human gates remain on a PR (a review, sign-off or
   waiver), the loop asks the operator itself; no role asks about a PR (`roles/lead.md`). Tests
   green is not a checkpoint of its own: it is part of merge-ready, which the project's ship
   mode reaches first (`conventions/ship-modes.md`).
3. **merge** — the operator chooses how unit PRs merge with the `auto_merge` limit
   (`conventions/ship-modes.md`).
4. **"Never decide alone"** — the calls in `conventions/escalation.md` that are the operator's
   in every mode.

## `lfg`: fire-and-forget (R17)

`lfg` mode skips the plan approval. The loop's PR questions, the merge by `auto_merge` and the
"Never decide alone" list still apply. When the squad hits a would-be-blocking
question of its own it does not wait: it decides, logs the assumption
(`bin/role/squad-state.sh state/<label>/squads/<topic>.json log-assumption "<decision>" "<rationale>"`),
and continues. The logged assumption shows on the board for after-the-fact review.
The Thinker's start triage (`roles/thinker.md`, step 0) follows it: its `direction` question becomes
an assumption (its own recommendation) instead of a wait.

`lfg` does **not** cover the "Never decide alone" list in `conventions/escalation.md`
(closing the squad, merging or closing a PR, force-push, deleting outside the retire flow,
parking or scope changes, cost/secrets/access, anything not reversible). Those still go to
the operator with `ask-operator.sh` — non-blocking where the rest of the work can go on.

## While the operator is away (AFK)

With the project's AFK on, a `checkpoints` squad's Thinker decides its low and medium questions itself and only a
high one waits for the operator; a Lead says only high (`conventions/afk.md`). A medium plan is the Thinker's
own approval. `lfg` squads: AFK changes nothing.

## A small plan that starts by itself

With `plan_self_start` on (off by default, per project) a `checkpoints` squad's Thinker may start a small plan on a direction
the operator picked on the board: `ask-operator.sh … --self-start "<line>" --direction <id>` (`roles/thinker.md`). The store
checks every condition (`docs/USAGE.md`, "Small plans that start by themselves"); when one fails, the same call asks the operator.
It is not the operator's approval: the answer is recorded via `self`, and no role says or writes that they approved it.

Nothing waits for their OK. **Stop it** on the card takes the approval back, drops queued Builders, pauses running ones and holds
the plan's open PRs in every autonomy, `lfg` included. Only the operator approving the plan again, or cancelling its units, releases
them; no role does it for them.

## The one rule both modes share

Either way, the Lead keeps the squad state file current (R7) — including an `lfg`
squad — so the board never goes dark on a squad, which is the whole point.
