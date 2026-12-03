---
description: Start a squad's proposed squad from a terminal, as an independent squad
argument-hint: <project> <topic> <proposal-id> [--autonomy checkpoints|lfg]
allowed-tools: Read, Bash(~/.dev-studio/bin/commands/approve-fix.sh:*)
---
A squad that thinks another squad should exist files a **proposal** (type, repo, topic, briefing), which
shows on the board under the proposing squad. A testing squad does this for a confirmed bug: it doesn't fix
what it finds. The board's **Start…** starts it; this is the same approval from a terminal. It spawns the
proposed squad **independently** (its own run), apart from the ongoing proposing squad.

A project-level proposal (`c<N>`, `by <project>/<topic> <role>` or an MCP client's) is started or dismissed from the web board; this command takes a squad doc proposal.

Run it from the **Studio**:

```
~/.dev-studio/bin/commands/approve-fix.sh <project> <topic> <proposal-id>
```

- `<topic>` — the squad that proposed it (e.g. `manual-testing`).
- `<proposal-id>` — from the board's proposal line / the squad state's `proposed_squads[]`.
- It inherits the proposing squad's host and runs `spawn-squad.sh` (a wish: the loop starts it) with the
  proposal's repo, topic, briefing, `type` (`feature` when the proposal names none), `start` when set, and
  autonomy (`--autonomy` wins over the proposal's; otherwise `checkpoints`).
- It then marks the proposal `spawned` (`spawned_as` = the started topic), answers the question under its id
  and the one it names as `answers` with `started squad <topic>`, and tells the proposing squad's Lead once
  (a suspended squad's Lead reads it on resume; a message that cannot be written is said, the start stands).
  Re-approving an already-spawned proposal is a no-op; a dismissed one can still be started.

The new squad then runs its type's normal flow. The proposing squad carries on and can propose more.
