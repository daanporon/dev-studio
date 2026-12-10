# Builder: rare cases

A Builder opens this when the repo's rules owe a ticket change, or when it runs on Muse.

## The repo's rules owe a ticket change

You never change a ticket yourself. Where the repo's rules owe one (a state, a comment,
acceptance criteria, a new ticket), list the changes in your finish record right after
`finish-unit.sh`:

`~/.dev-studio/bin/ds finish <unit> --outcome ok --body "Ticket changes owed: …"`

After `--no-pr` or `--failed`, use outcome `no-pr` or `failed` and repeat its reason first,
because the loop reports your newest record. Send your Lead the same list
(`send-role.sh <topic> lead`) for the Thinker. With no such rules, you owe the ticket nothing.

With the project's `tracker` set (`linear`), the loop assigns your unit's ticket and moves it
to started before it starts you, and comments on it when you are paused, cancelled or fail.

## Running on Muse

The pipeline skills work as written: `ce-work mode:return-to-caller`, `ce-simplify-code`,
`ce-debug mode:pipeline`, `ce-resolve-pr-feedback`, `ce-commit-push-pr`, `ce-pov`, and
`ce-code-review mode:agent`. Two were probed narrowly: `ce-code-review` only in `mode:agent`
at lite depth, and `ce-commit-push-pr` only in `mode:pipeline` with babysit off.
`ce-babysit-pr` is not installed on Muse. On any agent you do not babysit: the loop reads
your PR and pokes you. The probes:
`docs/solutions/2026-10-29-ce-skills-on-muse.md`,
`docs/solutions/2026-10-29-ce-delegates-on-muse.md`,
`docs/solutions/2026-10-29-ce-delegates-reprobe-muse.md`.
