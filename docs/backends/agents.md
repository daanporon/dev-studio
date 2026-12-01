# Adding an agent

dev-studio runs Claude, Codex and Muse as squad roles, on Orca and on every contract backend (tmux, herdr,
orca-lite). This guide lists what another agent needs, file by file. Codex is the model to copy: every piece
below exists for it.

## 1. Account kind

`bin/lib/account-kinds/<agent>.ts`, added to `KINDS` in `index.ts` (`docs/scripts.md`, "Adding an agent's
accounts"). It holds everything about the agent's logins:

- `systemId` and `systemDir(env)`: the agent's own login, the folder it uses with no variable set.
- `envVar`: the variable that points the agent at another login folder (`CODEX_HOME`). With none (Muse), the
  agent keeps one login: set `multi: false` and say why. A start on any other account is refused.
- `command(model, effort)`: the agent's start command as words, `[binary, …flags]`. An empty model or effort
  leaves its flag out. These are the only places in the repo that name the agent's start flags.
- `login`: the login command and how to read its screen, for `ds account add`.

## 2. Launch line

`bin/loop/drivers/agent-launch.ts` builds the line from the kind, so a kind with a `command` needs no new code
there. One line serves both paths:

- **Orca** (`bin/backend/orca.ts` `agentTab`, a non-system account): `env <VAR>=<folder> <command…>`. On its
  own login, Orca starts the agent itself (`worker-start --agent`).
- **Contract backends** (`bin/loop/drivers/contract.ts`): `exec env [<VAR>=<folder>] [DS_MEMBER=… DS_WT=…]
  PATH=<gates>:"$PATH" <command…> <brief>`. The brief goes last, as the agent's one positional argument,
  so the CLI must take a prompt that way (`<agent> [OPTIONS] [PROMPT]`). The seat's env adds `DS_GEN`,
  `DS_BACKEND`, `DS_MEMBER` and `DS_WT`.

**Trust step.** If the agent asks "do you trust this folder?" on its first start in a worktree, and no flag
turns the question off, add a function to `TRUST` in `agent-launch.ts` that marks the worktree trusted in the
login folder, as `codexTrust` does in `config.toml`. Muse needs none: `--trust-workspace` is on its line.

**Which backends can start it.** `bin/backend/launch-lines.ts` reads `LAUNCH_LINES` from the kinds that have a
`command`. Once yours has one, `spawn-squad`'s roster check (`noLaunchLine`) and the capacity picker's rungs
(`canLaunch`) accept it on every backend. Orca starts any agent.

**Side host.** On a side host the contract driver (`agentLogin`) starts only the agent's own login there, and
only an agent with no trust step: the trust step writes this host's files, and the side's `contract` channel
trusts a folder for Claude alone. Codex is refused on a side host with that reason; Muse starts.

## 3. Driver

`bin/loop/drivers/<agent>.ts`, added to `DRIVERS` in `drivers/index.ts`: how the loop starts, pokes, keys and
stops the agent on Orca, and `answerMenu` for the menus it can answer. Set `resumes: false` unless the CLI can
resume the last session in a worktree. On a restart the loop then starts a fresh agent from the role brief and
the journal, and the contract driver refuses a resume with `<agent> restarts start fresh from the squad state`.
On a contract backend the contract driver starts every agent; it reads `resumes` from this module.

## 4. Screen reads (U30)

tmux and herdr report no agent state, so the loop reads the agent's screen (`bin/loop/observers/contract.ts`).
For a new agent, add:

- What working, idle at the prompt, a menu or question, and a crash back to the shell look like. Build these
  from real captures (`tmux capture-pane -e`) kept as test fixtures.
- Its limit notice (`bin/loop/capacity/fingerprints.ts`, as `CODEX_CREDITS_RE`), so a limit marks the
  account limited.
- Where its turns come from for chat: a transcript or rollout file (`bin/loop/chat/codex.ts`), or the screen.
  Codex's come from its rollout files; Muse has no reader, so its chat is read from the screen (`bin/loop/chat/screen.ts`).
- What is read today (captures in `tests/fixtures/screens`, test `tests/loop/agent-screens.test.ts`): Codex working
  (`esc to interrupt`, as Claude), idle (`›` with the greyed hint "Ask Codex to do anything", which `promptDraft` treats
  as empty), its update notice (answered `2`, skip) and trust prompt (`1`), its limit notice with the reset date on the
  next row; Muse idle (`❯`), its billing 402, and no menu. Muse's working screen is not captured yet (the login used
  gave a 402 before any work), so Muse reads working from moved output alone. A crash is the process walk reading no agent.

## 5. Models

Add the agent's models to `conventions/models.conf` (agent, model, label, efforts). A roster row naming a model
missing from the catalog is refused at `ds config set`.

## 6. Tests

- The kind: a fake agent on `PATH` and a sentinel token in its login file; the token never leaves that file
  (`tests/account-codex.sh`, `tests/loop/account-kind-codex.test.ts`).
- The line: Orca's text for a ds account, and the contract driver's start through a fake seat: the line, the
  trust step, a refused resume, a side host (`tests/loop/agent-launch.test.ts`). Add the agent to the
  `canLaunch` test in `tests/loop/pick.test.ts`.
- The screen reads: one fixture test per state (U30).
- A live trial on tmux before a roster uses it (`docs/backends/trial-treehouse.md` is the runbook to copy).
