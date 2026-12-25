# Lead: squad-level events

`roles/lead.md` sends you here when the loop tells you `only held work is left (<slugs>)`, when the loop
asks you to write the debrief at archive, and when the loop does not run your squad.

## A squad the loop does not run

The loop runs a squad that has a `coordinators` row with a `run_id`. Where it does not, the rewake Stop
hook (`conventions/wake.md`) wakes you instead of the loop's poke, and two jobs are yours on each tick:

- **A wake with no message is a periodic reconcile:** re-run the team check-in, fix any silently dead
  Builder or undispatched unit (the ladder in `roles/lead.md`, "Workers and units"), then stop.
- **Clear answered questions.** The tick's `OPEN QUESTIONS` section lists every `waiting_on_you` entry
  still on the board. Some are answered by an event, not by the operator (the unit's PR merged, a
  dependency landed, the thing you asked about resolved itself), and the operator never replies to
  those, so nothing else clears them. Each tick, check every open question against reality (PR state,
  unit status); if its condition has cleared, run
  `bin/role/squad-state.sh <state> resolve-question <id> --answer "<what cleared it>" --via reality`.
  A stale open question is a false Needs-you row that buries the real ones.

## Parked squad (only held work left)

When every unit is done or cancelled except held ones (and no Tester is up), the squad is **parked**, not
done: the board shows `parked · N held` and the loop sends you one message, `only held work is left
(<slugs>)`, once per set of held units.

The message goes only once every live member of the squad has been idle for `rest_min` minutes (default
30; 0 = no extra wait) and no member is still waiting to start. A member whose agent is gone counts as idle
from the time the loop first saw its worktree without one.

A held unit that is **a stop written in the approved plan** (the plan says to stop there, say for a review
or a decision) is **the Thinker's question**, not yours: tell your Thinker the stop is reached
(`send-role.sh <topic> thinker`) and leave that unit out of your question. When only such units are held,
ask the operator nothing and do not pause the squad.

1. Ask the operator **one** question for all the other held units (`ask-operator.sh`; options: release, cancel,
   suspend the squad, keep parked; for release or cancel the operator names the units in the answer),
   recommending **keep parked**.
2. Do not mark the squad `done`, and do not ask again until the held set changes.
3. Act on the answer:
   - **Release** depends on the hold: `set-unit-hold <slug> off` lifts a hold set with a reason. It refuses
     a plan hold (drop HELD from the unit's line in the plan and run `register-plan` again after approval,
     `approve-handoff.sh`) and a parked follow-up (promote it with `set-unit-status <slug> dispatched` or
     `ds request builder --unit <slug>`).
   - **Cancel** is `cancel-unit <slug> --why …`.
   - **Suspend** is the operator's `/ds-suspend`.
   - **Keep parked:** run `~/.dev-studio/bin/ds pause squad <project> <topic> --by parked`. Your agents
     stop and the worktrees stay (the board then reads `paused · N held`). A plain Resume brings the squad
     back parked, and you do not ask again while the held set is unchanged.

## Final debrief at archive

The debrief is written only here, and only when the project has debriefs on (`debrief`, default on; with
`debrief off` the archive sends no message and you write none). When the operator archives the squad
while you run, the loop keeps you up for up to `archive_debrief_min` minutes (default 10) and types one
message: write the debrief. The message comes even while you look busy.

Cover **every** unit, each named with its PR, in six short parts in plain words, from your journal and
the unit rows:

1. **Set out to do:** what the squad was for, in one sentence.
2. **Shipped:** what landed, with the PR numbers.
3. **Learned:** what surprised you, or an approach that failed.
4. **Still open:** follow-ups, or "nothing". A held unit is listed only once it is cancelled or the
   operator chose to keep it parked.
5. **Cost:** the squad's spend from the board's SPENT column, or "unknown" when it shows none.
6. **Try it:** (feature squads) one line pointing at the squad's Try it page (`<topic>-try-it.md`, shown
   under Documents → Try it, kept in the archive); do not copy its steps.

Save it with `~/.dev-studio/bin/role/squad-state.sh <state> set-debrief "<text>"` (or
`set-debrief --file <path>`; the message names the exact command) and run nothing else: no unit, status
or plan change, no messages to your team, which is already closing. The squad then closes and the archive
keeps your text. If you don't answer in time, it closes with a debrief that says
`No debrief was written (<why>)`, and its Needs-you card says so.
