# Project rules: who wins

A role works inside the project's checkout, so it reads two rulebooks: the repo's own agent
guidance (`AGENTS.md`, `CLAUDE.md` and the files and skills they name) and dev-studio's.

## The order

1. The operator and the approved plan.
2. The project rules file: the operator's rules for this project, kept on the dev-studio side.
3. The repo's own rules.
4. dev-studio's defaults, used only where nothing above speaks.

This order covers the subjects the repo owns (below). What dev-studio keeps is not up for
override by the repo or the rules file. Read the repo's rules for a subject before you act on it.

## The project rules files

Both are optional, and the operator writes them. They live on main under dev-studio's state, not
in the repo:

| File | Read by |
|---|---|
| `state/<project>/rules/AGENTS.md` | every role |
| `state/<project>/rules/<role>.md` (`lead`, `thinker`, `builder`, `reviewer`, `tester`, `researcher`, `studio`) | that role |

How they reach a role:

- Every start spec the loop writes names the files that exist for its role, and so does the
  Studio's first message (`ds up`, a move).
- They are part of the instruction fingerprint, so an edit makes a running role's next watch tick
  say `INSTRUCTIONS: changed` and name them.
- A reload typed into a role's terminal names them.
- A worker on a side host cannot read main's files, so its start spec names a command instead of the
  paths: `bin/role/rules.sh <project> <role> print`, which reaches main and prints both files. Neither a
  watch tick after an edit nor a typed reload tells it: it sees the new text when it runs the command again.

A rules file can point at the repo's own rules, for example: "read `<path>` fresh from origin/main
before you start, grow, pause or hand off a ticket". A project without the folder sees no change.

## What the repo owns

- **Tracker and tickets:** when a ticket exists, its fields, state, assignee, links and closing.
- **Findings:** what may happen to a bug or review finding (fix in this PR, a separate fix,
  dismiss with proof, defer, drop), and what a PR must fix itself.
- **PR text:** the body's sections and template, linking words, and anything else the repo asks
  the PR to say. What dev-studio asks for in the body (the Check output, Tests, Docs) goes in too.
- **Lessons:** whether and where they are recorded (`conventions/learnings.md`).

A repo with no rules on a subject gets dev-studio's default for it, as the role files describe.

## What dev-studio keeps

- The loop: units, plans, approval, dispatch, journals, and the finish sequence with its review
  receipt.
- Roles never arm auto-merge, and only the Lead ever merges, when automatic merging is off (`roles/lead.md`).
- Questions go through the Lead to the board. A comment or @mention in a tracker may be owed by
  the repo's rules, but it never replaces the question.
- One unit per Builder, one unit per PR.
- "Never decide alone" (`conventions/escalation.md`).

A repo rule gives no role access it lacks. A role that cannot carry out a step (a Builder with no
tracker access) reports it as owed.

## The repo's words, dev-studio's roles

| The repo says | In dev-studio |
|---|---|
| "your person", "the person behind the agent", "the owner" | the operator, asked and answering on the board |
| "the orchestrator", the agent that writes or updates tickets | the squad's Thinker |
| your "final report" to whoever started you | your finish record, `ds finish` |
| a "separate fix PR now" | a new unit added now, not a held one |
