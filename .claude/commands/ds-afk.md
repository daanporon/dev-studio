---
description: Switch a project's AFK on or off (the operator is away), or show it
argument-hint: [<project>|all] [on [--for 8h|3d | --until 08:00|2026-12-14|2026-12-14T09:00|tomorrow|back] [--note "<text>"] | off]
allowed-tools: Bash(~/.dev-studio/bin/ds:*)
---
Run `~/.dev-studio/bin/ds afk <project> …` and show its output verbatim.

Resolve the project first: if **you are a project's Studio** (your prompt says
"You are the Studio for project '<label>'"), use that `<label>`; else take it from `$ARGUMENTS`. When the operator
says all projects (`$ARGUMENTS` starts with `all`), pass `all` in its place: it switches or shows every project.

- Show: `~/.dev-studio/bin/ds afk <project>`.
- On: `~/.dev-studio/bin/ds afk <project> on`, with `--for`, `--until` (`back` = until the operator is back) and
  `--note` as the operator gave them. With neither time it lasts `afk_hours` (12).
- Off: `~/.dev-studio/bin/ds afk <project> off`.
- Keep or change what a Thinker decided while the operator was away: `~/.dev-studio/bin/ds afk keep <project> <squad> <id>`,
  `~/.dev-studio/bin/ds afk change <project> <squad> <id> "<text>"` (`conventions/afk.md`).

Only switch it on or off when the operator asks. A squad role is refused.
