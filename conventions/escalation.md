# Question routing and no-burial

Questions are answered at the lowest competent level and can never get buried.
They are durable orchestration state, not terminal messages (R11). **The Lead is
the hub: every squad question flows through it, and the Lead decides who answers.**

## One Run per squad, coordinated by the Lead

Each Squad has its **own** `orchestration run` (created at spawn, recorded as
`run_id` in the squad state file). Where the loop runs, the loop's own pane coordinates
the Run and the Lead never adopts (U159: `orch.sh` refuses `adopt`, since taking the seat
only starts a tug-of-war). On a root without the loop, the **Lead adopts the Run to become
its coordinator** through the backend adapter directly
(`bin/backend/orca.sh adopt <run_id>`, see `roles/lead.md`). Only then does a
role's blocking `ask` resolve at the **Lead** (the sole Run coordinator) — `ask`
addresses a Run mailbox, never a peer worker. The Thinker is not a Run coordinator;
it is reached on its own worktree inbox (below).

## The path (R12–R15)

While the project's AFK is on, a Lead or Thinker rates each operator question first and a Thinker decides the low
and medium ones itself (`conventions/afk.md`); only a high one reaches the board as below.

1. A role with a question runs `~/.dev-studio/bin/role/orch.sh ask <squad-run> "<q>"`
   (reaches the Run the Lead coordinates). A blocking `ask` waits until answered.
   **On a loop root (U276) every step below is a loop.db message row** (`ds msg`): the `ask` is a
   needs-reply row to the Lead and returns when the reply row lands; an Orca `ask` from a worker
   reaches the Lead as a row the loop writes from the Run's mail (`[run mail · question … · id
   <msg_id>]`). The `id` below is then the row id `watch.sh` prints, `reply` is
   `~/.dev-studio/bin/ds msg reply <id> "<answer>"` (the reply row links to the question; for a
   relayed Orca `ask` the loop also answers it from its pane), and `send-worker` writes a row to
   that worktree's member. Nothing is read through an Orca inbox there.
2. The Lead mirrors it into the squad state file's `waiting_on_you` queue:
   `bin/role/squad-state.sh <state> enqueue-question <id> <asker> <blocking> "<q>"` (`<asker>` = the role's label, e.g. `builder-b`), where
   **`id` is the orchestration message id of the `ask`** (needed later for `reply`).
3. The Lead **decides one of three**:

   **(a) Answer it itself** — then `reply <id> <squad-run> "<answer>"` (only the Run
   coordinator can reply) and `resolve-question <id> --answer "<answer>"`.

   **(b) Ask the Thinker.** Only the Lead coordinates/acks the squad Run, so the
   Thinker is reached on *its own* worktree inbox, never the Run:
   - Forward: `orch.sh send-worker <thinker-wt> question "msg_id=<id> <q>"`. It must be
     `send-worker` (`@worktree:`), **never** `send <squad-run>` — a Run group excludes
     its own coordinator, so `send run:<own>` loops back to the Lead's inbox.
   - The Thinker (woken by the loop's poke, watching `watch.sh --worktree`) answers
     back: `orch.sh send-worker <lead-wt> answer "msg_id=<id> <answer>"`.
   - The Lead then `reply <id> <squad-run> "<answer>"` and `resolve-question <id> --answer "<answer>"`.
   - **More than one Thinker:** a Builder is spawned under one Thinker's scope (names
     match: `builder-<scope>` ↔ `thinker-<scope>`), recorded in `assignments`
     (`add-role … --for <thinker>`). The Lead looks the asker up there, then resolves
     that Thinker's worktree from the team check-in (`orch.sh worker-states`, the
     `-thinker-<scope>-` row) — durable, survives a Lead restart.
   - **Tester bug reports** ride this same forward: the Tester surfaces each bug tagged
     `blocking` or `minor` (`roles/tester.md`), and a Builder's discovered follow-up
     comes the same way. Carry the tag in `<q>` so the Thinker can loop blocking bugs
     (at most two fix→retest rounds, then it pings the operator) and record minor ones
     as held follow-up units — the Thinker plans the fix, the loop dispatches it.

**Ask the operator before parking work or changing scope.** Fixing a bug or gap inside this
squad's work needs no approval — just fix it. But two things go on the board first, and wait
for the answer (while AFK is on, a Thinker decides a follow-up or a plan change of about one unit itself:
`conventions/afk.md`, "Follow-ups and small plan changes"):
- When a question blocks a particular unit, pass `--unit <slug>` to `ask-operator.sh`.
  The board shows that unit waiting on the question, and the loop pauses its PR repair
  and merge prompts until the answer reaches its recipient (including delivery retries). Mirrored asks with
  `asker=builder-<unit-slug>` already identify the unit. Unrelated or non-blocking
  questions do not pause that Builder. A hold or wait must be recorded, not left only
  in the Lead's terminal.
- **How to write the question** (the board lists every question as one row — its title — and
  opens it as a card with numbered option buttons): `--title` is the decision itself in
  about 8 words, 80 characters at most ("Let directory readers see multisig wallets?", not "PR3
  is blocked on…"). `--question` is markdown, which the board renders. Explain it as simply as
  you can, and give enough context to decide without opening Chat. In this order, with a blank
  line between blocks (without the blank line, the bold ask lands inside the list):
  - a `Start: <mode> — <reason>` line, when there is one, as line one;
  - one plain sentence on what needs deciding and why it matters;
  - 2–5 bullets of context in everyday words — no file dumps, nothing the operator must look up;
  - the question itself in bold.

  Write links bare or as `[text](url)`. No option list in the text (the options go in
  `--option`). Pass several lines with a heredoc:

  ```bash
  --question "$(cat <<'EOF'
  The nightly export fails on large accounts, so some customers get no report.

  - It stops after 10 minutes; the biggest accounts need about 25.
  - A longer limit is a one-line change. Splitting the export takes about a day.

  **Raise the limit now, or split the export?**
  EOF
  )"
  ```

  Give 2–4 `--option "<label>" "<what happens>"`: name each label in 1–3 words, never a single
  letter or digit (`ask-operator.sh` refuses one: "A" says nothing on the card; a `--picker`
  mirror keeps the terminal picker's labels). The label is typed into your terminal as the
  answer, so no `|`. The second part is one line saying what you will do if it's picked.
  `--recommend` names one of them (its number or label) and `--why` says why in one line. The
  old form `"<q>" "<suggestion>" "<why>"` still works but prints a nudge; use the flags.
  **With a question of yours already open, say what the new one is** (`ask-operator.sh` refuses
  it otherwise, listing the open ones): `--follows <id> --because "<one line: what the operator
  said that moved it on>"` when it is the next step of that one (the old card closes, the new one
  carries the thread; it also works on an answered question), the same `<id>` when it is the same
  decision rewritten, `--separate` when it is another decision and both should stay open.
- **Storing something for later, or anywhere outside this squad** — a held unit, a Linear
  ticket, a GitHub issue, a PR outside the squad: `~/.dev-studio/bin/role/ask-operator.sh <state>
  <id> <asker> false --title "[follow-up] <what>" --question "<markdown: what + why>" --option "file it" "<…>"
  --option "fix it now" "<…>" --option "drop it" "<…>" --recommend <n> --why "<why>"`. Nothing gets recorded or filed before the answer.
  file it / fix it now / drop it is the default. When the repo has its own finding rules
  (`conventions/project-rules.md`), the options are the outcomes those rules allow, and one they
  forbid is not offered. A "separate fix PR now" is a unit added now, not a held one.
- **A scope change** — growing or cutting what the squad (or a unit) delivers versus the
  approved plan: `ask-operator.sh … --title "[scope] <change>" --question "<markdown: change + why>" --option yes "<…>" --option no "<…>" --recommend <n> --why "<why>"`.

Both are usually **non-blocking** (`false`): ask, then **carry on** with your current work —
the squad stays `running` and the question waits on the board. When the operator answers, the
**Lead** carries it out (records the held unit, files the ticket, or has the Thinker re-plan;
under a repo's own ticket rules the Thinker writes the ticket),
so the asker never waits for it. Use `true` only when the work you are doing right now
can't continue without the answer (e.g. a scope cut that removes the thing you're building).

   **(c) Ping the operator** — for anything the Lead and Thinker can't answer, or that
   needs the operator (a policy, a cross-topic call). First check what is already open:
   `jq -r '.waiting_on_you[]? | "\(.id): \(.question)"' <state>`. If the same decision is
   there, re-ask under **that id** — it replaces the old entry (new text, new blocking), so
   the board shows it once. If the new question grows out of an open or answered one, ask it with
   `--follows <id> --because "…"`; if it is a separate decision and you already have one open,
   add `--separate` ("How to write the question"). Then run
   `~/.dev-studio/bin/role/ask-operator.sh <state> <id> <asker> true --title "<~8 words>" --question "<markdown>" --option "<label>" "<what happens>" --option "<label>" "<what happens>" --recommend <n> --why "<one line>"` (status + queue + card-note ping +
   an `ON BOARD` receipt; add `--doc <path>` to link one `.md` in `state/<label>/squads/` or `archive/` so the board
   offers Open doc — a plan approval is a `plan-<short>` question with `--doc <…-plan.md>`, and that plan must carry
   `## In plain words`, see `conventions/plan-shape.md`; a PR named in `--title` ties the question to it, one named
   only in `--question` does not, and `--no-pr` unties a title) and **end the turn** — never `AskUserQuestion` (it holds the turn open so the rewake
   hook never arms and other messages rot). The operator answers you **in your own
   terminal** (a user turn needs no wake), or from the web board, which types
   `dev-studio board: the operator answered question <id>: …` into your terminal; either way
   you then `reply <id> <squad-run> "<answer>"` and `resolve-question <id> --answer "<answer>"` (a Thinker acts
   on it, then resolves). The squad resumes (R15). **An answer the operator gives in your
   terminal is resolved in that same turn**, with `--via terminal`: never leave an answered
   card open.
   If you do open a terminal picker anyway (`/ds-q`, or the Lead's engage flow), the
   picker-mirror hook (`conventions/wake.md`) puts it on the board automatically as a
   `picker-…` entry — answering in the terminal clears it. That is a backstop, not the way
   to ask: `ask-operator.sh` first is still the rule (it carries your suggestion and why, and
   the entry is answerable from the board).
   When the answer is one of a few choices, add them as a last arg — `"A|B|C"` — so the
   board shows them as buttons (your suggestion pre-selected; the operator can still type
   their own).

## Advise now, unless something blocks it

Recommend doing the work now, in this squad. Recommend waiting only for a named blocker: another unit, PR, person or
date it needs, or a size that needs its own plan. "It is not urgent" and "it is outside the first plan" are not blockers.

- Good: `--recommend "Wait for u2" --blocked-by "u2 rewrites the file this fix changes"`.
- Bad: `--recommend "File it" --why "not urgent"`: nothing stops the work, so recommend `fix it now`.

`ask-operator.sh` refuses a recommended option that waits, parks or files work (its label says wait, park, later, hold,
defer, postpone or file it) unless `--blocked-by "<what stops it now>"` names the blocker; the card shows it as
**Why not now**. It does not judge the blocker, the operator reads it. PR questions, plan approvals, mirrored pickers
and the loop's own cards need none. Parking work still needs the operator's yes.

## Asking for a review or sign-off on a PR

**The loop asks the PR questions.** Once a unit PR's only remaining blockers are human gates (a
required review, `signoff`, a proof hold that waits for a review, review threads the Builder answered)
and its Builder has finished, the
loop files one question per PR naming the gates, withdraws it when the PR goes back to not ready,
closes it once nothing on it is open any more, whoever cleared it (below),
and routes the operator's answer: "Done" hands the PR back to the loop, "Send back" and free text
are poked to the unit's Builder (a copy to the Lead). An open review thread whose newest comment is the
Builder's reply ending in `<!-- ds:reply fixed -->` or `<!-- ds:reply disputed -->` is **answered**: only a
human may close it, so it is a gate, not the Builder's work. The question lists those threads under "Builder
disputes" and then "Builder says fixed" (reviewer, `path:line`, link, the reply's start), and its Done
option reads "Done — I resolved the threads / cleared the gates". No Lead ruling is needed first; a fresh
unanswered thread withdraws the question until the Builder answers it.

**The squad Thinker rules first on bot threads** (review-thread-gate-routing U3; `thinker_threads`, default
on). An answered thread that a review bot or our own agent opened and no person wrote in goes to the squad's Thinker before the
operator hears of it: once the PR has no blocker and its Builder has finished, the loop sends the Thinker one
message (kind `threads`) listing every such thread, and the Thinker rules on each with `ds thread rule <pr>
<thread-id> agree|reject|operator "<why>" [--recommend agree|reject]`. **Agree** settles it (the loop answers and
resolves it on GitHub); **reject** sends the reason back to the Builder (a copy to the Lead), who replies on the
thread again, and the new reply goes back to the Thinker; **operator** puts it on the PR question under "The
Thinker asks you", with the Thinker's recommendation and why. The operator's question waits while any thread is
with the Thinker or back with the Builder (not while the loop resolves an agreed one), and lists only the operator's threads: a person's
thread, an operator ruling, a second reject (both sides shown), a thread the Thinker did not rule on, or the
Builder did not answer, within `thinker_rule_min` (default 60), and every thread when routing is off or the squad
has no Thinker. A thread is our agent's when its first comment ends, on its own last line, in `<!-- ds:opened finding -->`
or `<!-- ds:opened hold -->` and comes from the login `gh` runs as; a later comment on it without a `ds:reply` tag
makes it a person's. A **hold** ("do not merge until a review passed") raises no question and delays none about the
PR's other gates, but keeps blocking the merge; the Thinker takes no `reject` on it, and only when it is still unruled
24 hours after its latest routing (not `thinker_rule_min`) does it go on the operator's question. A new comment on a thread (a new reply, a bot's rebuttal) voids its round and routes it again. A Builder or Lead never asks the operator
about a PR: `ask-operator.sh --pr <n>`, and a question whose title names one of the squad's unit PRs, is
refused for them with "the loop asks PR questions" and a line naming who posts it: (a) the loop, its
question is already on the board as `<id>`; (b) the loop, once the Builder has finished, because only human
gates are left; (c) nobody yet, because the PR is not ready: the Builder fixes it (a Lead sends it
`send-role.sh <topic> builder-<slug>`, a Builder tells its Lead if the cause is outside its unit), and a
Lead who needs the operator to decide asks about the unit with `--unit <slug>` and no PR number
(routing metadata, allowed while the PR needs repairs); an unread PR state gets the (c) step. A `--unit` that is
not a unit slug exits 2 with one line listing the squad's slugs. If the PR goes back
to not ready, the loop closes the question (answered via `reality`); its Builder gets the pr-stale
poke. The loop also closes it (via `reality`) on the first tick that finds nothing left to ask, so the finish poke and the
merge go on: a full read of the PR shows no gate, blocker or wait, no agreed thread is still being resolved, and every
check the question named is listed as passed (one gone from the list, or only skipped, keeps it open). It does not matter who cleared the
gates; the closing text names the Thinker only when the question asked about threads and a ruling was resolved after it.
A gate that comes back on the same head is asked again. A Builder that goes quiet after the first pr-stale poke without pushing gets the second
after `stale_repoke_min` minutes (default 30; 0 = only after a push) of quiet: idle at its prompt, no push,
its worktree under 5% CPU, no check running. Pokes about open review threads name each unanswered one
(author, file:line, link) and the reply tag; a PR held only by answered threads gets no pr-stale poke. If the PR is still not ready `stale_lead_min` minutes (default 30; 0 = off) after the
Builder's second poke, the Lead gets one request naming the PR, its reasons and the Builder's
state, and decides: look, re-dispatch or ask. A kind of blocker the PR has not had for `stale_rearm_h` hours
(default 6) runs those pokes and that request once more, as `round 2 of this stretch`.

**The squad Thinker rules first on a unit's spend** (builder-spend-pausing U1; `thinker_spend`, default on). When a
unit passes its limit below `unit_spend_max`, the loop asks the squad's live Thinker (kind `spend`), and it rules with
`ds spend rule <unit> keep|pause|operator "<why>" [--recommend keep|pause]`. The operator's card goes up instead when the
spend is at or over `unit_spend_max`, the squad has no live Thinker, the ruling is late (`thinker_rule_min`, or
`unit_spend_stop_x` times the figure asked at), or the Thinker ruled `operator`. Only an unanswered operator card pauses a
Builder on its own; an unanswered Thinker message never does. The Thinker resumes a Builder the loop or the Thinker
paused for spend with `ds spend resume <unit> "<why>"`; a pause the operator decided (Pause it, Keep paused) is theirs to end.

## Already answered is not a question

Every role, AFK or not. When the approved plan or the operator's earlier answers in the same squad settle what you
were about to ask (the same kind of choice, within the same limits), do not ask it: act, and report what you did.
While AFK is on the Thinker records it as a `low` decision (`conventions/afk.md`: nothing reaches the board and it is
listed under What happened while AFK; another role sends it to its Thinker). Otherwise it is a line in your next squad
update. A new kind of choice, or wider limits, is a new question. The operator saying "ask me again about X" ends this
for X in that squad. The list below is covered too: an earlier yes that settles the action is the operator's yes.
Example: the plan says "strict, with tickets" and the operator already chose File all for the gaps found, so a later
gap of the same kind is filed and reported, not asked.

## Never decide alone

Some calls are the operator's, in every mode — `lfg` included. Ask with
`ask-operator.sh` (with your suggestion and why) before you:

- **close a squad** — the Lead marks it done and tells the operator to press Close squad on the
  board (or `/ds-close-squad <topic>` in the Studio); never run `close-squad.sh` yourself;
- **merge or close a PR** (except a merge-ready unit PR the loop tells you to merge,
  `auto_merge` off, KTD17), or **force-push**;
- **delete a branch or worktree** outside the normal retire flow;
- **park work for later or outside the squad**, or **change scope** (above; the AFK exceptions are in
  `conventions/afk.md`);
- touch anything about **cost, secrets or access**;
- do anything you are **not sure you can undo**.

Everything else is your call: decide, write it in your journal (`AGENTS.md`, "Your journal"),
carry on.

## Cross-squad only: the Studio

A question that isn't about this squad at all (a cross-topic call, a scope, ownership,
or policy call) goes to the operator **through the board**, not by message — except for
technical peer clarification, which has its own path (Peer clarification, below). The Lead runs
`~/.dev-studio/bin/role/ask-operator.sh <state> <id> <asker> <true|false> --title "[cross-squad] <decision>" --question "<markdown>" --option … --recommend <n> --why "<why>"`
(same receipt-checked path as (c) above). The operator decides at the Studio; the Studio
sends the decision down with `send <squad-run> answer "msg_id=<id> <answer>"` (and, if it
concerns another squad, `send <that-squad-run> …` to that squad's Lead), which wakes the
Lead to `reply`. This is rare — almost everything is a squad question and resolves at its Lead.
A squad off Orca (tmux, herdr, orca-lite) has no Run: its `<squad-run>` is the squad's topic.

**Never message out of your own squad — except through `send-peer.sh`, for clarification**
(Peer clarification, below). `send-worker` addresses `@worktree:<id>`, a group
address Orca resolves only inside the sender's own Run: aimed at the Studio or another squad
it is silently rewritten to `run:<own-squad-run>` — it reports success and lands at your own
Lead (confirmed on the host 2026-10-16, `docs/orca-notes.md`). A raw terminal handle can cross
squads, but don't use one: handles change on every terminal restart and a stale one falls
back to your own Lead the same silent way. `orch.sh send-worker` now catches the reroute and
exits 3 with "NOT delivered"; a send that landed prints `send-worker: delivered to <handle>
(<msg id>)` — trust that receipt, don't re-check. The NOT-delivered case also happens for a worker in your own squad that is
`done`/stopped (no live dispatch): restart it with `restart-role.sh`, then send. Outside your
squad, raise it with `ask-operator.sh` instead. Messages *down* from the Studio (`send run:<id>`) work, because the
Studio is in no squad Run and addresses the Run explicitly.

## Peer clarification

The one message path between squads: a Thinker (or Lead) may message another squad's
Thinker or Lead with `~/.dev-studio/bin/role/send-peer.sh` — for **technical clarification
only**: what a unit exposes, a field name, a merge order. Scope, priority, ownership,
policy, and anything on the "Never decide alone" list still go Lead → operator / Studio
(above). `send-worker`'s exit 3 and the Studio route stay as they are.

- `send-peer.sh <squad> <role[-suffix]> <subject> <body>` resolves the peer through the
  phone book (`bin/lib/directory.sh`) — a Lead at its Run inbox, a Thinker at its worktree in
  its Run — and prefixes the subject `peer:<from squad>/<role>` so the receiver sees who is
  asking. Only Thinker/Lead targets are accepted; anything else exits 2 ("ask your
  Lead"). Exit 3 means the peer isn't live: ask your Lead, who raises it to the Studio.
- Answer a peer message like any other, `ds msg reply <id> "<answer>"`: the reply goes back to the
  sending role. A reply is not written to `cross-squad.md`; send an answer both squads must follow
  with `send-peer.sh … --ruling`.
- Every send is logged: one line per message in `state/<label>/cross-squad.md`, and each
  Lead's tick shows the last 24 h naming its squad (`CROSS-SQUAD:`). An answer both
  squads must follow is sent with `--ruling`: the log line carries the body and both
  Leads' journals get it as a `decision`. A Lead that disagrees with a logged ruling
  raises it to the Studio.

## The guarantee

A question is either answered below the operator or sitting in one durable queue with a
card-note ping on the Lead that raised it. It can't scroll away and survives a restart,
because it lives in a loop.db message row (the Run inbox where the loop is not running) and the squad
state file — never only in a terminal.
