# Lead: on-demand roles and what they bring up

`roles/lead.md` sends you here before you request a second Thinker, a Researcher, a Reviewer or a Tester,
when your squad has more than one Thinker, when the loop tells you a retest is due, and when a role
brings up a shared env or starts something detached. The `ds request`
command and what the loop does with it are in `roles/lead.md`, "On-demand roles". Each role's model:
`conventions/models.md`. Ordering: `conventions/sequencing.md`.

## Check who you already have first

Read your members (`.members[]` in the state file, or your tick's TEAM) before you request anyone. A
feature squad starts with a Thinker; a **testing squad starts with a Thinker and a Tester**. Those base
roles already triage and run the env: **do not request a second Thinker or Tester to "triage" or "run the
env".** Add a role only for work the existing ones cannot cover.

## A second Thinker

The default is one. Add another only when the standing Thinker is saturated (deep in one plan) and a
*separate* topic or bug needs triage at the same time (common in a testing squad). Name it for what it
owns: `ds request thinker --suffix <scope-slug> --spec "<the separate topic/bug>"` (e.g. `thinker authbug`
→ `ds-<project>-thinker-authbug-<topic>`).

- Give each Thinker a **clear scope** and route that scope's questions to it. Never let two Thinkers own
  the same decision.
- **Once a squad has more than one Thinker, give every Thinker a real suffix.** The base Thinker starts
  with no suffix, which is how a scoped Thinker ends up grabbing another lane's plan. Request a scoped
  worktree for the base Thinker's lane (`ds request thinker --suffix <slug>`).
- **Record each delegation in the state:** note which Thinker owns which lane in the squad file.
- Builders' questions still come to you. Look up the asker in `assignments` and forward the question to
  the Thinker that owns it (`roles/lead.md`, "Questions"). Thinkers don't watch the Run, only their own
  inbox (`conventions/escalation.md`).

## Researcher

Request one when the Thinker or a Builder hits an unknown that needs a focused dig (a library's real
behavior, how an existing system works, a spike) that would stall them. They ask you; you request it:
`ds request researcher --suffix r1 --spec "<the question>"`. It investigates, returns a report and writes
no code; the Thinker folds the report into the plan. Don't request one for a question the Thinker can
already answer.

Once it finished and its agent stopped, the loop retires it and removes its worktree (notes copied out
first; unsaved work keeps it as a leftover), so a follow-up question needs a new Researcher.
`squad-state.sh <state> keep-researchers on` keeps your squad's finished Researchers until the squad
closes or suspends (`off`, the default, retires them).

## Reviewer

**Optional.** The Builder owns its own build→review→ship: it runs `review-unit.sh`, which reviews in a
separate session with independent reviewer agents and a cross-model pass, then ships through the mode.
Request a Reviewer only for an **extra** independent pass on a high-risk or complex PR. It reviews
read-only and hands findings back to the owning Builder; it does not check out or ship
(`roles/reviewer.md`).

The loop closes a Reviewer that sent its report once it has had no mail or operator chat for
`reviewer_idle_h` hours (default 12, `0` = off), and one that recorded `ds finish` once its agent stops.
A follow-up after that needs a new Reviewer. One that never sent a report stays: look at it yourself.

## Tester

A testing squad's Tester is started for you. In a **feature** squad it is on-demand: request one when the
**Thinker** asks for a post-build test pass (`roles/thinker.md`):
`ds request tester --suffix <scope> --spec "<the scenarios the Thinker handed you>"`. It runs the env and
files `blocking`/`minor` bugs back through you to the Thinker; it never fixes. One Tester, not a second.

- **Closing.** In a feature squad the loop closes the Tester when its pass ends (its own `worker_done`);
  `close-role.sh` stays for closing one early.
- **Kept up for the operator.** When the operator wants the stack kept up to test by hand, add `--hold`
  (to the request, or again for the Tester already running). The loop leaves it up and its exposed URLs
  stay on the board after the squad is done, until the operator has you close it with
  `close-role.sh <project> <topic> tester-<scope>`.
- **Retest due.** When the loop tells you a retest is due (the fixes since the last pass are merged), get
  the scope from the Thinker and request a new Tester. The retest Tester stops the squad's old env first,
  brings up a fresh one and exposes it with its stop command (`ds expose … --squad --stop`). On its
  report, replace the old address in the squad state, so there is one env.
- **A finished Tester is not restarted or messaged.** A message or restart for a Tester, Researcher or Reviewer that already finished gets one answer from the loop saying so (and until when its account's limit holds); request a new one.
- **No retest needed.** When you and the Thinker settle that these fixes need no retest, run
  `~/.dev-studio/bin/ds retest none <project> <topic> "<why>"` and wrap up as usual.
- **Retest waits** (say, for a fix round the operator has yet to approve): run
  `ds retest defer <project> <topic> "<why>"`.
- Either one stops the retest message for that set of PRs; a fix merged later makes the retest due again.

## A shared env, and anything a role starts detached

- **A shared env.** The role that brings one up shows it on the board with `ds expose <name> <url> --squad`
  (you can run it for the role with `--project <label> --topic <slug>`; `ds unexpose` ends it, and with
  those flags a Lead can end any entry of the squad). Prefer that over
  `bin/role/squad-state.sh <state> set-devenv "<url + note>"`, which still works. Everyone uses that one
  env.
- **Anything detached** (a dev server, a docker stack, a watcher) that removing its worktree won't stop:
  the role registers how to stop it with the entry, `ds expose <name> <url> --squad --stop "<stop command>"`.
  The loop runs that command once when the entry ends with the squad or its owner, before the worktree
  goes; a failed one reaches the Studio as a card. The command must work from any folder (e.g.
  `docker compose -p <name> down`).
- **Only for something nobody exposed**, register it yourself:
  `bin/role/squad-state.sh <state> add-cleanup "<stop command>"`. close-squad runs every registered
  cleanup on teardown (one that already ran as a stop command is skipped).
