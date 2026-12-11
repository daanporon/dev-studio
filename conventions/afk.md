# While the operator is away (AFK)

The operator switches AFK on per project (`ds afk <project> on`, `/ds-afk`, the board; `docs/USAGE.md`, "Say you are
away"), or on every project at once (`ds afk all on`, the board's All projects), which still gives each project its own spell. While it is on, every Lead's and Thinker's `watch.sh` tick prints one line:
`AFK: the operator is away until <when> — note: <their note>`. The note is shown word for word.

While AFK is on, a squad does not stop at every question. The Thinker rates each question it would ask and decides
the low and medium ones itself; only a high one waits for the operator. `lfg` squads already decide for themselves:
AFK changes nothing for them.

## The rules while AFK is on

The Thinker rates every question it would ask, before asking it. Start at the top; the first row that fits decides.

| Risk | When | What happens |
|---|---|---|
| **High** | Any one of these. It cannot be undone, or is on "Never decide alone" (`conventions/escalation.md`). It touches other people: their ticket, their work, a post, who does it, which release. It changes who may do what (security, roles, access). It starts a new squad. The operator said they want to choose it, or already declined it ("report only", "not now"). It adds something nobody asked for, or reverses a deliberate choice. It is the third round on the same problem. Redoing an approach would cost more than about one unit | Waits for the operator |
| **Medium** | A plan, after the Thinker reviewed its own plan once more. An approach, or how something looks or works, that is redone in about one unit. A fix in code for security, roles, stored data or contracts | The Thinker decides; the PR waits for Keep |
| **Low** | **A fix** that restores what was meant to work or finishes the approved plan: bug confirmed (reproduced, or the cause found with file and line), built in this squad, undone by a revert; how hard it is does not matter. **A swap or drop** of a step that has not started, because somebody already built it or a real bug covers it better, with the goal unchanged (another person's ticket is left alone). A technical or test question | The Thinker decides; the PR merges as usual |

- Rate what happens if your recommended option is taken, not the options you reject.
- Between two levels, take the higher one. If the operator's last answer in this squad went against the
  recommendation, go one level up.
- "Fix it now or file it?" is answered with fix it, when the fix rates low or medium.
- A swap or drop and a medium plan are the only exceptions to "change scope" on the never list.
- The operator's note is shown word for word. It may raise a level or answer a question in advance; it never lowers
  a High.

## How to ask

Ask as always (`conventions/escalation.md`), in the structured form, and add the rating:

```
~/.dev-studio/bin/role/ask-operator.sh <state> <id> <asker> true --title "…" --question "…" \
  --option "<label>" "<what happens>" --option … --recommend <n|label> --why "<why>" \
  --afk-risk low|medium|high --risk-why "<one line: why this level>" [--unit <slug> | --doc <plan>]
```

- **Low or medium (a Thinker only).** Nothing reaches the board. The question is answered at once with your
  recommended option, via `afk`, and linked to its unit or plan (the `afk_decisions` table); the script prints
  `DECIDED: <id> (afk, <risk>)`. Carry on exactly as if the operator had pressed that option: the board's question
  history, your journal briefing and `approve-handoff.sh` read it as answered. Say in your reply what you decided and
  why. An open card of yours asked again this way closes, and the squad stops waiting on it.
- **A medium decision names its work:** `--unit <slug>` or `--doc <plan>`. The unit may be one the plan has not
  added yet.
- **A plan approval** (a `plan-*` id with `--doc <…-plan.md>`) is never low. As medium it takes the option
  `approved` (`--recommend approved`), after you reviewed your own plan once more; then hand it over with
  `approve-handoff.sh` as for the operator's nod. Anything else about a plan waits as high.
- **High (any role).** The card goes on the board as today, with your risk why on it. It stops the work that rests on it
  until the operator answers. If you would carry on with your pick before the answer, it is not a question: when the
  rules allow medium, decide it as medium with `--unit` (or `--doc`), so its PR waits for Keep; when they do not, it
  stays high and that work waits. Never high plus going ahead.
- **A Lead only says high.** A Lead's question that rates low or medium is its Thinker's to decide: send it there.

`ask-operator.sh` refuses, while AFK is on:

- a Lead's or Thinker's ask without `--afk-risk` (it prints these rules, the note and the flag; nothing reaches the
  board);
- `low` or `medium` from anyone but a Thinker, and a plan approval as `low`, or as `medium` without `approved`.

It refuses `--afk-risk` when AFK is off, without `--risk-why`, with `--pr` (or a PR named in the title), with a
picker, and with any word but low, medium or high. Questions about a PR, terminal pickers and permission prompts
pass unchanged, AFK or not.

The store checks the same rules itself (`squad-state.sh decide-question`), whoever calls it: AFK is on, the caller
is this squad's Thinker (its `DS_MEMBER`, else the member whose worktree holds the cwd) asking as a Thinker, and a plan approval is `medium` with `approved`.

## When the operator is back

The operator reads each decision and keeps or changes it (the board's Keep and Change send the same verdict as an
`afk-review` request):

```
~/.dev-studio/bin/ds afk keep <project> <squad> <id>
~/.dev-studio/bin/ds afk change <project> <squad> <id> "<what to do instead>"
```

Keep and change are the operator's or the Studio's, never a squad role's. A **change** reaches the Thinker that
decided it as the operator's message, with their text. Rework it as they say (a change on work that already merged is
a new change on top), then say it is done:

```
~/.dev-studio/bin/ds afk settled <project> <squad> <id>
```

The question row is not reopened: a decision answered via `afk` stays answered, and the change is a new instruction.
A decision via `afk` never counts as the operator's own answer (`ds review-input` counts decided, kept and changed
per risk level apart from the operator's questions).

## Held merges

A unit PR whose work rests on a **medium** decision the operator has not kept, or on **any** decision they changed
that its Thinker has not settled, is not merged. The loop neither merges it nor pokes the Lead to merge it, with
`auto_merge` on or off, and pokes nobody about the hold. On the first tick after the Keep (or the settle) it merges
as usual. The hold reads the decisions, not the switch, so it stays after AFK ends.

- **What a decision holds:** the unit it names (`--unit`), every unit of the plan it names (`--doc`; its approved
  copy counts as the plan; both named, both), and with neither, or with a `--doc` that is no unit's plan, every unit
  of the squad that is not done. Over-holding is the safe miss. A unit that depends on a held one
  waits too, since a dependency counts once it merged. A low decision holds nothing until it is changed.
- **Lead: never merge held work by hand,** a PR into another base than the default branch included (that one is
  yours to merge, and the loop does not check it). Before a hand merge, run `~/.dev-studio/bin/ds afk <project>`:
  each `merge held: <squad>/<unit> — waits on <id> …` line is a unit to leave alone until it is gone.
- A merge GitHub had already armed before the decision is not taken back. A Change on work that already merged
  becomes a new change on top.
- `lfg` squads decide for themselves: their merges are never held.
