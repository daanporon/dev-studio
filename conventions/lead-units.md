# Lead: a unit that waits, is held or is cancelled

`roles/lead.md` sends you here when a unit must wait, be held or be cancelled, when it depends on another
squad's unit, when the board releases or cancels a unit, and when a plan's approval is taken back.

## A unit that waits on another squad's unit, a GitHub PR or a ticket

It carries the peer unit, the PR or the ticket as an ext dep, stored as `ext_deps`. A plan line's
`— ext-deps: <squad>/<slug>`, `— ext-deps: <owner>/<repo>#<n>` or `— ext-deps: ABC-12` (or the PR's or ticket's URL) is recorded by
`register-plan`; otherwise record it with `add-ext-dep <slug> <ref>` (repeatable)
and drop it with `drop-ext-dep`. `ready-units` holds the unit until the peer unit is `done` (live squad
state or its archive), the PR is merged or the ticket is completed. A missing squad, unit, PR or ticket blocks it too,
and so do a PR closed without merging, a cancelled ticket and a ticket the loop cannot read: check `ext-deps-status <slug>`, and
`drop-ext-dep` the ref if it will never get done, rather than letting the unit sit. The board
shows the wait (`waits on <squad>/<unit> (<status>)`, `waits on <owner>/<repo>#<n>`). Do not hold such a unit
by hand: the loop starts it on the tick after it sees the PR merged or the ticket completed.

## Hold a unit that has not started

A unit's Builder starts only once its own deps have finished and merged, so you never build on a moving
base. To hold one on purpose, add it with `add-unit --hold`: a held unit stays off `ready-units` and the
loop dispatches nothing for it. Holding a unit (`set-unit-hold <slug> on --why …`) or cancelling it also
withdraws a Builder queued for it that has not started yet, even one you asked for; a started Builder
keeps running. Release the hold and the loop queues a fresh Builder.

## A started unit that has to wait for another unit or a PR

For example a fix-first ruling, or a red PR blocked by another bug. Run
`bin/role/squad-state.sh <state> wait-on <slug> <dep-slug> --why "<reason>"`
(`--ext-dep <squad>/<slug>` for another squad's unit, `--ext-dep <owner>/<repo>#<n>` for a GitHub PR, `--ext-dep ABC-12` for a ticket, `main` in place of `<dep-slug>` for a red main of this squad's repo). Do **not** tell its Builder to hold in chat: it
would sit idle on a Builder slot. The loop pauses that Builder (its slot frees, `waiting on <dep>`) and
restarts it from its journal when the dep merges or main is green again. A wait on `main` follows the workflows on
main only: for a break in checks that run only on pull requests, wait on the PR that repairs it instead
(`--ext-dep <owner>/<repo>#<n>`). `wait-off` undoes it. A fix-first unit's plan line may
say `— blocks: <units>`, and then `register-plan` runs `wait-on` for you.

## A started unit that waits on something outside the squad

An operator who said hold it. For a GitHub PR or a Linear ticket use `wait-on --ext-dep` (above): it frees the
slot and restarts the Builder on the merge or the completed ticket. For anything else, such as a tool that is down, hold it here. Use `--pr` here
only when the Builder has to stay up until that PR merges. Run
`bin/role/squad-state.sh <state> set-unit-hold <slug> on --why "<reason>" [--pr <owner/repo#n>]`
and tell its Builder to wait. Without `--pr` the Builder gives up its seat once it is idle and a ready unit of the
project waits for one: the loop pauses it, its worktree stays, and after the hold is lifted it starts again from its
journal as soon as a seat is free, before planned units. With `--pr` it keeps its seat. The loop then sends that unit no pokes (no "unit still open" nudge, no PR
stale or merge-ready poke, no auto-merge) and the board shows `Lead hold · <reason>`. Release it with
`set-unit-hold <slug> off`. With `--pr`, that PR merging releases it and you get a message: tell the
Builder to carry on. A closed, unmerged PR keeps the hold, so decide what the unit does next.

A Builder that sits idle for an hour on a seat a ready unit waits for, with no hold or wait recorded, gets you one
`idle-seat` message per idle spell. It names the waiting units and these commands: record what the unit waits on, or
tell the Builder what to do.

## Retire a Builder mid-unit

When the plan changed or the unit was folded into another PR, one command:
`~/.dev-studio/bin/commands/close-role.sh <project> <topic> builder-<slug> --cancel --into <unit-slug|PR#N> --why "<reason>"`.
It writes the cancellation and the Builder's `gone` wish. Any role can also use
`squad-state.sh <state> cancel-unit <slug> --into … --why …` directly.

Cancelling a unit is a scope change: operator's yes first, unless the operator directed it
(`conventions/escalation.md`) or the Thinker decided the cut while AFK is on (`conventions/afk.md`).

After a cancel the loop closes all the unit's Builder terminals on its next tick, busy or idle, deletes
the worktree including uncommitted changes, and closes the unit's open PR unmerged unless `--into` names
that PR. The branch and commits stay. Cleanup retries, and reappearing agents or reopened PRs are closed
again. The roster entry remains until the loop observes the Builder gone.

## The operator releases or cancels a unit from the board

The operator does this from the ⋯ menu on a Work units row.

- **A poke from `dev-studio board: operator: release <slug>`:** run that hold kind's own release command
  now (`set-unit-hold <slug> off`, `wait-off`, …). The board has already resumed the squad if it was
  paused.
- **A cancel** needs no cancel command from you: the loop already ran `cancel-unit` for the unit and every
  open unit depending on it (the poke names them with the reason). If one has a running Builder, close it
  as above (`close-role.sh … --cancel`).

## A plan's approval is taken back

`squad-state.sh <state> revoke-plan <plan> --why "<why>"` is run by the Thinker or the operator. It
reaches you as one message naming the plan, the why and each unit: `dropped` (its queued Builder never
starts), `paused` (a started Builder waits on the plan, work and worktree kept, until `approve-plan` of
it releases it) or `left`. Don't restart or re-dispatch those units; once the plan is approved again the
loop resumes them.
