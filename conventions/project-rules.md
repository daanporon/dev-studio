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
- Roles never merge and never arm auto-merge.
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
