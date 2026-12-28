# dev-studio

dev-studio runs many topics of work in parallel on your host while you stay in
control. Each topic gets a **squad**, a small team of agents that plans, builds,
reviews and ships it. You get a place to think, one board that shows every
topic's true state, and questions that reach you instead of getting buried.

It is not fire-and-forget by default: you approve plans, you can see and step
into any topic, and the calls that are yours stay yours.

![The dev-studio board: what needs you, squads with their units and pipeline, and the flow of PRs](docs/img/board.png)

*The board on a demo project (all data fake).* [See the whole board](docs/img/board-full.png).

## What you get

**One cockpit and one board**\
Your Studio is one agent session per project: brainstorm there, and start,
suspend and close squads. The web board shows each squad's units, PRs and spend,
puts what waits on you under **Needs you**, and lets you chat with a squad member.
Turned on from a shell, its **Terminal** opens a shell on the machine for your own
tailnet devices.\
→ [Read the board](docs/USAGE.md#read-the-board)

**Plans you approve before anything builds**\
You talk a topic through with the squad's Thinker, which turns it into a plan of
units, one PR each, in build order. At the default autonomy nothing is built until
you approve it; an `lfg` squad skips that step and logs its assumptions.\
→ [A full run of one topic](docs/how-it-works.md#a-full-run-of-one-topic)

**Questions that reach you**\
A stuck member asks its Lead, which answers, asks the Thinker, or asks you, with
options and a recommendation. The other way round, `ds ask` or the board's
Questions page puts a question to a running member and keeps the answer. On a pull
request, review-bot threads the Builder answered go to the Thinker first; its
question to you lists only what is left for you.\
→ [Answer questions](docs/USAGE.md#answer-questions) ·
[Ask an agent](docs/USAGE.md#ask-an-agent)

**Squads that build, review, test and ship**\
Builders work in parallel, one worktree per unit. In the default ship mode each one
gets an independent code review, opens its PR and is poked until it is merge-ready;
a Tester runs scenarios when worthwhile, and a **Try it** page tells you how to check.\
→ [Ship modes](docs/settings.md#ship-mode-how-finished-work-reaches-its-target) ·
[Try it page](docs/USAGE.md#try-it-page-and-the-documents-box)

**Many accounts, agents and models**\
Claude, Codex and Muse, with a model and fallbacks per role and harder units on
stronger models. The loop picks an account with room, switches or parks a worker
that hits a limit, and shows usage, resets and token spend.\
→ [Models and accounts](docs/how-it-works.md#models-and-accounts) ·
[Accounts](docs/USAGE.md#accounts)

**It runs itself and recovers**\
A loop daemon starts and restarts members, delivers messages and reads PRs, with a
watchdog to bring it back. Pause, suspend and resume squads, restart a wedged role,
and update dev-studio under running squads.\
→ [The loop](docs/how-it-works.md#the-loop-what-runs-on-its-own) ·
[Recover a role](docs/USAGE.md#recover-a-wedged-or-dead-role) ·
[Updating](docs/USAGE.md#updating-and-reloading-running-squads)

**More than one machine and backend**\
Each project runs on Orca (the default), `orca-lite`, tmux or herdr. A side host
takes Builders, Testers and Researchers when the main host is full, while the board
and every decision stay on the main one.\
→ [Which backend to pick](docs/USAGE.md#which-backend-to-pick) ·
[Join a side host](docs/USAGE.md#join-a-side-host)

**Memory across restarts**\
The Studio, Leads, Thinkers and Builders keep a journal, so a fresh session picks
up where the old one stopped. Roles leave per-project notes for the next one, and
squads write lessons into the project's `docs/solutions/`.\
→ [The pieces](docs/how-it-works.md#the-pieces) ·
[Learnings](docs/USAGE.md#learnings)

**Reach it from anywhere**\
Let an MCP client read the board and act for you, have roles list the servers they
host on it with `ds expose`, and turn on a morning brief of what needs you and
what each squad did.\
→ [MCP client](docs/USAGE.md#connect-an-mcp-client) ·
[Morning brief](docs/USAGE.md#morning-brief)

**Safe by default**\
A scope change, parking work, closing a squad, or anything about cost, secrets or
access is never a squad's call alone, even on `lfg` (while you are
[away](docs/USAGE.md#say-you-are-away), a Thinker decides follow-ups and small plan changes). In Claude role worktrees that
`/ds-update` has armed, a guard hook blocks broad process kills. `ds doctor` checks a host.\
→ [Autonomy](docs/settings.md#autonomy-checkpoints-vs-fire-and-forget) ·
[`ds doctor`](docs/USAGE.md#is-this-host-ready-ds-doctor)

## Install

Every host needs `git`, `jq`, cron (`crontab`), [Bun](https://bun.sh) and Claude Code, with `claude`
logged in on the host (add more logins later with `bin/ds account add`, see [docs/USAGE.md](docs/USAGE.md#accounts)).
Each project also picks a backend, and the host needs only what the backends in use ask for:

- `orca` (the default) and `orca-lite`: the `orca` CLI with a reachable runtime, and Orca's "Nested
  worker depth" at 2 or more, or a squad's workers fail to start.
- `tmux`: `tmux` on `PATH`.
- `herdr`: its pinned release (Linux and macOS). `bin/ds up --backend herdr` installs it when it is
  missing; by hand: `bun bin/backend/herdr.ts install` in the clone.

The install lists everything missing at once, each with its fix, plus one line for your package manager
(apt, dnf, pacman or Homebrew), and changes nothing until all of it is there.

Optional: [Node.js](https://nodejs.org) (on a Mac: `brew install node`) for lavish, the visual plan
review. Without it, plans are reviewed inline.

```sh
git clone https://github.com/OWNER/dev-studio.git
cd dev-studio
```

`bin/ds up` installs on the first run (next section). To install alone: `bin/host/install.sh --skills`. That links `~/.dev-studio` to the checkout, puts the `/ds-*` commands in
`~/.claude/commands`, installs the skills the squad members use, and starts the
loop with a per-minute watchdog that restarts it. `bin/host/install.sh --check`
changes nothing and fails when the loop or its watchdog is missing. Prerequisites
and fixes → [docs/USAGE.md](docs/USAGE.md#prerequisites).

## Your first squad

1. In a shell on the host, in the clone: `bin/ds up <git-url> --skills`. It installs
   dev-studio if needed, starts the loop, adds the project and brings up its Studio
   and board. Add `--label <name>` to name the project and `--backend
   <orca|orca-lite|tmux|herdr>` to pick where it runs (default `orca`). Without Orca, for example
   on herdr:

   ```sh
   bin/ds up <git-url> --backend herdr --skills
   ```

2. Open the Studio. On Orca it is the `ds-<project>-studio` worktree in the Orca UI. Off Orca, type
   to it from the board's chat panel, or attach to its terminal as the backend's runbook says
   ([herdr](docs/backends/trial-herdr.md), [tmux](docs/backends/trial-tmux.md)).
3. In the Studio: `/ds-start-squad <topic>`. The loop creates the squad.
4. Talk the topic through with the squad's Thinker, then approve its plan.
5. Watch it on the board, and answer questions there or in the terminal.
6. When the squad is done, try its work and close it.

`/ds-board` in the Studio prints the board; `~/.dev-studio/bin/board/board.sh
<project> --serve` serves the web one. Each project picks how finished work lands
(`ce-pipeline`, `no-mistakes`, `direct-PR` or `local-only`) in
[docs/settings.md](docs/settings.md#ship-mode-how-finished-work-reaches-its-target).

## Commands

Slash commands you type in the Studio:

| Command | Does |
|---|---|
| `/ds-start-squad <topic>` | Start a squad on a topic |
| `/ds-board` | Show the board |
| `/ds-q` | Answer a squad's open questions (typed in its Lead or Thinker, not the Studio) |
| `/ds-pause`, `/ds-resume` | Stop work and keep its worktrees, then carry on |
| `/ds-suspend <topic>` | Remove a squad's worktrees, keep its state and branches |
| `/ds-restart` | Start roles fresh: a project and its Studio, a squad or one role |
| `/ds-close-squad <topic>` | Close a finished squad |
| `/ds-roles`, `/ds-limits`, `/ds-accounts` | Change models, limits and accounts |
| `/ds-update` | Pull dev-studio and bring running squads up to date |

All commands → [docs/USAGE.md](docs/USAGE.md#commands-and-skills).

## Docs

- [docs/USAGE.md](docs/USAGE.md) — install and use, step by step.
- [docs/how-it-works.md](docs/how-it-works.md) — one topic end to end, inside a squad.
- [docs/loop.md](docs/loop.md) — the loop: what runs on its own, folder by folder.
- [docs/settings.md](docs/settings.md) — every setting in one place.
- [AGENTS.md](AGENTS.md) — the agent-facing map of the system.
- [conventions/](conventions/) — the rules each part follows.

## Licence

MIT. See [LICENSE](LICENSE).

## Reporting a security issue

Report it privately through GitHub's security advisories: open the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue for it.
