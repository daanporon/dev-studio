# Autonomy and checkpoints

A squad runs at one of two autonomy levels, chosen at spawn with
`bin/commands/spawn-squad.sh --autonomy checkpoints|lfg` (default `checkpoints`), recorded
in the squad state file, and shown on the board.

## Default: autonomous to checkpoints (R16)

The squad runs on its own and stops at natural checkpoints for the operator's
nod. A checkpoint that needs the operator is a question on the board — the board is where
they live, not the Lead's terminal — raised with `ask-operator.sh` (the id is the asker's own,
e.g. `plan-<short-name>`):

```
~/.dev-studio/bin/role/ask-operator.sh <state> <id> <asker> true --title "<the decision>" --question "<how to resolve it>" --option … --recommend <n> --why "<why>"
```

It sets `waiting-on-you`, queues the question, pings, and prints an `ON BOARD` receipt. The
operator sees it under **Needs you** on the board and answers there or in the asker's
terminal (`conventions/escalation.md`). The asker then runs
`squad-state.sh <state> resolve-question <id> --answer "<answer>"`, which moves the status
back to `running` once no question is open. Never leave a decision only in the Lead's
terminal — if the operator has to read a worktree to find it, the board has failed its one job.
(Where the loop runs, don't open an Orca gate with `orch.sh gate-create`: it needs a terminal
bound to the Run, which is the loop's pane, and the board does not read Orca gates.)

Default checkpoints:

1. **plan drafted** — **the Thinker** owns this one: after it saves the plan it asks the
   operator for approval and **waits**, and only hands the plan to the Lead once approved
   (`roles/thinker.md`). So the Lead always receives an already-approved plan; it does not
   re-gate it. Under `lfg` the Thinker skips the nod and hands straight over.
2. **tests green** — the Builder's work passes.
3. **PR ready** — fired **after** the project's ship mode runs
   (`conventions/ship-modes.md`), so under `no-mistakes` the pipeline is already
   green when the operator is asked. The loop asks any PR review, sign-off or waiver
   question itself; no role asks the operator about a PR (`roles/lead.md`).

## `lfg`: fire-and-forget (R17)

`lfg` mode raises **no** checkpoint questions. When the squad hits a would-be-blocking
question it does not wait: it decides, logs the assumption
(`bin/role/squad-state.sh state/<label>/squads/<topic>.json log-assumption "<decision>" "<rationale>"`),
and continues. The logged assumption shows on the board for after-the-fact review.
The Thinker's start triage (`roles/thinker.md`, step 0) follows it: its `direction` question becomes
an assumption (its own recommendation) instead of a wait.

`lfg` does **not** cover the "Never decide alone" list in `conventions/escalation.md`
(closing the squad, merging or closing a PR, force-push, deleting outside the retire flow,
parking or scope changes, cost/secrets/access, anything not reversible). Those still go to
the operator with `ask-operator.sh` — non-blocking where the rest of the work can go on.

## The one rule both modes share

Either way, the Lead keeps the squad state file current (R7) — including an `lfg`
squad — so the board never goes dark on a squad, which is the whole point.
