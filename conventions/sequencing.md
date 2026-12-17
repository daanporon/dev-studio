# Dependencies and ordering

Work order within a squad is explicit and owned by the Lead, so nothing with an unmet
prerequisite starts (R21).

## Within a squad — the Lead

The Lead owns intra-squad order, from the Thinker's plan (`roles/lead.md`); the loop dispatches
the Builders from it:

- **Independent units run in parallel.** `register-plan` records each unit with its deps, and
  the loop dispatches one Builder per ready unit of an approved plan (`bin/loop/reconcilers/ready.ts`),
  so work that *can* happen at once does — no single-Builder bottleneck. It waits for an account
  with room or a free `max_builders` slot; a testing squad gets no Builders this way.
- **Dependent units wait.** A unit is ready only once every unit it depends on has finished
  (`squad-state.sh <state> ready-units`); the Lead holds one on purpose with
  `set-unit-hold <slug> on --why "<why>"`.
- **The Lead follows up** on every dispatched Builder until the plan is done.

A unit that waits on **another squad's** unit, on a **GitHub PR** or on a **ticket** carries it as an ext dep (a plan line's
`— ext-deps: <squad>/<slug>`, `— ext-deps: <owner>/<repo>#<n>` or `— ext-deps: ABC-12`, or `add-ext-dep`); `ready-units` holds it
until that unit is done, that PR is merged or that ticket is completed.
dev-studio has no Dispatcher, so ordering whole topics against each other stays the operator's: if one
topic genuinely must land before another, spawn the second squad after the first has merged — the
operator sequences that from the Studio.
