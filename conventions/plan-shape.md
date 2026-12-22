# Plan shape: a dependency graph of shippable units

How a squad plan is cut. The Thinker follows it (`roles/thinker.md`), and its text
travels with every elevated planning call, so the deep model shapes plans the same way
(`conventions/thinker-routing.md`). Where the finished plan is saved: `conventions/plans.md`.

The plan is **not a flat list** and **not fixed waves** — it's a small **dependency
graph**: units with **no dependency between them run in parallel**, and a unit names exactly
the earlier units it waits on. Build it in five moves:

**a. Cut right-sized, shippable units.** Each unit is **independently shippable** — one
Builder builds *and* ships it end to end as **one PR** (`roles/builder.md`,
`conventions/ship-modes.md`). Size it like a good PR: a coherent, self-contained, mergeable
change that doesn't leave the target broken — **not too small** (don't make a unit per file
or a trivial one-liner that just adds PR/CI overhead) and **not too big** (if it can't be
reviewed or its CI can't go green as one change, it's two units). One logical capability per
unit. A unit that touches more than about 40 files, or moves one flow across many modules, is
two units (example: a unit of about 100 files for one bust flow tied to the old approvals table).
Three rules for where to cut:
- **Cut by behaviour, not by layer.** A unit delivers one thing that works from end to end and
  can be shown when it merges, not a layer that only works once a later unit lands.
  The tidy-up and add or remove units below are the exceptions: each merges safely on its own,
  with nothing new to show.
- **Tidy first.** When existing code makes the change awkward, an early unit reshapes it without
  changing behaviour, and the units that need it depend on it. Skip this when the tidy-up is
  small enough to sit in the same PR.
- **Add, move, remove.** For a change with many callers: one unit adds the new way beside the
  old, the next ones move callers over in batches that can run at the same time, and the last
  one removes the old way. This is how a wide change stays within the size limit and keeps deps
  few.

**b. Give each unit its MINIMAL dependencies.** For each unit, name only the units it
genuinely needs merged first (its `deps`). Keep the list minimal — a unit that depends only on
U1 must **not** be made to wait on U2 as well. So if U1 and U2 are independent, they run at
once; and U3 (needs only U1) starts the **moment U1 merges**, even while U2 is still going.
This is the whole point: fine-grained deps, not coarse phases, so nothing waits on work it
doesn't need. Make sure two units with no dep edge between them don't collide on the same
files (if they would, add a dep or merge them).

**c. Shape the graph to use CI well.** CI is the slow part and runs **per PR in parallel**, so
the more units that are independent (no dep edge), the more CI runs overlap. Prefer a **wide,
shallow graph**: give units as few deps as the work truly requires, don't invent ordering that
isn't there. A long chain (each unit waits on the last) serializes CI and wastes time — look
for a cut that turns it into many independent units plus a thin merge-up unit at the end. When
a change genuinely can't be one mergeable PR, split it into **stacked units** where the later
one `deps` on the earlier (B rebases onto A's branch, ships after A merges) — don't hand a
Builder a unit it can't ship.

**d. Tag each unit's Builder tier.** Every unit line carries `Tier: standard|hard` — the
model its Builder builds on (the loop maps it through the roster) and the review it gets
(`builder-review`, Opus, for hard; `builder-review-standard`, Sonnet, for standard). A unit is **hard** when any one holds; otherwise **standard**:
- A topic-level hard signal in `conventions/thinker-routing.md` (security, auth, payments, data
  deletion, migrations, new data shape, shared contract) applies only when this unit's own change
  is the risky part: it changes the check, the money movement, the schema or the contract. A unit
  that merely sits in a module of that area (wiring, UI, copy, tests, a refactor next to it) is
  not hard for that reason.
- It changes code with many callers, concurrency, or a state machine.
- The area it touches has little or no test coverage.
- It doesn't follow an existing pattern in the repo.

**Unsure → standard** — the same default-cheap rule as the topic score. The safety net is the
Lead's move-up: `set-unit-tier <slug> hard` after a second wedge or two failed fix rounds
(`roles/lead.md`), which restarts the Builder on the hard tier. Example unit line:
`U2 — retry on lock timeout — deps: U1 — Tier: hard`.

**Unit lines are read by a script** (`register-plan`), so write each one exactly as
`U<n> — <title> — deps: … — Tier: standard|hard`, with an optional trailing `— HELD` to
hold the unit at registration. Dropping HELD from an approved plan's line releases the
hold on the next `register-plan`; adding HELD later does not re-hold:
- **Id** is `U` + digits + an optional lowercase letter (`U1`, `U24b`). Ids are per squad, not per project:
  unique across one squad's plans, and a new squad's first plan starts at `U1` whatever other squads used. A line that
  starts — after an optional `- `/`* ` marker — with a unit id and a dash (`—` or `--`)
  is read as a unit line and must parse exactly (one space after the marker, spaces
  around the dash), or the whole plan is refused; only headings (`### U1. Title`) and
  prose (`U4 gains one item.`) are ignored. So never write a near-miss like `U4—U5 merge`
  as prose — it refuses instead of being skipped.
- **Fields** after the title are `deps:`, `Tier:` and optionally `ext-deps:`, `blocks:`, `Lane:` and `Merge:`, in any order, case-insensitive.
  `Tier:` reads its first word (`standard` or `hard`) and ignores the rest, so
  `Tier: standard (HELD)` also holds the unit. `deps:` is `none`/empty, or text naming
  whole-word `U<n>` ids (`deps: U1 (stacked on U1's branch)` works); a dep on another
  plan's unit resolves through the squad state, but never put an `E1`-shaped id or the
  word `external` there — another squad's unit or a GitHub PR goes in the separate `ext-deps:` field (below). An id this plan also uses
  always means this plan's own unit, and an id two other plans share refuses — so number
  the same squad's follow-on plan's units after the earlier plan's (U21 depending on U19), never restart
  at U1. A line missing `Tier:`, or with any other first word, **fails the handoff** —
  `register-plan` refuses the whole plan and the Lead sends it back to the Thinker.
- **`Merge: person`** (optional) marks a unit whose PR needs a person's approval before it merges: the project's rules
  want one for it (a change to how the project ships or merges, a role change, anything its rules name). `register-plan`
  stores the mark on the unit (`merge_approval`). The loop then neither merges the PR nor arms auto-merge on it, and
  turns off an auto-merge armed by hand, until a person approved the PR's current head: the operator's **Approve** on
  the loop's PR question, or an approving GitHub review of that head from a person with write access who did not open
  the PR. A new push by the Builder asks again; the loop's own merge of the base into the PR does not. Any other value
  (`Merge: bot`) refuses the whole plan, naming the line. Nothing removes the mark: dropping the field and re-running
  `register-plan` keeps it. A unit already started is marked with `squad-state.sh <state> set-unit-approval <slug> --why
  "<text>"`. Example: `- U3 — Release flow — deps: none — Tier: hard — Merge: person`.
- **`Lane:`** (optional, after the title like the others) is `Lane: light` or `Lane: normal`, with an optional
  `(rule: <id>)` naming the shared lane rule that justifies it: `— Lane: light (rule: contracts-only)`. A missing
  field means normal. Any other first word (`Lane: fast`) refuses the whole plan, naming the line. The lane lands
  on the unit as `lane` / `lane_rule`; re-registering an edited plan updates it (the Lead re-runs `register-plan`),
  and a dispatched unit's new lane counts from the next slot check.
  Lane is what the unit's checks and proof cost in CPU and memory (the project's lane rules, by the files it touches;
  `light_lane_cpu_h`); Tier is how hard it is to plan and build. Neither decides the other: a `Tier: hard` unit can be
  light, a `Tier: standard` unit can be normal.
  **Before tagging a unit light, read the evidence:** run `~/.dev-studio/bin/role/lane-rules.sh <project> print` (the
  project's shared rules, `state/<label>/lanes.md`) and `~/.dev-studio/bin/ds lanes <project>` (each rule's finished
  units, how many were **moved** to normal because they passed `light_lane_cpu_h` — its misses — and the median
  CPU-hours, plus the median CPU-hours per top-level folder for unmarked units). `Lane: light` must name a rule:
  `Lane: light (rule: <id>)`. When no rule fits, add one first with `lane-rules.sh <project> add <id> light "<when it
  applies>" "<evidence>"` (that is where the reason goes), then name its id on the line. A rule with misses gets narrowed (`drop`, then `add` the tighter one) or dropped.
  **Re-tagging open units:** edit the unit's plan line, then ask the Lead to re-run `register-plan` (the lane lands
  as `updated`; a dispatched unit counts the new lane from the next slot check). Retagging a dispatched unit helps only while its
  CPU-hours (`ds lanes`, the board's CPU-h column) are under `light_lane_cpu_h`; past it the unit counts as normal anyway.
- **`ext-deps:`** (optional, U46) names another squad's unit **in the same project**, a GitHub PR, a ticket, or `main`
  (this squad's repo while its default branch is red; `main:<owner>/<repo>` for another):
  `— ext-deps: other-squad/u7-slug[, acme/app#12, ABC-12]`; the PR's URL (`https://github.com/acme/app/pull/12`)
  and the ticket's URL work too. A bare `ABC-12` is a ticket of the project's `tracker` (Linear when that is `none`),
  and is stored as `linear:ABC-12`. `register-plan` records each ref as the unit's
  `ext_deps`, so no Lead adds it by hand; the unit waits until the peer unit is `done`, the PR is merged or the ticket is
  completed. A ref to a squad, unit, PR or ticket that does not exist is reported by `register-plan` (stderr; a PR or
  ticket only once the loop has looked it up), as is a ticket this host has no key to read; the rest of the plan still
  registers, and the loop raises one Studio card naming the unit, the ref and the reason until it resolves or is dropped
  (`drop-ext-dep`). A PR closed without merging, a cancelled ticket and a ticket the loop cannot read raise the same
  card. A ref to another project's unit is not supported. Re-registering
  never removes an ext dep (use `drop-ext-dep`); `add-ext-dep` and `drop-ext-dep` keep working.
- **`blocks:`** (optional, after the title like the others) names the started units that wait on
  this one: `— blocks: U109, U105`. Use it on a fix-first unit; `register-plan` then runs
  `wait-on` for each (the plan is the reason), refusing the whole plan for an unknown, done or
  cancelled unit or a cycle.
- **Slug** is fixed at registration: a backticked `u<n>-…` token in the title wins, else
  `u<n>-` + the title in kebab case (first 4 words, max 32 chars). A leading `[ID]` (`[ABC-12]`,
  `[12]`, `[#12]`) stays, lowercased, after the unit id, and the cap grows by its length:
  `U3 — [ABC-12] Fix the toast` becomes `u3-abc-12-fix-the-toast`, so the Builder's branch carries
  the ticket. Any other leading `[…]` prefix is dropped.

**e. Give each unit a Done and a Check.** Under each unit line, add **Done:** what is true
when the unit works, as the user or system sees it (not "tests pass"), and **Check:** the
exact command or proof that shows it — a test, a benchmark, the project's browser proof.
It must be able to fail. The Builder runs the Check and puts its output in the PR
(`roles/builder.md`); a green CI alone doesn't prove the Done. If you can't name a Check,
the unit isn't scoped yet. Example:
`U2 — retry on lock timeout — deps: U1 — Tier: hard`
`  Done: a write that hits a 30s lock retries once and succeeds`
`  Check: bun test retry.spec.ts`

`register-plan` also reads the flush form (`Done: x`) and the bullet form (`- **Done:** x`, bold or not), a blank line
before a unit's block, and `Goal:` / `What it does:` for the unit's About (the first of What/Goal wins); a label's
continuation lines are kept until a blank line, another label or another bullet. Other labels (`Files:`, `Linear:`)
are not stored. The indented example above is the one to copy.

**With `ticket_required on`** (`docs/settings.md`) every unit needs a ticket: a title that starts with its
`[ID]`, or a `Link:` line. `register-plan` refuses the whole plan, naming each unit line with neither.

**Link the unit to its ticket** when it has one: a `Link:` line in the block, one or more URLs separated by spaces or
commas (a tracker issue, a GitHub issue, any page with more context):
`  Link: https://tracker.example/issue/ABC-1, https://github.com/acme/app/issues/7`
`register-plan` stores them as the unit's `links`, and they follow the plan on every re-registration (drop the line,
drop the links). `Link:` is a reserved label: only `http://` and `https://` URLs without a login (`user:password@`), at most 5 per unit and 500 characters
each, and anything else refuses the whole plan naming the line. Put notes under another label (e.g. `Files:`).
`Links:` is not read.
A leading `[ID]` in the unit title (or a single one at its end) links by itself when the project sets `ticket_url` (`docs/settings.md`). Keep the `Link:` line anyway: only it reaches the Builder (the board shows the same URL once).

**A unit that changes what a user sees or does names the doc it updates in its Done.** A command, a
flag, a page, a setting, a default or a flow: name the project's doc that describes it, or say that
none does. Example: `Done: --dry-run lists what would be removed, and docs/USAGE.md says so`.

**A unit that touches the board needs a board Check.** If a unit changes what the board
shows (`bin/board/board-data.ts`, `web/board.html`, a board row or status), its Check must render
the board on real squad state and look at the affected rows — unit tests alone don't count.
Example: `Check: tests/board.sh renders the board on a fixture squad and asserts the
\`wrapping up\` row`.

The dep graph is what lets the loop dispatch every currently-unblocked unit at once and
unblock each dependent the instant its own prerequisites finish (`roles/lead.md`,
`conventions/sequencing.md`).

## The plain section

A plan carries `## In plain words` near the top, for the operator who approves it. Five list lines, each
`- **<Label>:** <plain sentences>`, in this order:

- **What you get:** what will exist when it is done, in words a non-author reads.
- **Steps:** how many changes, and how they are ordered, no unit ids.
- **Risky or can't be undone:** what could go wrong or not be reverted; "nothing" is a valid answer.
- **Cost and time:** rough builder runs and elapsed time.
- **You are approving:** the one thing the operator agrees to by answering yes.

Write it as simply as possible: short sentences and everyday words, so the operator understands it on the first
read. No unit ids and no route, tier, deps or lane words. `ask-operator.sh` refuses a plan approval (a `plan-*` question with `--doc <…-plan.md>`) whose plan lacks the
heading or any label (`bin/lib/plan-plain.ts` is the parser); the board shows these lines first on the question
(`facts` counted from the unit lines beside them) and folds the technical text underneath.

## The revisions section

When you change a plan the operator already approved and ask again, the plan carries `## Revisions` right under
`## In plain words`. Each approval round is one entry, newest first:

```
### Rev <N> — <YYYY-MM-DD> — <short reason>
- **What changed:** …
- **Why:** …
- **Steps touched:** …
- **Stays as approved:** …
```

- Write it for the operator, as simply as possible: short sentences, everyday words, no unit ids, no tier, deps,
  lane or route words, no file paths. Name steps by their plain titles.
- The first approval needs no entry. The first change after an approval is `Rev 2` (the plan as first approved counts as Rev 1).
- One entry per approval round. While a revision is not yet approved (the operator answered "changes: …"),
  update the newest entry instead of adding another one. Never edit an older entry after its approval.
- `squad-state.sh approve-plan` saves a copy of the approved plan beside it as `<plan>.approved.md`.
  Register and approve the plan, never its copy: `register-plan`, `approve-plan` and `add-unit`'s plan argument refuse an `.approved.md` or
  `.revoked-<stamp>.md` path and name the plan to pass.
  `ask-operator.sh` refuses a plan approval ask for an already approved plan unless its newest entry has all four lines and
  its number is greater than the newest one in that copy (no copy: `Rev 2` or higher), and prints the note on a pass.
  `bin/lib/plan-plain.ts` (`planRevisions`, `approvedCopyPath`) is the parser; the board reads the same entry.
