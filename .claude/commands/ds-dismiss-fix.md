---
description: Dismiss a testing squad's proposed fix (not now) — it leaves the board and the squad's Lead is told
argument-hint: <project> <topic> <proposal-id> [--why "<text>"]
allowed-tools: Read, Bash(~/.dev-studio/bin/commands/dismiss-fix.sh:*)
---
The counterpart of `/ds-approve-fix`: a **proposed fix squad** you don't want now. Run it from the **Studio**:

```
~/.dev-studio/bin/commands/dismiss-fix.sh <project> <topic> <proposal-id> [--why "<text>"]
```

- `<topic>` — the squad that proposed it; `<proposal-id>` — from the board's proposal line.
- It marks the proposal `dismissed` (with your reason, default "not now"), so it leaves the Proposed squads
  box and Needs you, resolves its approval question, and tells that squad's Lead not to propose it again.
- Already dismissed: a no-op. Already spawned: refused (dismiss the squad itself). Unknown id: refused.
- Undo: `approve-fix.sh` still spawns a dismissed proposal, and
  `squad-state.sh <state> set-proposal-status <id> proposed` puts it back on the board.
