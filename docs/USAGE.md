# Using dev-studio

A personal way to run many topics of work in parallel while staying in control: a
**Studio** is your thinking home with a glanceable board, and from it you spawn
per-topic **Squads** of role worktrees. Their terminals run on one of four backends:
Orca (the default), `orca-lite`, tmux or herdr. Claude, Codex and Muse have a launch
line on all four ([Which backend to pick](#which-backend-to-pick)).

This page is the step-by-step reference behind the README: install once, bring
up a project, spawn squads, read the board. For the concepts (how one topic
flows through the system, who answers what) see
[`how-it-works.md`](how-it-works.md); for every setting in one place see
[`settings.md`](settings.md); [`AGENTS.md`](../AGENTS.md) is the agent-facing
map of the system.

## Prerequisites

`bin/host/install.sh --check` verifies all of these and changes nothing — run it
first. In short:

- Every host: `git`, `jq`, `crontab` (cron runs the loop's watchdog), [Bun](https://bun.sh) and `claude` on PATH.
  The install names every missing one at once, each with its fix, plus one install line for apt, dnf,
  pacman or Homebrew, and writes nothing until they are all there.
- Per backend, for the backends your projects use ([Which backend to pick](#which-backend-to-pick)):
  `orca` and `orca-lite` need the `orca` CLI with a reachable runtime (`orca status` shows
  `runtimeReachable: true`); `tmux` needs `tmux` on PATH; `herdr` needs its pinned release, which
  `ds up --backend herdr` installs when it is missing (by hand: `bun bin/backend/herdr.ts install`).
  The pinned release is used even when another herdr is on PATH (`brew install herdr`): `ds up` installs it
  next to that one, and stops a project's herdr server left running from another release. `DS_HERDR_BIN`
  names a binary of your own instead.
  The install checks the one you name with `--backend` and each project's own. `install.sh --check` with no project yet checks for Orca;
  `--check --backend herdr` checks for a host that will not use it.
- **A Claude login on the host that runs the workers.** `claude` logged in there (`~/.claude`) is
  enough to start: dev-studio lists that login as `system`. Add more with `ds account add`
  ([Accounts](#accounts)). You add nothing in Orca.
- The role skills the agents invoke, installed **on the host** (the squad agents
  run there as Claude Code): `ce-brainstorm`, `ce-plan`, `ce-work`,
  `ce-code-review`, `ce-compound`, `ce-babysit-pr`, `lfg` (the compound-engineering
  plugin) and `no-mistakes`. Install them with `bin/host/install.sh --skills`
  (which runs `bin/host/install-skills.sh`: the `compound-engineering` plugin via
  `claude plugin` into every Claude account on dev-studio's list, and `no-mistakes` via its
  official installer; its skill is put in `~/.claude/skills` when missing and linked into each account's `skills/`). Verify with
  `bin/host/install-skills.sh --check` (one verdict per account; exit 1 when one is broken).
- **Lavish (OPTIONAL)** — a visual HTML review surface the Thinker can offer for a plan
  (`roles/thinker.md`); the operator annotates the rendered plan instead of replying inline.
  Install the skill so agents discover it: `npx skills add kunchenguid/lavish-axi --skill
  lavish -g` (also run by `bin/host/install-skills.sh`). It needs Node.js (on a Mac: `brew install node`). No other setup — the CLI runs on demand
  via `npx -y lavish-axi`, and **Lavish picks its own network binding**: loopback, or this
  machine's Tailscale address when it detects a tailnet (phone-ready MagicDNS link). It's
  optional — without it the Thinker just uses inline plan approval. Answer a plan question `lavish`
  and the Thinker asks it again once the page is ready, with its link on the card. A review page on the board
  opens the session while it is still there and the page itself otherwise, and "Open in Lavish" on
  that page starts the session again. Pages and their files live in
  `state/<label>/pages/<topic>/` (the Studio's in `pages/_studio/`), not the worktree, whose
  `.lavish/` and `.scratch/` are lost on close (they are rescued to `pages/<topic>/rescued/`). What a
  role left in its Claude scratchpad is copied to `state/<label>/notes/<topic>/<role[-suffix]>/` when
  its worktree is removed, so a closed Researcher's notes are kept. Security: a tailnet-bound
  Lavish server is **unauthenticated and can serve local files** to anyone on the tailnet, so
  keep the tailnet trusted, or set `LAVISH_AXI_HOST=127.0.0.1` to force loopback-only (view it
  over an SSH tunnel).
- **Archify (OPTIONAL)** — a diagram maker the Thinker and the Studio can use on the review pages they show you
  (`roles/thinker.md`, `studio/studio.md`): a flow, a unit graph, a sequence, a data model or a timeline as a checked,
  interactive diagram, added next to the full text (never instead of it). Lavish stays the review surface; comment on the
  text around a diagram, because a click on a diagram box opens Archify's own detail panel. Only the Thinker and the
  Studio get the skill. Install: `npx skills add tt-a1i/archify --skill archify -g` (also run by
  `bin/host/install-skills.sh`; needs Node.js); `bin/host/install-skills.sh --check` reports it, a warning and not a
  failure when it is absent. Without it the pages carry on without diagrams.
- **On Orca only: "Nested worker depth" set to ≥ 2** (default is 1). A squad is
  Studio → Lead → Builder, and a Lead-dispatched Builder is **depth 2**, so with the
  default 1 every Builder start fails with `nested_worker_depth_exceeded`. `install.sh`
  checks and warns. To set it:
  - **Local Orca desktop:** Settings → Agent Orchestration → "Nested worker depth" → 5.
  - **Remote `serve` host** (the UI can't reach it — it's host-only, hidden from paired
    clients): on the host run **`bin/host/set-orca-depth.sh 5 --auto`** once (it stops Orca,
    sets it via the profile-state export→edit→import path, and restarts). If it can't
    auto-detect how Orca runs, stop Orca, run `bin/host/set-orca-depth.sh 5`, start Orca.
    **Never hand-edit `orca-data.json`** — it's a SQLite-mirrored store and a raw edit
    makes Orca refuse to start. The why + full detail: `docs/orca-notes.md`.

## Setup

Clone this repo **onto the host that runs the agents**, at an absolute path the squads' agents can
read (they run in the *target* project's worktree, so their specs point back here
by absolute path):

```sh
git clone git@github.com:OWNER/dev-studio.git
cd dev-studio
shellcheck bin/*/*.sh bin/backend/*.sh && ./tests/squad-state.sh && ./tests/backend-seam.sh
```

## Install the commands (once per host)

The `/ds-*` slash commands live in this repo, but the Studio and squad agents run
inside each *project's* worktree — a different folder, where
Claude Code can't see this repo's `.claude/commands/`. Install them into your
global command dir so they work everywhere. One command does it all:

```sh
bin/host/install.sh --check    # verify prerequisites and required loop installation; change nothing
bin/host/install.sh --skills   # link commands, install role skills, and install the loop + watchdog
```

On a host without Orca, add `--backend <tmux|herdr>` to both, or start straight away with
`bin/ds up <git-url> --backend herdr`, which installs for you.

`install.sh` first **preflights** the prerequisites: a missing `git`, `jq`,
`claude`, or, when Orca is used, reachable Orca runtime stops it with a one-line fix, while a
missing Claude login or low nested-worker depth only warns. Orca is used when `--backend` is `orca`
or `orca-lite`, when any project here runs on one of them, or when there is no `--backend` and no
project yet. It then
**symlinks** the commands (so they always reflect this checkout) and points
`~/.dev-studio` at it (the stable path the commands resolve scripts through),
**prunes** links for commands deleted since the last install (foreign files are
never touched), and **installs the required loop** with its systemd user unit and minutely
watchdog (`bin/loop/loop.sh --ensure`). On a Mac where
somebody is logged in on the desktop, a LaunchAgent (`~/Library/LaunchAgents/ds-loop.plist`) runs it instead, so the
agents can read the login keychain ("The loop starts at your desktop login", below). Other hosts run it through the
watchdog. Missing Bun is an error; `--check` also fails when the loop database, migration
mark or watchdog is missing. The retired `--no-loop`, `--no-sweep` and `--sweep` options
are rejected. Existing runtime files are copied into `state/<label>/loop/` without
replacing newer data; the operator backs up and removes the old marker directories after
the new code is active. See the historical [switch runbook](runbooks/loop-switch.md).
and with `--skills` also installs the role skills. It ends by
printing the next step (`~/.dev-studio/bin/ds up <git-url>`). A
later `git pull` updates existing commands' content with no re-install; re-run
`install.sh` after a pull that **adds or removes** a command (a new file needs its
own symlink) or if you **move** the checkout. It's idempotent — running it after
every pull is safe. Without installing, `/ds-board` in a Studio worktree shows "No
commands match" — run `<dev-studio>/bin/board/board.sh <project>` directly, or install.

### The `/ds-*` commands in a Muse terminal

Muse never sees `~/.claude/commands/`, so the symlinks above don't reach it.
Instead, one wrapper skill — `ds` (source: `skills/ds/SKILL.md` in this
checkout) — routes any `/ds-*` request to the live
`.claude/commands/ds-<cmd>.md` body and follows it verbatim. Command bodies
stay live by reference, so a `git pull` is fresh with no reinstall.

Install and refresh it with:

```sh
bin/host/install.sh --skills          # full install, includes the Muse ds skill (quiet skip when `muse` is absent)
bin/host/install-skills.sh --muse-only  # refresh just the Muse skills — this is also the `/ds-update` hook
bin/host/install.sh --check           # verify, change nothing (reports a `muse: ds skill ok` line when `muse` is present)
```

Caveat: a command file's `allowed-tools` frontmatter is **unenforced
advisory on Muse** — it grants nothing and restricts nothing, so every
`ds-*` command runs on ambient permissions. In particular `/ds-update`
runs `git fetch` + `git reset --hard origin/<its branch>` in the dev-studio checkout and restarts squads: confirm with
the operator before running it from Muse when the worktree has
uncommitted work.

Claude Code users see no behavior change: the `~/.claude/commands/`
symlink path is byte-identical to before.

### Codex terminals

The Roles tab offers Codex models and each model's supported reasoning efforts.
The host's Codex configuration chooses the provider (including Azure); select a
model that provider can serve. The loop starts Codex roles, delivers questions and
answers, and restarts them fresh from their journal and role brief. See
[`conventions/models.md`](../conventions/models.md#codex-roles) for fallback setup.

After installing Compound Engineering for Codex or Claude, install the role skills
and the `ds` wrapper for `/ds-*` commands:

```sh
bin/host/install-skills.sh --codex-only
bin/host/install-skills.sh --codex-only --check
```

The full `bin/host/install.sh --skills` install and `/ds-update` also refresh Codex skills
when the CLI is present. Existing operator-owned skill folders are preserved.

## Where to run what: `up` in a host shell, squads from the Studio

Two different contexts, and mixing them up is the most common first stumble:

- **`ds up` runs from a plain host shell.** It only touches worktrees, repos and the
  Studio's own tab (no orchestration), so run `bin/ds up <git-url>` from a normal
  SSH/terminal session on the host — it creates the `ds-<project>-studio` worktree for you.
  It is a plain command, not a slash command. **Don't** run it from inside an Orca agent
  terminal bound to another project (it warns if you do).
- **Everything orchestration runs from the Studio terminal.** `spawn-squad` (creating
  Runs, starting workers), escalations, restarts — each needs a **sender terminal**: it
  only works where `ORCA_TERMINAL_HANDLE` is set, i.e. **inside a live Orca terminal**. A
  bare shell fails these with `no_active_sender_terminal`. The Studio worktree `up` just
  created **is** that Orca terminal (open it in the Orca UI), so you run `/ds-start-squad`
  and the rest from there — never from a bare shell.

## Bring it up (per project)

Each project is a **separate instance**. From a plain
host shell in this repo, the easiest form is a git URL — it clones the repo for you
(like firstmate: into `repos/<project>/`, gitignored, never pushed) and registers
that local path:

```sh
bin/ds up https://github.com/you/your-app
```

If the project is already a registered Orca repo, pass a selector instead (no
clone): `bin/ds up name:your-app`. Confirm registered repos with `orca repo list`.

Either form creates one worktree **under that project**:

- **`ds-<project>-studio`** — your thinking home + the board + where you spawn squads.

`up` is the whole start in one command (U53), each step skipped when it is already done: it installs
dev-studio when `install --check` fails (`--skills` adds the role skills), starts the loop unless it runs,
adds or reconciles the project, has the loop start the Studio, and starts the board. A fresh clone of this
repo is enough: `bin/ds up <git-url>` ends with the loop running, the Studio up and the board's address printed,
and a second run changes nothing.

The loop starts the Studio the way it starts every role: claude with the `studio` row's model and effort (the
project's `studio` row, else `conventions/roles.conf`'s), the Studio's auto-compact window
(`auto_compact_studio`) and its skill list, on the default login, or on `--account <id>` (`ds account list`)
when you pass one:

```sh
bin/ds up name:your-app --account acctB
```

`up` waits until the loop has adopted the Studio's terminal (`DS_UP_START_WAIT_S`, default 180 s); if claude
never comes up, the board shows a "Studio start failed" card with the command to start it by hand. A Studio
already running in the worktree is left alone. With the loop down, an Orca project's Studio is started directly
(the loop adopts it once it runs, from `studio_handle` in `state/<project>/dispatcher.json`).

**Bringing a project back after a reboot.** The loop comes back by itself (systemd, the cron watchdog, or on a Mac
its LaunchAgent once you log in on the desktop), but it
never starts a Studio on its own. A project whose Studio has no terminal in its worktree for about 2 minutes, with no
start, restart or backend move under way and no removal open, gets one **"Studio not running"** card on Needs you
saying when the loop last saw it:

- Its worktree is still on disk: the card offers **Start Studio** (and **Not now**). Start Studio has the loop start
  the Studio there as `up` would (the `studio` row's model and effort, the loop's account pick, the project's
  backend); the card clears once the loop adopts the new terminal. Not now only clears it.
- Its worktree is gone: the same title, no button, and the text says the worktree is gone and to run
  `bin/ds up <project>`, which makes the worktree and starts the Studio. The worktree is checked again when you press
  Start Studio: if it went in between, nothing starts and the card comes back in this form.

You need not wait for the card. While a project's Studio is down, the Studio's robot in the board's bottom-right corner
is broken: click the robot and **I stopped. Start me again** starts it the same way; the Studio also stays in the
full-screen chat's switcher, marked `down`, and its chat shows the same button with the message box off; and
Settings › Doctor has a Start Studio button on each `studio` warn line, for any project on the host. When other
terminals are open in the Studio's folder, the press asks first and names them. A press while the Studio already runs
or is starting says so and starts nothing. The **"Studio terminal not adopted"** card offers Start Studio too, when the
worktree is on disk and holds no terminal that could be the Studio.

The card comes once per loss: dismissed, it stays away until the Studio has run again and been lost again, or until its worktree appears or goes (the card then changes to the other text). A start
that fails shows "Studio start failed" with the command to start it by hand; a hung Studio that still has its
terminal is the other card, "Studio not responding" (Restart Studio).

**A happy tap.** When you tap the Studio's robot to ask him something, he is happy: his eyes turn into two little arches and he smiles wide for as long as the question box is open, and for the first second his coloured dots race round him and his glow flashes. Closing the box or sending the question brings his normal face back. A paused, stopped or limited Studio only opens the bubble, and with reduced motion only the face changes.

On a short page (480px high or less, as when an Android keyboard shrinks it) the question bubble covers the robot, so **Is everything OK?**, the text box and **Ask** stay on screen; close it with ✕ or a tap outside.

**The Studio menu.** While the Studio runs, the bubble that opens from the Studio's robot has a ⋯ menu, and so does the
full-screen Studio chat's header (the small chat panel has none). The menu holds:

- **Reload instructions** — the Studio re-reads `AGENTS.md` and `studio/studio.md` (the loop types it in once the
  Studio is idle); no squad is touched. `/ds-reload` in the Studio still reloads every squad too.
- **Restart Studio…** — asks first: the Studio's conversation ends and a new one starts from its journal, on the same
  account and model. An idle Studio offers **Restart**. A working one offers **Restart when idle** (the loop waits
  until it sits idle at an empty prompt, then restarts it; a Studio that starts working again right before the close
  keeps going and the restart waits for the next idle moment) and **Restart now** (it stops mid-turn).
  A Studio at a usage limit restarts on an account with room (the one the loop would move it to), not on the full one; when every account is out, nothing restarts and the Studio's limit card says until when.

While a restart waits for idle the robot's name (its tooltip, and what a screen reader says) ends in **restart waiting**, the text board's Studio
line says `restart waiting for idle`, and the menu offers **Restart now** and **Cancel restart** in place of Restart
Studio…. Once the loop is on it, the tag reads **restarting** and Cancel is gone. The chat stays open through a
restart and shows the new conversation once the Studio is up. Answering a "Studio not responding" card with Restart
Studio while one waits restarts it at once.

The project's name is the repo's, or `--label <name>`; a second project from the same repo takes its own
label (its own clone in `repos/<label>/`, state and Studio). A label already up with another repo is refused.
`--backend <orca|orca-lite|tmux|herdr>` picks where the project runs, checked as a squad's backend is: on
first bring-up it becomes the project's backend, the Studio's (squads start on it), and a roster role naming an agent the backend
cannot launch is refused before anything is made (Claude, Codex and Muse have a launch line on every backend). Off Orca the Studio's worktree comes from
the project's worktree tool (`--worktree <auto|git|treehouse>` writes `worktree_provider`), and the loop
alone starts it, so `up` stops when the loop is not running. A project keeps one backend for its Studio and
squads: `bin/ds up <label> --backend <x>` on a project already up moves it (the loop starts the Studio on
`<x>` in a new worktree, closes the old one and switches the project, keeping the Studio's account history). It
is refused while any squad of the project is open, a paused one included. There is no `default_backend` setting:
`ds config set … default_backend` is refused, naming that command.

```sh
bin/ds up https://github.com/you/your-app --backend tmux --label your-app-tmux
```

State lives under `state/<project>/`. It's idempotent — re-run to reconcile after
a worktree is killed. Then work in the Studio: `up` ends with how to reach it (the
`ds-<project>-studio` worktree in the Orca UI, `tmux -L ds-<project> attach -t _studio`,
or herdr's command). Run it once per project you want to orchestrate.

## Start a project on a backend

`bin/ds up` is the one command that starts a project; run it from a plain host shell in the dev-studio clone. Every
flag is optional:

```sh
bin/ds up <git-url|name:<repo>|<label>> [--label <name>] [--backend <orca|orca-lite|tmux|herdr>] \
          [--worktree <auto|git|treehouse>] [--account <id>] [--skills]
```

- **`--label <name>`** names the project (default: the repo's name); its clone is `repos/<label>/`, its state
  `state/<label>/`. A second project on the same repo needs its own label; a label already up with another repo is refused.
- **`--backend <x>`** says where the project's Studio and squads run (default `orca`). It is written once, as
  the Studio's `studio_backend`, on the first bring-up. Off Orca the loop starts the Studio, so `up` stops when the loop is not running.
- **`--worktree <auto|git|treehouse>`** picks the worktree tool (`worktree_provider`); `auto` is the backend's own.
- **`--account <id>`** starts the Studio on that Claude login; **`--skills`** also installs the role skills.

`bin/ds up --help` lists the same flags. A second run changes nothing.

The repo needs at least one commit, because every worktree is made from one. On a repo with none, a first
`bin/ds up` saves no project: it prints the `git` commands that push an empty first commit, and you run it again.

**Moving it later.** `bin/ds up <label> --backend <x>` on a project that is already up moves it: the loop starts the
Studio on `<x>` in a new worktree, closes the old one and switches the project. It is refused while any squad of the project
is open (a paused one too), so close them first. The squads you start afterwards run on `<x>`; the Studio always follows
the project's backend (`conventions/backend.md`).

**What still needs Orca.** The main host needs Orca only for projects on `orca` or `orca-lite`: `bin/host/install.sh`
and `ds doctor` check it then. The agents do not: Claude, Codex and Muse have a launch line on all four backends. A
[side host](#join-a-side-host) needs no Orca; it starts Claude and Muse, but no Codex. Accounts do not
need Orca: the list, `ds account add` and the skills install (`bin/host/install-skills.sh`) work from loop.db
([Accounts](#accounts)). To try two backends
on one repo, follow [backends/side-by-side.md](backends/side-by-side.md).

## Join a side host

A side host is a second machine that runs agents for your main host. On it, clone dev-studio and run one command in a
plain shell:

```sh
bin/ds join <main-host>[:<port>] [--name <name>] [--repo <git-url>]... [--new-main-key]
```

- **It needs** `bun`, `git`, `jq`, `claude` (logged in), `crontab`, `tmux` or herdr, and its own git and GitHub
  credentials: `gh auth status` must pass. `--repo <git-url>` also runs `git push --dry-run` against that repo.
  `join` names everything that is missing, exits non-zero and changes nothing. It checks credentials; it does not set
  them up. A side host needs no Orca.
- **It installs** what `ds up` installs, with the side loop's unit (`ds-side-loop.service`) in place of the main
  loop's, and adds no project and no Studio.
- **It asks main to accept it** and prints this host's key fingerprint. On main, run `bin/ds host list`, check that
  the fingerprint matches, and run `bin/ds host accept <name>`. `join` waits for up to 15 minutes, then starts the
  side loop and prints `join: connected`. The private key stays in `state/link/host.key` (mode 0600).
- **It pins main's key.** `join` prints `join: main's key fingerprint …, pinned in state/link/main.pub`. On main,
  `bin/ds host accept` (and `bin/ds host key`, and the board's join card) print main's fingerprint: if it differs,
  this is not main, so stop. From then on the side refuses any main that cannot sign with that key, even on main's
  address. A side that joined before this check has no pin and stays off until you run `bin/ds join <main>` on it
  again. If main's key really changed (a new main state root), or the host joins another main, `join` refuses it; run
  it with `--new-main-key`.
- **The role skills** are installed for this host's Claude logins once main accepts it (log `claude` in first). A
  failed install does not stop the join; the side loop tries again, and while a login that main also knows lacks a
  skill, main shows a card naming the host. Run `bin/host/install-skills.sh` on that host to repair it.
- **The network.** `<main-host>` is main's tailnet name or address: the link itself adds no encryption, so a plain
  connection only goes to loopback or a tailnet address (an `https://` url
  uses TLS).
- **`--name`** is the name main knows this host by (default: the machine's short name). `<port>` defaults to 7790.

**Accounts:** a side host starts work only on an account that has a login there. Log one in from its row in
**Settings → Accounts** with **Log in on <host>** ([Accounts](#accounts)).

**On the board,** once a side host is accepted, the Machine section has a button per host: `main` first, then the
side hosts in name order. It shows one host at a time: its four numbers, utilization card and Top by
RAM | CPU table, from the figures that host reported. A button names its host's worst problem (`swap high`,
`disk critical`), so you see a problem on a host that is not shown. A side host with no fresh sample (older than three
sampling cadences, or none yet) reads `no numbers` and shows how long it has been silent. The Machine tile shows the host with the worst
level and names it; `main` wins a tie, and a stale side host never counts. The text board's `MACHINE` line is main's.
With no side host the panel and the tile show main alone.

**Hosts on the board.**

- **A join request** is a Needs-you card with the host's name and key fingerprint, and main's own key fingerprint.
  Check both match what `ds join` printed on that host, then press **Accept** (2 seats) or **Reject**. If the host asks again with another key before
  you answer, the answer is refused.
- **A member on a side host** carries a chip with the host's name in its squad's crew list. One on main has none.
- **Settings → Hosts** has a card for main and for each accepted side host. The card's head has the name and its state
  (main, online or offline, and behind, draining or fenced when they apply). Below are labelled facts: commit, seats used
  and free, load, last seen, the brake (with the line it hit while it holds starts) and the logins found there (main:
  see Accounts). The buttons are at the foot of the card. Under the cards is the join command in full, and the
  `link_listen` hint while main's link server is not running.
- **Settings** on a card opens Agents & nudges → **Host** with that host chosen (the other categories' Host tabs keep
  the choice). One line above the keys says that a change applies to every project on that host. Each key shows its
  source: `default`, `override` or `env on that host`. **Save on <host>** sets an override and **Reset** drops it, as `ds host set|rm` do (on a side host those two refuse and name the command to run on main). Main places work by its own override or
  default, so a key the side host sets in its environment shows both values. Keys that hold file paths or globs are
  set only with `ds host set`. Main's seats are each project's `max_builders`, in Settings → Agents & nudges.
- **Remove** on a side host's card asks first, then deletes the host's key, as `ds host remove` does.
- **Projects**, below the cards, lists every project main's loop runs with its own **side hosts** switch (on by default),
  saved from any project's board. The same as `ds limits set <project> side_hosts off`. With it off, that project's new
  Builders, Testers and Researchers start on main only, so it waits longer when main is full. It does not move or stop
  what already runs on a side host (that carries on, and may restart there; **Move to main** brings it back), and it does
  not remove files already copied there. It covers all side hosts at once.

**Fenced hosts:** a side host cut off from main for `host_grace_min` fences itself: it stops its workers and keeps the
time. Main fences it too, requeues the units it ran, and takes no new start there. It clears by itself once the host is
back with nothing live on it (event `host_returned`); a fence time main has cleared is never read as a new fence, so
the host's repeated report cannot shut it out again. `ds host list` shows `fenced <seconds>` on the host's line,
`ds host show <host>` its `fenced_at`, and the Builders tile names it.

**Drain a side host:** `bin/ds host drain <name>` stops new starts there. The members it already runs carry on, finish
and may restart there. `bin/ds host undrain <name>` lets it take new starts again. `ds host list` shows `draining`.

**Drain from the board:** Settings → Hosts has **Drain** (then **Undrain**) on each side host's card, the same write as
`ds host drain` (event `host_drain_set`, `by: board`); main's card has none. While it drains the card shows how many members
still run there ("0 running: safe to switch off"). **Move all to main** (shown while draining with members running) files one
move per member, as **Move to main** on each does; the card lists each one: waiting for idle, moved, or refused with the reason.
A side Builder's unit window has **Move to main** next to `on <host>`, and says `moving to main` while a move is open.

**Move one member to main:** open the member's ⋯ menu in the squad's crew list and press **Move to main**. Once the
member is idle, it writes a journal checkpoint; a Builder commits its work first. The loop then pushes the Builder's
branch from the side host, closes the member there and starts it again on main when main has room (a Builder's unit
goes to its next attempt, on `<branch>-r2` and so on, from the pushed commit). Only commits move: with uncommitted
files the move is refused, the member carries on and its row says why. The old worktree stays on the side host.

**If main cannot be reached:** a main with no side host yet does not run its link server. On main, run
`bin/ds config set <project> limits.conf link_listen on` (`link_port` defaults to 7790), then run `ds join` again.

**Updating:** a side host follows main. When an update of main ends (`ds update <project>`), each online side host is
sent the commit main is on: it resets its checkout to that commit, reinstalls and restarts its side loop. A host that
was away gets it when its link is back. A host still behind 10 minutes after that raises a Needs-you card with the end
of its update log; **Update** on the card sends it again. Settings → Hosts shows each host's commit next to main's.
A side host's branch on `origin` must hold main's commit, so keep it on the branch main is on. A host whose code is
older than this feature cannot take the job: run `bin/host/update-host.sh` on it once.

Running `ds join` again is safe: an accepted host goes straight on to the connection. `ds up` is refused on a side
host, and a host that already runs a main loop's project cannot join.

## Is this host ready? `ds doctor`

`ds doctor [--json] [--wait <s>]` asks the running loop to check its own host and prints what it found: tools
(`git jq bun crontab`, the agents' binaries; the install checks the same list), the `gh` login (a token kept in the system keyring fails, with the
`--insecure-storage` fix; on a Mac it passes when the loop and its terminal servers can reach the login keychain), read access to each project's repo, each agent login folder, the backends the projects use (Orca answers, `tmux` is there, herdr is the pinned version; a `DS_HERDR_BIN` of
another version only warns; with no project yet, Orca only when it is installed), a project's herdr server of
another release,
and free disk. Main's own block adds one `WARN  studio  no Studio running for <label> since <time>` line for each project whose Studio is
not adopted (fix: press Start Studio on the board (the Studio's robot or Settings › Doctor), or run `ds up <label>`; only `ds up <label>` when the worktree is gone, and close the extra terminal when several could be the Studio); a project whose Studio runs has no line,
and test-named projects are left out. Each line is `pass|WARN|FAIL  <check>  <detail>` in aligned columns (coloured on a terminal, plain when piped or `NO_COLOR` is set), under a host header with its counts, and a warn or fail adds a `fix:` line; with more than one host a summary line closes the output. The checks run
inside the loop, so a tool that is on your shell's PATH but not the loop's shows as a fail. It exits 1 on any fail,
and also when no loop runs (start it with `ds loop start`); it never checks from your shell. A second `ds doctor`
while one runs shares its answer. On main it prints one block per accepted side host after main's own, each run by
that host's own loop (the `doctor` host job), plus a `version` line (warn when its commit is not main's). A host with
no live link is one `WARN  link  link down since <t>` line (an offline laptop is normal; nothing new goes to it),
an older dev-studio is one `runs an older dev-studio` line, and a silent host is `no answer in 40s`; none hangs the
command. On a side host, `ds doctor` asks that host's own loop and
prints its checks and a `link` check (up to main, or down since when and why). Its `repo access` lines are the repos main's projects run on (main sends them with the check), never projects left in the side's own earlier loop.db; a side host with no agent account yet shows `agent logins` as a pass that says so.

`ds doctor --host local` asks main for its own block only (no side host is asked). `ds join` and `ds up` run the doctor
themselves as their last step, once the loop runs: `ds join` prints the side host's block, `ds up` main's (`--host local`).
A fail prints its fix and a closing line (`joined, but work will fail here until this is fixed`, `up is done, but …`); no
answer in 45 s (`DS_JOIN_DOCTOR_WAIT_S`, `DS_UP_DOCTOR_WAIT_S`) prints `doctor: the host check has not answered yet (normal while the loop starts); run ds doctor in a minute`. The exit code
does not change. `--no-doctor` skips the step.

The board shows the result in **Settings › Doctor** (`#settings/doctor`), one card per host: its result (pass, warn or fail) and
age at the top, then each `FAIL` and `WARN` line with its fix under it, and a **problems only** / **all N checks** switch to list the
passes too. A fix's command sits in a box with a copy button, and times show in your own time zone (the terminal's `ds doctor` prints
UTC). It shows the newest stored result per host, with its own age (`just now`, `12 min ago`, `(old)`
after a day); the board never runs a check when it loads or polls. While a host has a `FAIL`, the header's **Settings** button
carries a red dot (amber for `WARN` only or a result older than a day) and its tooltip names the checks. A click opens Settings on
General, where the **Doctor** menu entry carries the same dot. **Check now** at the top of the tab files the same request
as `ds doctor` and shows `checking…`
until the loop answers (about a minute); with no answer after two minutes it says so and the button works again.

## Start a feature squad

From the Studio terminal, describe the topic in plain words — `/ds-start-squad`
derives the slug, framing, and repo for you:

```sh
/ds-start-squad add a login page to the web app
```

With explicit flags (`--repo` + `--topic`) it passes them straight through to
`bin/commands/spawn-squad.sh`, which stays the underlying entry point:

```sh
/ds-start-squad --repo <project-selector> --topic add-login [--autonomy checkpoints|lfg] [--framing "what this squad should do"]
```

The board's **Start squad** dialog starts a squad too, through the loop with no Studio turn: it files a
`squad-start` request, and the loop writes the brief (up to 32 KiB) to
`state/<project>/framings/board-start-<request>.md`, names the squad and writes its running wish, as
`/ds-start-squad` would. The brief box starts five lines tall, grows with its text to 16 lines or 45% of the
screen (whichever is less), then scrolls. A name you type is used as is (a taken one is refused at once). Leave it blank
and one short model call on the Studio's own agent and account picks a 2-4 word name from the brief
alone; when that call fails or answers something that is not a name, the brief's first words are the
name, with `-2`, `-3` … when it is taken. While it starts the board lists "starting a squad: …" under
Waiting, and a failed start shows its error there. A second Start with the same brief while one is
open is refused. A text pasted into the brief that would take it over 32 KiB goes as a `pasted-<HHMM>.txt` attachment instead, and the box keeps its text. A start can carry up to 8 attachments (pictures: PNG, JPEG, WebP or GIF, at most
5 MiB each; text files, at most 10 MiB each; PDFs and archives (`.tar.gz`, `.tgz`, `.tar`, `.gz`, `.zip`), at most 10 MiB each; the kinds are listed under
"Attach files in the Chat panel"), uploaded while the dialog is open to `state/<project>/chat-files/_start/` (pruned after
`chat_files_keep_d` days, like chat images). When the loop starts the squad they are copied to
`state/<project>/framings/board-start-<request>/` and kept with the brief, never pruned, and the
brief ends with an `## Attached images` section for the pictures and an `## Attached files` section for
the text files, PDFs and archives, each listing absolute paths, so every role that reads the brief can open them.
A file is never pasted into the brief. Some roles (Codex, Muse) may not read PDFs; the dialog does not
warn about it. Attachments are not checked for secrets.

The dialog is laid out like every other popup with a form: labelled fields, **Cancel** at the bottom left and the amber
main button (**Send**) at the bottom right. Closing a popup puts the focus back on the button that opened it. Esc closes
a popup, except Rename squad, Cancel unit, Take back approval, Dismiss a proposal and Go AFK, which hold typed text:
close those with ✕, a click outside or their Cancel button (Go AFK has none). In Rename, Esc inside the name field
also closes it.

A squad that finds work for a new squad (feature or testing) proposes it instead of handing you a command.
The proposal is a **Needs you** card, "Start squad <topic>?", and a row in the squad page's **Proposed squads**
box, with who proposed it, the briefing and the type, start and autonomy it asks for. A suspended or on-hold
squad's proposal keeps its card (and its line in the morning brief), though its questions stay out; the squad's
Lead reads that you started it from the board when the squad resumes. **Start…** opens the Start
squad dialog filled with those: the project is fixed, you can edit the rest before you start, and the proposal
leaves the board once the loop starts the squad. A proposal for another repo offers **Copy command** to start it
from a terminal. **Dismiss** drops it and tells the proposing squad's Lead.

**Discuss**, just before **Start…** on every open proposal, sends the proposal to the project's Studio and opens the
Studio chat. The Studio reads the full brief (`ds proposal show <project> <topic|-> <id>`), tells you in plain words
what it asks, and recommends to start it, dismiss it or fold it into another card. It changes nothing itself: you
still press **Start…** or **Dismiss** on the card. The button is off, with the reason under it, while the proposal is
starting or when the board has no adopted Studio for the project. Each press costs one Studio turn.

A proposal for another project's home repo (or filed with `propose-squad … --project <label>`) goes on that
project's board instead, even when it has no squads: the card says `by <project>/<topic> <role>`, **Start…** starts
it there, and starting or dismissing it tells the proposing squad's Lead.

An MCP client's own proposal (`propose_squad`, "Connect an MCP client" below) belongs to the project, not to a
squad: its Needs you card names it `<client> (MCP)` (a project with no squads shows it too), and the text board
(`bin/board/board.sh`, `/ds-board`) lists it on a line of its own. Only the web board starts one, with **Start…**. **Dismiss** removes it,
and **the reason you type is shown to the client**.
A proposal whose slug is already a squad of the project is refused when the client files it.
The Linear watch is a source too: its cards say `by Linear` ([Tickets assigned to you](#tickets-assigned-to-you)).
So are the watched folders: `by Watched folders` ([Watched folders](#watched-folders)).

This creates the squad's Run + task and starts **the Lead + the Thinker** (the
Lead `run-use`s the Run to become its coordinator). **Builders are on-demand** —
the Lead spawns one per unit from the Thinker's plan, never before there's a plan
to build. So a fresh feature squad is just Lead + Thinker until the plan is ready.

## Start a testing squad

From the Studio terminal:

```sh
/ds-start-squad run the app and smoke-test the checkout flow --type testing
```

The Tester runs the dev env and surfaces issues. **You test by hand and mention
everything you see** — send each observation to the squad's Run:

```sh
orca orchestration send --to run:<squad-run> --subject "<what you saw>" --type question
```

The Lead routes both streams to the Thinker, which triages each and proposes a fix
squad for a confirmed bug (the card above); the testing squad builds nothing itself.

When the Tester brings the env up it reports where it's reachable, and the Lead
records it in the squad state (`set-devenv`) — so the board shows **dev env:
`<url>`** for that squad. That's the one env everyone uses: the Thinker reasons
against it, you open it to test by hand (over your tailnet), and no role starts a
second one. On the web board (`--serve`) the URL is a clickable link.

Roles can also publish what they host with `ds expose <name> <url> [--note <text>] [--squad]
[--stop "<cmd>"] [--self] [--ports <p,p>]` (`ds unexpose <name>` or `ds expose --remove <name>` ends
it, `ds exposed` lists open entries, `--all` includes ended ones). The board's squads table has an
Exposed column (the count of entries you can open, then muted `· N down`);
a squad's Exposed box links only entries that are up and reachable, and one muted line says how
many are down, host only or not checked yet (click it for the details, never as links). A
`--self` entry is never listed, and there is no Running now list. An entry made inside a role worktree belongs to that
member and ends when it goes; `--squad` keeps it until the squad closes (use it for a detached env).
Every entry ends when its squad is done (`squad-done`) or closing (`squad-closed`), and `ds expose`
refuses a squad that is done or closing. The loop probes each entry and ends one that stays down
longer than `expose_down_min` (default 15 min). `set-devenv` keeps working.

**Keep a Tester up for hand testing.** In a feature squad the loop closes a Tester once its pass
ends. To keep its stack up for you, ask for a held one: `ds request tester --suffix <s> --hold`
(the Lead, or you from the Studio; `--hold` on a Tester already running holds it without a restart).
A held Tester is not closed after its pass, may `ds expose` on a done squad, and its entries stay on
the board when the squad is done. It stays up until you stop it
(`bin/commands/close-role.sh <project> <topic> tester-<s>`, or ask the Lead) or the squad closes; its entries then end
and their stop commands run.

**Keep finished Researchers.** A Researcher that finished (its task completed on Orca, or a
`ds finish` row off Orca) and whose agent stopped is retired by the loop within a few minutes, in
every squad type: its review pages and notes are copied to `state/<project>/pages/<squad>/rescued/`
and its worktree is removed; its branch stays, and a worktree with uncommitted or unpushed work is
kept as a leftover. A follow-up question then needs a new Researcher. One that is working, starting,
paused, being cancelled or that you stopped is left alone, and so is one whose Orca task failed (it
goes when the squad closes). To keep a squad's finished Researchers, run
`bin/role/squad-state.sh state/<project>/squads/<topic>.json keep-researchers on` (or ask the
Lead); `off`, the default, retires them again from the next tick. Closing or suspending the squad
still removes them.

**Quiet Reviewers close too.** A Reviewer that sent its report and then had no mail or operator chat,
in or out, for [`reviewer_idle_h`](settings.md) hours (12; `0` = off) is closed the same way: notes
copied out, worktree removed, unsaved work kept as a leftover. Only mail and chat since that Reviewer was
asked for count, so a restart does not reset the clock. A Reviewer that is working or paused, has unread
mail or an open question, sits on an unreachable host, never sent a report or that you stopped stays.
One that recorded `ds finish` is closed once its agent stops. A follow-up after the close needs a new
Reviewer, which reads the change again.

`--stop "<cmd>"` registers how to stop what the entry hosts (one line, at most 500 characters; write
it so it works from any folder, e.g. `docker compose -p <name> down`). When the entry ends with its
squad or its owner (not when it is only down, and never on `ds unexpose`), the loop runs the command
once, in the owner's worktree (or the project's state folder when that is gone), for at most
`expose_stop_s` seconds (default 90, 10-100), before the worktree is removed or the squad archives;
two entries with the same owner and command stop once. A failed, timed-out or lost stop raises one
Needs-you card, except when there was nothing to stop: the stop said only "No such process" or the
stack was already down, and none of its ports listens in the owner's own worktree. `--self` marks a tool only the member uses (not listed for you); `--ports` names
extra ports the entry covers (up to 16). A squad's `add-cleanup` command still runs at close for
things nobody exposed; one that already ran as a stop command is skipped.

The loop also watches which TCP ports each member's worktree listens on (its own processes, never the
agent CLI itself, and the host ports its containers publish). A port no open entry of the project covers
(by its URL's port or `--ports`; the `--ports` of an entry of the squad
that ended as down still count), and that is not
the host's own Lavish server or board, for `expose_warn_min` minutes (default 5, `0` turns it off) gets one
message to that member with the `ds expose … --stop "…"` command to run (`--squad` for a Tester).
Each port is named once per member. A container on the host network publishes no ports, so the loop
cannot see it: expose it by hand.

## Read the board

With nothing waiting for you and nothing wrong, a small sky says so where Needs you would be; while the board is open, a
merged PR shimmers through its squad's progress bar and a finished squad gets a short burst of confetti.

### The tiles

With nothing wrong, each tile at the top shows its normal number without colour: Builders in use, open PRs, free
accounts, the machine's load. When Builders, PRs, Accounts or Machine has a problem, the problem is the tile's big value, in
amber or red and named (`swap 71%`, `1 failing`, `2 stuck`, `1 login ended`), and the normal numbers move below it.

| Tile | Problems it shows |
| --- | --- |
| Builders | the host brake holding units back (red) or on; stuck Builders |
| PRs | failing checks (red); the GitHub API budget low, or used up (red); GitHub not logged in (red) |
| Accounts | no account free (red); ended logins, accounts out of credits, at their limit or near it |
| Machine | disk, memory, swap and load over their warn or crit limits |

With two or more problems in one tile the worst is big and the others sit right below it, each in its own colour; equal
ones go in the order of the table (in Machine: disk, memory, swap, load). A machine whose numbers are old or not there
yet says so and shows no problem. Clicking a tile opens its section.

**GitHub is not logged in on this host** means `gh` calls GitHub without a login (GitHub answers such a call with a
limit of 0), so the loop can read and merge no PR. The PRs tile, a Needs-you card and the text board say so. Run
`gh auth login` on the host; on a Mac where the loop cannot read the keychain, `gh auth login --insecure-storage` saves
the token in a file it can read. It clears on the loop's next good read, which can take up to an hour. A budget that is
really used up is shown as that, with its reset time.

### Squad states

One name per state; the pill's hover, the expanded squad and the text board say what it means and what you can do.

| State | Set by | Means | You can |
| --- | --- | --- | --- |
| `planning` `implementing` `testing` `fixing` `retest due` `queued` | dev-studio | work is in flight | nothing, unless a question is in Needs-you |
| `blocked` / `waiting-on-you` | the Lead | a question or blocker needs you | answer it in Needs-you |
| `parked · N held` | dev-studio | no unit is running or ready to start; the only open work is N held units | release them, cancel them, suspend the squad, or leave it parked |
| `at rest` card | dev-studio | open units that none can move while every member idles `rest_min` minutes, and the Lead ignored the poke | open the squad's Lead and give it the next step, or close the squad if it is finished; a "Squad at rest: Lead did not answer" card |
| `wrapping up` | dev-studio | every unit done or cancelled, no open PR, no Tester; the Lead owes the test check and the debrief (not with `debrief off`) | nothing; a "Wrap-up stalled" card comes only if the Lead stops answering |
| `done` | the Lead; the debrief is written at archive | finished; waits only for you | Close squad (the debrief is written then, unless the project has `debrief off`) (a Needs-you row says so) |
| `pausing` `paused` `resuming` | you (Pause) | agents stopped, worktrees kept | Resume |
| `suspended` | you (Suspend) | worktrees removed, branches kept | Restore |
| `archiving` `suspending` | you | dev-studio is closing or suspending it | wait; it reads stuck after 15 min |
| `failed` | the squad's start | the squad never fully started | Close it |

**The Squads table.** Click a row, or Tab to its arrow and press Enter, to open the squad. **Start squad** leads
the section; **Reload all** and **Pause all** (**Resume all** while paused) are in the ⋯ menu beside it, and a paused
project says so next to that menu. The Exposed column shows only when a listed squad has a page. The line under a
squad's name is its open question or its brief, without heading marks or the list of attached files. A squad names its
backend only when that differs from the project's.

The Squads table puts squads that need you first and finished ones low: needs you, starred, running,
wrapping up, parked, paused, suspended (on hold and resuming included), done or failed, and at the very
bottom the `archiving` and `suspending` ones, grouped together even when they have an open question.

Paused, suspended and parked differ: paused — you stopped its agents; suspended — you removed its worktrees; parked — nobody stopped it, it only has held work left. The loop tells a parked squad's Lead once per held set, after every member has been idle for `rest_min` minutes (default 30; 0 = no extra wait) and none is still waiting to start; a stop written in the approved plan is the Thinker's question to you, not the Lead's.

In the Studio:

```sh
bin/board/board.sh name:your-app                   # this project; omit the arg for all projects
bin/board/board.sh name:your-app --watch           # live-refresh in the terminal (default 5s; --watch 10)
bin/board/board.sh name:your-app --serve           # serve a live web page (default port 8787)
```

**The web board (`--serve`).** It serves a live page over HTTP that polls every 5s and
updates in place (expanded rows, scroll and an open plan stay put). It listens on
`127.0.0.1` and the Tailscale IP only (never every interface, so other networks the host is
on can't reach it), so it's reachable **both** from the host's own browser (`http://127.0.0.1:<port>/`
— Orca's in-app browser routes there, so open it **next to the Studio terminal**) and from
your laptop over the **tailnet** (`http://<tailscale-ip>:<port>/`). The loop runs it:
`--serve` only writes the wish (`bin/ds want board --project <label> [--port <n>]`, a
`services` row in `loop.db`, carrying your `DS_BIND` and `DS_BOARD_HOSTS`), waits up to 15 s
(`DS_BOARD_SERVE_WAIT`) for the loop to start it and prints both URLs, or exits 1 with the
reason when it failed; the loop starts `bin/board/board-server.ts` as its
child, pings `/healthz` every tick and restarts it within a tick when it dies or stops
answering. More than three restarts in ten minutes raise one Studio alert and leave the row
`failed` until you ask again (`bin/ds services` shows each row's status, pid and why). When
another process already holds the port (a second project's board, any other tool), the loop
takes the next free one, up to `DS_BOARD_PORT_TRIES` (20) further, skipping ports another
board's row has registered; the port it bound becomes that board's port from then on, so the
address stays the same between runs, and `--serve` prints it with `(8787 was taken)`. Its log is
`state/<label>/board-serve.log`.

**The Machine section.** Four columns: Load (the 1-minute load as a percentage of the cores, so it can pass 100%),
Memory and Swap (in use) and Disk (how full the fullest disk is), each with a bar and a detail line. A number past its
warn line is amber and says `high`, past its crit line red and says `critical`. Below them are the resource utilization
card, a pressure warning when there is one, and what uses the machine. With side hosts there is a button per machine;
the section starts on main, the browser remembers the one you pick, and the Machine tile opens the worst one. With the
section closed, its title line shows the worst host's numbers.

**Tab badge and desktop notifications.** The tab title reads `(<n>) <project> — dev-studio` while `n` blocking items (questions asked as blocking, plan approvals included) sit under Needs you, and the icon carries a red dot; other Needs-you rows leave the tab quiet. On a secure page (`http://127.0.0.1:<port>/`, or HTTPS) a slim bar offers desktop notifications; with the browser's permission and the switch on or Silent (Settings → Notifications, "Desktop notifications"), each Needs-you row that appears while the tab is hidden or unfocused shows one notification, and a click opens that item. Rows already there when the page loads never notify. A hidden tab polls every 30 s so it keeps learning. Over plain HTTP on another address Settings says HTTPS is needed (setting `board_https`).

**HTTPS and notifications.** Browsers only offer notifications on a secure page, so to get them on your laptop turn on
`bin/ds config set <project> limits.conf board_https tailscale` (off by default; any project's `tailscale` turns it on
for every board on the host). The loop then fetches this machine's certificate with `tailscale cert` into
`state/loop/tls/` (the key mode 600), renews it when under 30 days are left, and restarts each board so it serves
`https://<MagicDNS name>:<port>/` on the tailnet; `http://127.0.0.1:<port>/` on the host stays as it is, and the old
`http://<tailscale-ip>:<port>/` address stops answering (`--serve` prints the https one). Two one-time steps in
Tailscale first: turn on **HTTPS Certificates** on the DNS page of the admin console, and run
`sudo tailscale set --operator=$USER` on the host so the loop may fetch the certificate. The certificate puts the
machine's Tailscale name in the public certificate logs (the name only; that can't be undone). HTTPS encrypts the
connection but adds no login: anyone on your tailnet can still open the board (the terminal below has its own, stricter
check). When the certificate can't be fetched,
the boards keep running on plain HTTP and one Studio card names both fixes; it clears once a certificate is fetched or
the setting is `off` again.
**Notifications and sounds.** Three things can make a sound, and each has its own switch. Settings → Notifications
(`#settings/notifications`) holds the first two and points to the third.
- **The board's desktop notifications** show a notification when something new needs you. The switch has three states,
  kept in this browser: **Off**, **Silent** (the notification shows with no sound) and **On** (the operating system
  plays its own sound with it). It is per browser, not per project.
- **herdr** (the herdr backend) plays a sound for agent messages in the client you attach with. `herdr_sound` is a
  per-project setting, `on` by default; `off` makes the attach command that `ds up` and `ds team` print (the local and
  the `--remote` line) start with `HERDR_DISABLE_SOUND=1`, which keeps that client from playing sounds. It applies the next time you attach
  with the command they print; a herdr you start another way reads your own herdr config, where sound is on by default.
- **Orca** (the Orca and orca-lite backends) plays its own sounds. Its switch is in Orca → Settings → Notifications and
  covers every project; dev-studio cannot change it, and the Notifications page only says where it is.

**Terminal.** A login shell on the board's machine, in a browser window on your laptop. It is off by default and only
a shell on that machine turns it on: `bin/ds host set local web_terminal tailscale` (Settings → Board & machine, Host tab,
can turn it off, never on). The board's header then shows **Terminal** (a terminal icon). Only your own devices get in: on every connect the board
asks Tailscale which device is calling and refuses a tagged device, a device shared in from another account, another
user's device, and the machine itself (127.0.0.1 or its own tailnet address, so a board opened there shows no
Terminal). The page says why it refused. One session runs per machine. It survives a reload, a dropped connection and
a board restart, and opening it on a second device moves it there: the first one says **Opened elsewhere** and offers
**Use here**. While it reconnects, a strip says so, the screen is greyed and typing waits. **End** (or `exit`) stops
the shell and what runs in its foreground; a job started with `nohup` or `setsid` keeps running. The session also ends
after 12 hours without input (`DS_TERM_IDLE_S`). Turning the setting off closes every open terminal and ends the
session within 15 s. To copy, select and press Cmd-C or Ctrl-Shift-C, or use **Copy**. The event log (Loop & host)
shows each start, open, close, end and refusal; what you type and what the shell prints is in no log.
The page's header looks like the chat's: **Terminal · <host>** (the name you opened the board by), small **Copy** and **End**
buttons and a **×** at the top right (44 px on a touch screen). **×** goes back to the board; when you opened the terminal
from a chat's code block, the board opens that chat again, once.

*On a phone* (any touch screen, in either orientation) the page has a text box at the bottom with **Send** and **Type**,
and above it a row of **Esc**, **Tab**, **Ctrl** and the four arrow keys. Write in the box, where autocorrect and
dictation work: **Send** types the text and presses Enter, **Type** types it without Enter (for a prompt that wants one
letter), and **Send** with an empty box is Enter alone. **Ctrl** is a latch: tap it, then type one letter in the box
(`c` for Ctrl-C, `d` for Ctrl-D); it lets go after that one key. The arrows suit what is running (a full-screen program
or the shell). The box and the keys stay above the keyboard, and the terminal shrinks to fit. While the page shows
**Reconnecting…**, Send does nothing and your text stays in the box. To copy, tap **Copy** with nothing selected: a sheet
shows the last 500 lines as plain text you can select by long-press, and **Copy all** copies the whole sheet (it works
over plain http too). Locking the phone drops the connection; when you unlock and the page is visible again it
reconnects to the same session by itself, no tap needed. If you opened the terminal elsewhere meanwhile, the page says
**Opened elsewhere** and offers **Use here**.

*From a code block.* While the Terminal shows in the header, every code block in a chat and on a question card has a
**Terminal** button (a prompt sign) beside **Copy**. A tap opens the terminal in the same tab with the block's text
standing at the prompt, **not run**: you check it and press Enter yourself. The text goes from the board to the
terminal only inside that tab (its session storage, read and deleted as the terminal page opens), never over the
network or in an address, so a reload or a link puts nothing in. A box at the top, **From the board**, shows the text
until it is in. When the shell's prompt takes a paste safely (bracketed paste, which bash, zsh and fish turn on), the
whole block goes in as one paste, several lines included, and the box closes. Anywhere else (a program running, a
prompt that does not, or none within 3 s) the box waits with **Insert line 1 of N**: each tap types one line without
Enter (a tab becomes a space), and the next line is offered after you press Enter. **Discard** drops it. Control
characters (Esc, Ctrl-C, Ctrl-D and the like) are removed first and the box says how many; line ends stay. A block
over 8 KB is not handed over: the button says **Too long for Terminal — use Copy**. Opening the terminal this way
takes it over, like **Use here**.

*In the full-screen chat.* On a laptop (a mouse, a window 900 px or wider) with the chat in full screen, the squad
column has a **Terminal** entry right after Studio. It shows the same terminal in the chat's middle, in place of the
tabs, the log and the composer, with **Terminal · <host>**, **Copy** and a status line in the chat's header and a panel
on the right that names the device, says whether the session runs here or on another device, and says when it stops
(after 12 hours with nobody attached; `nohup` jobs keep running), with **End session** and **Open as page ↗**. The
panel button folds that panel, apart from the squad panel's fold. Picking a squad, leaving full screen, a window
under 900 px or a touch screen puts the squad back; the next pick starts a fresh frame on the same session. A code
block's **Terminal** button in the full-screen chat opens it there instead of the own page. On a phone, a narrow
window or a chat that is not full screen, the chat's squad menu has **Terminal** after Studio and it opens the own
page, whose **×** brings you back to that chat. Only the board's own address may frame the terminal page, so a review
page cannot.

The header title reads `dev-studio / <name> ▾` and the project name in it is a menu: it lists every project on this host, each a link to that project's own board on the host name you used; a project whose board is not running is greyed and names the `bin/board/board.sh <project> --serve` that starts it. Only the GitHub logo after the title opens GitHub. On a phone (600 px wide or less) the header is two rows: the project name, the GitHub logo and icon-only Feedback (✎) and Settings (a gear) buttons, then one small line that starts with `dev-studio ·`; the Feedback button is not shown there while feedback is off.

```sh
bin/board/board.sh name:your-app --serve           # the wish; prints the 127.0.0.1 and tailnet URLs
bin/board/board.sh name:your-app --stop            # the loop stops it on its next tick
```

Pass a port as `--serve 9000` (`--serve-fg [port]`, the server in the foreground by hand, also
moves on to the next free port). Without Tailscale it serves on `127.0.0.1` only (there is
no file-based page, browsers won't load the board data from `file://`). `DS_BIND` overrides
the addresses, space-separated (`DS_BIND=127.0.0.1` for host-only, `0.0.0.0` to open it up on
purpose). It serves the page and `/board.json`, plus same-origin JSON APIs —
and nothing else (no state files). The server only talks to `loop.db`: most buttons write
one request row (the reply is `202` with its id) and the loop does it on its next tick; the
page hears how it went over `GET /api/stream` (server-sent events) and shows a toast — done,
failed with the reason, a member started, a unit done, a usage limit, a Studio alert.
Answering a question (`POST /api/answer`) marks it answered at once and the loop types your
answer into the asking agent's terminal (a mirrored terminal picker gets it as keystrokes:
the option's digit, or "Type something." + your text); if that never lands, the question
opens again. The action buttons (`POST /api/request`) do not go through the Studio; only the Studio's own
commands do. close, restart, suspend, resume and reload write the loop's wishes themselves
(`by: board`; the answer is `{ok, action, wishes}`, no request id), and update and start file the
loop's own requests, so they work with the Studio
stopped, and the Studio's own reload is queued until it is idle. A second press while the first is
pending gets a 409. The Studio's `/ds-close-squad`, `/ds-restart`, `/ds-suspend`, `/ds-resume` and `/ds-reload`
still work from its chat or a terminal. Settings
(`/api/limits`, `/api/roles`) go through `limits.sh` / `roles.sh` on the loop's side, and a
crew row's **pin** / **auto** (`POST /api/override`) sets a member's model or account until its
work is done, or clears it. Each squad lists its **past answers**
(`GET /api/questions?squad=<slug>&status=answered`); a click, tap or Enter on a row opens the question in full (options, the answer, the PR and the plan it asked about), read-only, and the event log shows each answered
question as title, answer and where it was answered. If a render fails,
the page shows **stale since …** with the error instead of freezing silently. Stop it with
`--stop`. `board.sh --json` prints the same data the page renders.

The Squads section's ⋯ menu holds **Pause all** beside **Reload all**, changing to **Resume all** while paused.
Each crew row puts **Restart** and **Pause role** beside **pin**, including Leads, Thinkers
and suffixed Builders, Testers, Reviewers and Researchers; a pausing or paused role shows **Resume role** and hides
Restart, Reload and Move to main (while it starts again they are disabled).
**Reload** sits after Restart: the member re-reads its instructions at its next idle moment, without a restart
(`POST /api/member-reload` with `{project, topic, wt}`). It asks to confirm, and stays disabled while a reload is
pending, while the role is starting again, or while the role or squad is parked.
Pause and Resume are also available at squad scope. Project checkpoint details appear
while pausing, paused or resuming. These controls use `POST /api/pause` and `/api/resume` with
`{scope, project, topic?, wt?}`; member scope uses the exact registered worktree, or `role` + `suffix` for an unplaced role. They
return `200` with the shared lifecycle projection, without a Studio request or immediate
backend call. Resume works with the loop stopped: it restores eligibility, and the loop
picks eligible roles when it returns. Repeated clicks keep the same pending generation.

**Pausing** means the role is finishing its current step, writing its journal checkpoint,
or waiting for verified terminal closure. **Paused** keeps unfinished files and worktrees; a role
with no agent and no worktree goes straight to Paused and says so, with nothing to checkpoint.
**Resuming** waits for fresh placement; the crew row shows account/slot waits, missing
checkpoint notices and closure failures. Resume squad clears every individual role pause;
Resume project clears its paused squads and roles while leaving suspended and archived
work alone. A role cannot resume on its own through a parent pause: its button reads **Resume squad** or
**Resume project** instead, and the confirm says it clears all role pauses in that squad or project. The role's
details lead with its state and cause; the reason and checkpoint path are under **Details**.
Poke and Restart controls respect pause. These sit in the ⋯ menu at the end of each squad row (Pause squad, Events, Focus squad, Restart Lead, Restart squad, Suspend squad, then Archive squad in red). **Suspend squad** removes worktrees,
**Resume squad** (on a suspended squad) recreates them, and **Archive squad** remains permanent.

A crew row's **Wait for dependencies** selects tracked unit or PR prerequisites and uses
the same pause operation as `ds pause member … --prerequisites '<json>'`. Pause details
link prerequisites and list unresolved references, unit holds and blocking rulings.
Automatic resume requires every prerequisite and hold to clear; explicit Resume clears
the wait without changing prerequisite facts or releasing a human hold. Remote CI and
PR updates remain visible while roles are paused.


The server is a **singleton per scope**: one `services` row per scope, so re-running
`--serve` is always safe (the same port is a no-op, another port moves it). It renders
`board.sh --json` **per request**, so a `git pull` applies on the next poll (a page change
on the next browser reload) — no restart needed. `--topic <slug>` scopes the board to one
squad (its own server); `/ds-board` inside a squad uses this to show just that squad.

Shows, per squad: `topic (type/autonomy) [status] task= lfg-assumptions= gates=`,
plus the **Needs you** queue (every squad question the Lead pinged you about,
each tagged with the Lead to answer at, blocked first). It recomputes each time —
never a stale snapshot. By default it prints once; `--watch` re-renders until Ctrl-C.

**Cards with a squad's Lead.** A card the squad's Lead can handle (a red or old PR, a merge that waits on the Lead, unread
Run mail, a failed rebind, …) is not yet yours. The web board puts its count on the squad's row; click the number, or
open the squad, to read the cards under **With its Lead**: title, age, text, PR link, its button, **Dismiss**, and when
it moves to **Needs you**. It moves after `lead_card_needs_h` hours (12; `0` = at once) from the first time it was
raised, and then says how long its Lead has had it. A refusal of the squad's request or a stopped review waits
`refusal_needs_min` (4 hours) instead. While the squad is suspended or on hold the card stays on the row. A card whose
squad has no row on the board is under **Needs you** at once. On the row a card does not end by age; once under
**Needs you** it ends a day after it moved if nothing raised it again (cards that last until fixed, such as a
stopped board or a settings file problem, stay).

**Cards for work that stands still.** These block nothing and go by themselves once the trouble is over; until then they
stay, however old:

| Card | When | Goes when |
|---|---|---|
| **Start failed**, or an agent that keeps crashing | the loop gave up starting a member, or its agent crashed again | the agent runs (when the loop could not stop or switch an agent: a newer one runs), the member is closed, or it gets a newer start |
| **Pause not finished** | a pause is still open after 30 minutes; the card gives the reason | the role is paused, or the pause is lifted |
| **Waiting for an account** | a new agent has waited two hours for an account | it gets one, starts, or is closed |
| **Loop step keeps failing** | one step of the loop has failed for 10 minutes; the card names the step and the error | the step works again |

**WORK ITEMS (the plan on the board).** Under each squad the board lists the plan's
units from the squad state's `units[]`, each with a live status: `✓ done`,
`⟳ dispatched` (with the Builder's live state), `⚠ dispatched — builder GONE`
(the worker vanished — re-dispatch it), and `○ planned` (handed off but no Builder
yet). The two warning states are the dropped-handoff failures made impossible to
miss. The web board flags Lead trouble under the squad's Phase pill and the text board marks it, only when
the loop's own liveness check says it is stuck, never for being idle: `⚠LEAD-NOT-RESPONDING(Nm)` (idle with Run mail unread for `DS_SWEEP_SILENT_MIN`, 10 minutes; the loop pokes it
twice and then asks for a restart), `⚠LEAD-HUNG(Nm)` (working with no output for `DS_SWEEP_HUNG_MIN`, 30 minutes, counted from the latest of its last output, when it last turned working, or from the newest message typed into it, no long
step open, and its last turn neither ended nor stopped with Esc) and `⚠LEAD-UNREACHABLE` (Run mail the loop cannot deliver to it). The web board shows the
same words in a red flag (`Lead hung 34m`); it also flags a Lead that is gone (red) or paused while its squad
is not (amber). A Lead that is idle with nothing waiting shows nothing however long it has been idle.

**Flow columns.** A stage with nothing in it is a narrow strip with its name and 0 (on a phone, one short line). Click the strip to
open the column and its name to fold it again; your browser remembers the ones you opened. A stage that gets a card opens by itself
and folds back when it empties, unless you had opened it. The squad filter and the Merged window count too: a stage they empty is a
strip. While the host brake is hit, Queued stays open so its banner shows. The free slots (`normal 3/4`) stand once under the Queued
heading, not on each card, and a unit's name takes up to two lines.

**Units that wait on other work.** A unit can wait for another unit, another squad's unit, a GitHub PR or a Linear ticket
(`ext-deps: acme/app#12` or `ext-deps: ABC-12` in the plan, or the PR's or ticket's URL; ask the squad's Lead to add or drop one
later). It starts by itself on the tick after the loop sees the PR merged or the ticket completed; a ticket is read every 10 minutes,
whatever `tracker` and `ticket_watch` say, and needs the Linear key on the host ([`settings.md`](settings.md), `tracker`). Until then
its card sits in **Queued**, under **not ready** → **on other work**, and says `waits on acme/app#12` or `waits on linear:ABC-12`.
Click it: **Needs** links the PR or ticket with its state, and shows ✓ once it is done. A PR that was closed without merging, a ticket
that was cancelled, or one of either that is not found, gives one card under **Needs you** with the unit, the ref and the reason; so
does a ticket the host has no key for, or one the loop failed to read three times in a row. The card stays, however old, and goes away
when the PR or ticket is reopened or done, when it can be read again, or when the wait is dropped.

**Flow cards.** The web board's Flow draws one card per open unit. A red card counts in the header's **stuck** number and means
nobody is moving the unit; an amber one counts as **slow**. A card well past the typical time for its stage is stuck when its
Builder has shown no sign of work for `flow_quiet_min` (20 minutes), else slow; a ready PR still waiting for `finish-unit.sh`, or on the Lead to merge it (`auto_merge` off), past
`flow_stuck_floor_min` is stuck. A ready PR that GitHub holds for approving reviews is neither, however long it waits
("Approvals hold the merge"). A PR that is blocked (red checks, review threads, conflicts, behind, draft) is judged by its
Builder instead, and the card says which it is: `fixing · <reasons> · output 3m ago` while the Builder works (a normal card);
`slow fix · red 20h · output 1m ago` (amber) once it has been red longer than the larger of twice the typical time and
`flow_stuck_floor_min`, the Builder still working; `stuck · Builder idle 45m · red 4h` (red) once the Builder is quiet past
`flow_quiet_min`. A unit whose Builder is gone reads `stuck · no Builder`. A card whose red-since time is unknown measures from
when the PR opened and leaves `red <age>` out. The unit rows and the text board call a blocked PR `red PR`. This changes only what
the board shows and counts, not the loop's pokes (`pr_stale_min`).

**A red PR that stays red.** The loop pokes a blocked unit PR's Builder twice, then tells its Lead (`stale_lead_min`, 30
minutes later), then puts a **Red PR still blocked** card (`stale_alert_min`, 60 minutes after that), on the squad's row under **With its Lead** and, after `lead_card_needs_h`
(12 hours), under **Needs you** ([Read the board](#read-the-board)). That
ladder runs once per red stretch, from the read that blocks the PR until it is ready, merged or closed. When the PR then shows a
kind of blocker it has not had for `stale_rearm_h` hours (6; review threads, a conflict, a failing check or changes requested),
the ladder runs once more, a new round: the Builder's first poke says what is new, and the Lead's request and the card say
`round 2 of this stretch`. The earlier round's card goes when the new round starts. A kind that keeps coming and going within
those hours starts nothing; `stale_rearm_h 0` keeps one ladder per stretch.

On the web board each squad has two dropdowns: **work units** (the list above, with
each unit's live status and PR chip); with the light lane on (`max_light_builders` > 0) a light unit also carries a `light` chip next to its Tier (`light→normal` once its CPU passed `light_lane_cpu_h`; the tooltip names the rule and CPU-hours), and the Builders tile reads `normal x/max_builders · light y/max_light_builders` and **pipeline graph** (the unit dependency graph, with a node of its own, and its state, for each
PR or other squad's unit a unit waits on; drawn with Mermaid — an add-on that needs internet to render; offline it degrades to the
graph's text, the work-units list is unaffected). Archived squads are in the **Archived**
section at the bottom of the board, under the Event log, closed until you open it, so a
finished squad's units/PRs/plan stay viewable without cluttering the live board. The browser
remembers whether you left **Archived** and the **Event log** open.
A closed squad's documents, a **Debrief** card's **Open** and the list behind **Wait for dependencies** are read when you
open them: you see **Loading…** first, and **Retry** when the read fails.

A unit with links (`links` on the unit doc, from its plan) shows the first one as a chip beside its name in the **work units**
list, with `+N` when there are more (the badge's tooltip names them). The chip opens that page in a new tab; a click anywhere
else on the row opens the unit's details window, whose **More info** row lists every link. A link's label is its Linear or Jira
ticket id, `owner/repo#n` for a GitHub issue or pull request, else the host name. Only `http://` and `https://` links are shown.

A unit that changes a screen can carry pictures of it: its Builder attaches up to six (png, jpg or webp, 2 MB each) and
the details window shows them in a **Pictures** row; a click opens one full size. A new set replaces the old one. A unit
without pictures has no such row, and nothing waits for them before a merge. They stay on this host
(`state/<project>/pages/<topic>/pictures/`), never go to GitHub, and a Builder on a side host cannot attach any.

### Why a squad stands still

A running squad with open units, no agent of a unit working (or waiting for its own job or its PR's
checks) and nothing under **Needs you** shows one
line on its row, its page and in the text board: what it waits for, since when (when that is known), and
whether it goes on by itself or who has to act. For example:

- `Waits for a Builder seat since Sun 02:49, 2nd in line. Goes on by itself.`
- `On hold by the Lead: main is broken. Goes on when the Lead lifts it.`
- `Waits on PR #12 (failed checks) since Sun 02:49. Its Builder is idle: the Lead has to act.`

It can wait for a Builder seat, an account, the host brake, another unit, a PR, a hold or pause, or a
plan you have not approved. With several, it names the one that frees the most units and ends with
`+N more`. A spend pause has its own line. In the text board, a ready unit that waits shows its queue
and place instead of `planned — no builder yet`.

### Try it page and the Documents box

A squad's detail has a **Documents** box, and so does the right panel of the full-screen chat. It groups
the squad's **Debrief**, its **Try it** page, its **Plans** and its **Review pages**. A click opens one.
Long groups show ten, then **show all**.

The **Try it** page holds the steps to check a squad's work yourself: where to go, what to do and what you
should see. The Thinker keeps it current in `state/<project>/squads/<topic>-try-it.md`, newest update first.
When there is nothing to try by hand, it says so and why. A feature squad cannot be marked done without a
current page. The page stays with the archived squad.

### Ticket links

A unit can link to your tracker in two ways:

- **`ticket_url`**: set the tracker's address once, with `{id}` where the ticket goes. A unit whose title
  starts with `[ID]`, or ends with a single `[ID]`, then gets a link chip.

  ```sh
  bin/ds config set your-app limits.conf ticket_url 'https://tracker.example/issue/{id}'
  ```

- **Ticket ids in text**: with no new setting, the board also links a project's own ticket ids in chat replies,
  plans and docs, and in unit-title chips, by the tracker the project already names. A project on Linear (`tracker`
  `linear`, or `ticket_watch` naming `linear:PRD`) links `PRD-12` for its own team keys; the address is `ticket_url`,
  else the workspace of a ticket the watch has seen. A `ticket_url` of `https://github.com/<owner>/<repo>/issues/{id}`
  links `#12` and `owner/repo#12`. Any other `ticket_url` links the keys of the `[ID]` tags on the project's units.
  Only those ids link, never a bare `ABC-123`, and never inside code, a link or a URL.
- **PR numbers in text**: a `#12` of two or more digits in chat replies, Studio answers and the plan or doc view
  links to that pull request in the project's own GitHub repo, the same rule question cards use. A project with no
  GitHub repo gets no link. A `#12` that names an issue rather than a PR still links to `/pull/12`, which GitHub
  redirects to the issue.

- **`Link:`**: a line under a unit in the plan, with up to five `http://` or `https://` addresses
  (`conventions/plan-shape.md`). Only these lines reach the Builder.

A leading `[ID]` also stays in the unit's slug (`[ABC-12] Fix the toast` becomes `u3-abc-12-fix-the-toast`), so the
Builder's branch carries it and a tracker that reads branch names links the two.

To require a ticket on every unit, set `ticket_required`:

```sh
bin/ds config set your-app limits.conf ticket_required on
```

A plan with a unit that has neither a leading `[ID]` nor a `Link:` line is then refused before approval, and so is
an `add-unit` with neither.

A Builder never changes the ticket itself. The loop leaves it alone too, unless you turn on a tracker (next section).
Settings: [`settings.md`](settings.md#limits-thresholds-the-board-and-loop-use).

### Tickets in Linear

With `tracker linear`, the loop moves each unit's Linear ticket for you:

- **Before a unit's Builder starts**, it assigns the ticket and moves it to the team's first started state
  (In Progress). A ticket already assigned and started is left as it is.
- **When the Builder stops** (paused, the unit cancelled, or a failed finish), it posts one comment: why it
  stopped, what is left (the pause's checkpoint and the plan's Done), and the branch and PR. Each stop gets one
  comment, however many ticks see it.

The ticket is the unit's leading or trailing `[ID]` (`[PRD-12] Fix the toast`), else a `Link:` whose address
names `/issue/<ID>`. A unit with no ticket, or `tracker none` (the default), makes no Linear call. When a call
fails, the Builder starts anyway and the board shows one **Tracker update failed** card; the next successful
start clears it.

Set it up once per host and project:

1. Make a personal API key in Linear (Settings, Security & access) and put it in a file only you can read:

   ```sh
   mkdir -p ~/.config/dev-studio
   printf '%s\n' 'lin_api_…' > ~/.config/dev-studio/linear-key
   chmod 600 ~/.config/dev-studio/linear-key
   ```

   `DS_LINEAR_KEY_FILE` points elsewhere. The key stays in that file: it is not in the repo, `loop.db` or a log,
   and a file others can read is refused.
2. Turn the tracker on, and say who the tickets go to (a Linear email or display name; unset, they go to the
   key's own user):

   ```sh
   bin/ds config set your-app limits.conf tracker linear
   bin/ds config set your-app limits.conf tracker_assignee dev@example.com
   ```

A Builder checks at start that its ticket is assigned and In Progress, and tells its Lead when it is not.

#### Tickets assigned to you

The loop can also watch the Linear tickets other people assign to you, and propose a squad for each one. Say
which Linear teams to watch in `ticket_watch`, as `linear:` and the team keys (it needs the same API key as step 1;
`tracker` can stay `none`):

```sh
bin/ds config set your-app limits.conf ticket_watch linear:PRD,OPS
```

`ticket_watch_events` says what the watch hands on; its default, `assigned`, is the proposals below.

Every 10 minutes the loop reads your open tickets in those teams. A ticket that someone else assigned you, no
more than 14 days before the loop first saw it, becomes a proposed squad on the project's board, by `Linear`.
Its text is the ticket's title, link, who assigned it and when, state, priority and description. Tickets you
assigned yourself are left out, and so is a ticket that is already covered: a unit carries it, a squad's name is
its id or its framing names it, or a proposal names it. **Discuss** has the Studio read the ticket's text, explain it
and recommend what to do with it. **Start…** starts it like any proposal. **Dismiss**
means that board never proposes it again. When the ticket is reassigned, closed or picked up by a squad, the proposal
leaves the board by itself, and comes back if the ticket is assigned to you again. A project has at most 10 open
proposals from Linear; the rest wait for room.

If the read fails three times in a row (a missing key file, Linear down), each watching project gets a **Ticket watch
failed** card that says why; tickets keep what the last good read saw, and the card clears on the next good read.

When two or more projects watch the same team, each of them gets the proposal. **Dismiss** is per board: the other
boards keep theirs. **Start…** on one board takes the proposal off the others at their next check (within 10
minutes), because a squad now carries the ticket. A ticket dismissed on every board that watches it does not come
back.

#### Comments and mentions

The watch can also hand your squads what other people write on their Linear tickets. Turn it on per project:

```sh
bin/ds config set your-app limits.conf ticket_watch linear:PRD,OPS
bin/ds config set your-app limits.conf ticket_watch_events assigned,comments,mentions
```

`comments` is a comment on a ticket one of your squads works on; `mentions` is a mention of you. Leave out what
you do not want (`assigned` is the proposals above); on the board, Settings → Board & machine shows
`ticket_watch_events` as one chip per value, at least one of them pressed. Each arrives as a `ticket` message with the author, the
ticket and comment links, and the title and text quoted as data:

- **A squad covers the ticket** (a unit carries it, the squad's name is its id, or its framing names it): that
  squad's Thinker gets it, or its Lead when the squad has no Thinker. A suspended Thinker reads it after it
  resumes. Every covering squad gets its own copy, if its project takes that kind of event.
- **A mention in a comment** also counts as a comment, so a squad that takes only `comments` gets it.
- **A mention no squad takes** (no squad covers the ticket, or no covering squad's project takes it: one
  in the description needs `mentions`): the Studio of each project with `mentions` that watches the ticket's team. The
  line is typed in once the Studio sits idle.
- **Skipped**: your own comments, bots, external users, comments on a ticket no squad covers, and mentions in a
  team no project watches.

A squad acts on added information by itself and asks you before a comment changes its scope or plan, also under
`lfg`. Nothing is written back to Linear: replies are yours.

### Board settings tabs

**Settings** (the gear icon) in the board's header opens the Settings page (`#settings/<tab>` links to one section). It fills the
window and opens on General, also when Doctor has a warning (its dot is then on the **Doctor** menu entry). The menu on
the left is one flat list, each entry with an icon, under these headings:

- **Settings**: General, then one page per category: Context & compaction, Accounts & model picking, Agents & nudges,
  PRs & merging, Review, Board & machine, Morning brief, Host tidy, Notifications, Feedback, Self-review (and Other,
  when it has settings), at `#settings/context`, `models`, `agents`, `prs`, `review`, `board`, `brief`, `tidy`,
  `notifications`, `feedback`, `self-review` and `other`
- **Squads**: Roles, Skills, Pins
- **System**: Accounts, Hosts, Doctor, MCP
- at the bottom: **Export**, **Import** (`#settings/import`) and **Danger zone**

Every page sits in one column of the same width, and its header names its scope: **This project: <name>** for what
applies to this project only, **This host: every project** for what applies to every project on a host (Accounts,
Hosts, Doctor, MCP and each Host tab).

**Project and Host tabs.** A category that has both project settings and host settings (Accounts & model picking,
Agents & nudges, Board & machine, Host tidy) has two tabs, each with its count: **Project** (`#settings/agents`) and
**Host** (`#settings/host-agents`; `host-models`, `host-board`, `host-tidy`). No page shows both kinds at once, and
the arrow keys switch the tabs. A Host tab opens with the line "A change here applies to every project on <host>";
with side hosts, <host> is a picker (main first), and the host you pick stays picked on the next Host tab. A Host
tab saves each key on its own, as `ds host set <host> <key> <value>` would. A host setting with no category is under
**Other**. Unsaved project edits put a dot on the Project tab while you look at the Host tab.

The **✕** at the right end of the page's header (on every width, as in the chat), Esc and the browser's back button all
return to the board, from any section. Esc closes an open dialog first, then the menu drawer,
then clears the search. On a window narrower than 900px the menu is a drawer: **☰** opens it, and picking a section or
tapping beside it closes it; the search box then sits on its own full-width line under the header.
The drawer's top row has its own **✕**, which leaves Settings in one tap.

**Saving.** Once you change a value, a bar at the bottom shows how many changes are unsaved, with **Discard** and
**Save**; one Save writes the edits of every page. Edits stay while you look at another section, and a dot marks the
menu entries that have them (red for a refused value, which also keeps its message and is linked from the bar).
Leaving Settings with unsaved edits asks first, and so does reloading or closing the tab. **Roles** and **Skills** each have their
own Save, in a bar of the same kind that shows only once you change something; their unsaved edits also ask before you switch
to another section. **General** lists every category with how many settings it has and how many are overridden or unsaved,
and says **error** when a value was refused.
A value put back to what is saved no longer counts as an edit.

**Rows.** Every setting is one row: its name, its key under it and what it does on the left, and on the right the
field, then one status line when the value is not the default: **override** (set from the board or `ds limits`) or
**env** with the variable that sets it, who changed it and when, **Undo** (put back the value before that change)
and **Reset** (back to the default). A setting with a large control, such as working hours or the self-review
switch, takes the row's whole width. A value the page cannot edit shows as text, with the command that sets it on the
line under it. On a phone the field goes under the text.

**Search.** The box in the menu (in the page header on a window narrower than 900px; `/` focuses it) finds General
settings from every group by title (`max_builders` is "Max builders"), key, meaning, group, value or env var name, and
sections by name. Results keep the sub-headings that split the long categories (Context & compaction, Accounts & model
picking, Agents & nudges, Board & machine) on their own pages. You can edit and save this project's rows there. Host
settings come last, under "Host (every project)", read-only with a link to the Host tab that edits them. Esc or ✕
clears it.

| Tab | What you do there |
|---|---|
| General | The backend, and every category with how many of this project's settings it has and how many are overridden |
| A category | That category's settings as rows; with host settings too, its Project and Host tabs |
| Notifications | The board's desktop notifications switch (Off / Silent / On, kept in this browser), the project's `herdr_sound`, and on an Orca project where Orca's own sound switch is |
| Roles | Each role's agent, model, effort and fallbacks ([Configure roles and models](#configure-roles-and-models)) |
| Skills | The skills and MCP servers each role loads; a change applies at that role's next start |
| Pins | The role and project pins in force, each with **Clear** |
| Accounts | Add, switch off or move a login ([Accounts](#accounts)) |
| Hosts | Main and each side host with its state, **Drain**, **Remove**, and **Settings**, which opens its keys in the Host tabs ([Join a side host](#join-a-side-host)) |
| Doctor | A card per host with the last stored result of its checks, and a **Show screen figures** link at the bottom |
| MCP | The MCP clients allowed in, what each may do, how long ago it was used, and **Remove**. The add command has a copy button; run it in a terminal ([Connect an MCP client](#connect-an-mcp-client)) |
| Danger zone | Remove the project ([Remove a project](#remove-a-project)) |

**Export** and **Import** in the menu copy settings between projects. Every setting is described in
[`settings.md`](settings.md): [skills](settings.md#skills-and-mcp-servers-what-each-roles-session-loads),
[pins](settings.md#pins-an-override-for-a-member-a-squad-a-role-or-the-project) and
[import](settings.md#copy-settings-with-the-boards-import-and-export).

## Squad priority: focus and lanes

**Focus** puts one squad first. While every Builder seat is taken, the focus squad's queued units get the
next free seat, after urgent units and units that block started work. It never gets all the seats: the last
one still goes to the oldest unit. A project has one focus squad at most, and it must be a live feature
squad. Its row on the board has a ★ and a faint, moving rainbow, which stands still while the squad is paused or suspended and when your device asks for reduced motion. Set it from the squad's ⋯ menu, or:

```sh
bin/ds focus your-app add-login     # --clear removes it; with no squad it prints the focus
```

**Lanes** let small units run beside the big ones. With `max_light_builders` above 0, units marked
`Lane: light` on their plan line get that many extra Builder seats on top of `max_builders`. A light unit
that uses more than `light_lane_cpu_h` CPU-hours counts as a normal one from then on. The Thinker marks
the lane from the project's shared rules (`bin/role/lane-rules.sh <project> print`), and
`bin/ds lanes your-app` shows how units under each rule turned out.
Focus and lanes act only when `max_builders` is set; its default is no limit.

Settings (`focus_squad`, `max_builders`, `max_light_builders`, `light_lane_cpu_h`):
[`settings.md`](settings.md#limits-thresholds-the-board-and-loop-use).

## Restart a project or a squad

```sh
bin/ds restart your-app                    # every agent of the project, and its Studio
bin/ds restart your-app --topic login      # one squad, without the Studio
bin/ds restart your-app --role builder     # one role in every squad, without the Studio
bin/ds restart your-app --role studio      # only the Studio
```

The loop stops and starts them; each starts fresh from its journal. A suspended squad is skipped and named. The
Studio restarts at once, also mid-turn, as with **Restart now** in [the Studio menu](#bring-it-up-per-project): run from the
Studio, the command ends that session. A Studio that is not running is skipped and said. One that is starting or
moving, or that the loop cannot tell apart from other terminals, is not restarted and the command exits non-zero.

## Recover a wedged or dead role

A worker can get stuck (looping, parked on a prompt) and still read `working`, or the
Lead can go silent. Recycle one worker **in place** without losing its branch:

```sh
bin/commands/restart-role.sh name:your-app <topic> <role> [suffix]   # e.g. … login builder checkout
```

It stops that worker and starts a fresh one in the **same** worktree; the new agent
re-reads its role and resumes from the squad state + its inbox. Use it for the Lead
(`role=lead`) too, and to apply a dev-studio update to an agent that isn't watching.

From the board, open the member's chat: when its agent stopped unexpectedly, or its Lead is hung,
the line under the newest message has a **Restart** button (the same one as the crew row's). On a
member whose last start failed, or that kept stopping right after it started, Restart also asks
the loop to try starting it again.

**Member wishes (`bin/ds want member …`).** A member's row also holds what you want of
it: a standing state (`running`, `stopped`, `archived`) and one-time wishes, each stamped
with when and who (`--by`, `--why`). Repeating a one-time wish collapses into one.

```sh
bin/ds want member <project>/<topic>/<role>[/<suffix>] stopped     # or running, archived
bin/ds want member <member> --restart [now|idle]   # once: now (default) or when idle
bin/ds want member <member> --reload --clear       # re-read the instructions; clear the chat
bin/ds want member <member> --model sonnet         # pin (and --account <a>); restarts once idle
bin/ds want member <member> --unpin                # back to the picker's choice
```

`bin/ds members` (and the board's crew row) shows each member's **effective** state —
archived or suspended from its squad, paused from any pause on it or above it, else its
own wish — and every pending one-time wish with its age and author. A squad or project
resume clears manual pauses only; a member waiting on a dependency stays paused until the
prerequisite is met or you resume that member by name. The decider acts on the
one-time wishes (restart, reload, clear): a restart closes and starts the member, a reload
is typed into its inbox for the member to confirm, a clear is typed and confirmed by a
fresh transcript or rollout.

**How standing agents wake (`conventions/wake.md`).** On a loop root the loop's poke wakes
squad members the moment a message lands for them. Only the Studio is armed at spawn with an
**asyncRewake Stop hook**, which wakes it in its own session, with no clock and no new
sessions; a squad the loop does not run arms its members with it too. There is no heartbeat.
To arm an already-running worktree by hand (a squad the loop does not run, or the Studio):
`bin/hooks/arm-rewake.sh <worktree_id> -- <project> <topic>` for a Lead, or
`bin/hooks/arm-rewake.sh <worktree_id> -- --worktree` for a Thinker/Studio.

## Say you are away (AFK)

```bash
bin/ds afk your-app on                      # for afk_hours (12) from now
bin/ds afk your-app on --for 3d --note "ship the release notes without me"
bin/ds afk your-app on --until 08:00        # the next 08:00; or a date, 2026-12-14 (the start of that day)
bin/ds afk your-app on --until 2026-12-14T09:00   # that day at 09:00, the host's time
bin/ds afk your-app on --until tomorrow     # 09:00 tomorrow
bin/ds afk your-app on --until back         # until you switch it off
bin/ds afk your-app                         # is it on, until when, the note, and the merges held on a change of yours
bin/ds afk your-app off
bin/ds afk all on --for 3d --note "on holiday"   # every project: the same end and note
bin/ds afk all                              # one line per project, then the held merges
bin/ds afk all off
bin/ds host set local afk_working_hours mon-fri@09:00-18:00   # AFK by itself outside these hours, every project
bin/ds host rm local afk_working_hours                         # back to off
```

On a project's board it is the **AFK** button in the header (a moon; on a phone the icon alone, first of the buttons beside the project name). Pick 8 hours, until
09:00 tomorrow, a date and time (your device's time, 09:00 filled in; today works too, a moment that has passed is refused) or until you're back, add a note if you want, and press
**Go AFK**. While it is on, the button is highlighted and shows the end time, and a line above the tiles says until
when (or since when) with your note and **I'm back**. Press the button again to move the end or change the note (**Keep the current end** is
picked, so saving a note leaves the end alone). The popup also asks **This project** (the default) or **All projects**;
all projects get the end and note you picked, and keeping the current end is for this project only. When another
project is AFK too, **I'm back** asks the same: this project or all of them.
After a switch the AFK button and **I'm back** read **Saving…** until it is done and the board has read the new state.
The all-projects board has no switch. `afk_hours` is in Settings → Agents & nudges.

**Working hours.** With `afk_working_hours` set (`off` or `<days>@HH:MM-HH:MM`, days as for `briefing_days`, no
spaces), every project goes AFK by itself at the end of working time and comes back at the next start, on main's
clock: with `mon-fri@09:00-18:00`, from Tuesday 18:00 until Wednesday 09:00, and from Friday 18:00 until Monday 09:00.
It is one value for every project. Set it from a shell, or on the board in two places that show the same hours: the **Go AFK outside my working hours** part of the Go AFK popup, and the `afk_working_hours` row in the Host tab of Settings → Agents & nudges (`#settings/host-agents`, with main picked). The form there is a tick box, **From** and **To** times and one chip per weekday (a pressed chip is a working day), with its own **Save hours** button: saving hours never switches AFK, and **Go AFK** never changes the hours; Enter in a time field saves the hours (or does nothing when they are not valid), it never sends Go AFK. Unticking greys the fields out and keeps their values; **Save hours** then sets `off`. No day picked, or a start at or after the end, shows the reason and disables the button; a refusal by the loop shows its reason in the same place. Hours not yet saved stay when the board refreshes and are dropped when the popup closes. In the popup a line above the fields says that a change applies to every project on this host; in Settings the Host tab's own line says it. The part says which hours are in use, that they are for all projects on the host's clock, and when AFK next comes on; with AFK already on it says the spell keeps its end. With the hours set by the `DS_LIMIT_AFK_WORKING_HOURS` env the form is read-only and says so.
`ds afk <project>`, the `AFK:` line of a tick and the board's AFK line say "outside working hours" for such a spell,
and `ds afk <project>` adds the hours and when AFK next comes on. What you switch yourself wins:

- **I'm back** outside working hours holds until the next end of working time (back on Tuesday 20:00: on again
  Wednesday 18:00; back on Saturday: on again Monday 18:00).
- A spell you set runs to its own end; when that is outside working hours a new spell follows until the next start
  (**Go AFK** for 8 hours on Tuesday 15:00: to 23:00, then until Wednesday 09:00). Until you're back is never ended
  by the hours.
- **Go AFK** while the hours' spell is on makes it yours, with your end time and note.
- Hours set or changed outside working hours count from the next end; an open spell keeps its end.

A bad value is refused with the reason. Only you and the Studio can set or remove it: a squad role is refused.

**All projects** is the same switch on each project there is now, in one go: each project gets its own spell (one
already on keeps its spell with the new end), so the `AFK:` line, the merge holds and the away list stay per project.
A refused end time changes no project. A project added later is not covered: switch it on by name. `all` is never
read as a project label.

`/ds-afk` does the same from the Studio. While it is on, every Lead's and Thinker's `watch.sh` tick prints one
`AFK:` line with the end time and your note. Switching it on again moves the end time of the same spell and keeps
the note unless you give a new one (`--note ""` clears it). The loop ends a spell at its time; there is no longest
time. Times are the host's local time. Only you and the Studio can switch it: a squad role is refused.

Questions already open when you switch it on get a second look: their Thinker (a Lead passes its own on) decides the
low and medium ones and leaves the high ones for you. Pickers, permission prompts and PR questions stay as they are.

**What squads do while you are away.** A Thinker rates each question it would ask you (`conventions/afk.md`). A
low or medium one it decides itself: the question is answered at once with its recommendation (via `afk`, in the
board's question history) and the work goes on; nothing lands under **Needs you**. A high one waits on the board as
always, and the work that rests on it waits too; its card (the question window, the chat's question card and `ds board`) shows a **Rated high risk** line with
the reason. Two questions that wait for you when you are here are medium while you are away: a follow-up (the Thinker
decides to fix it, file it or drop it) and a plan change of about one unit that serves the approved plan's goal
(additions in one squad during one AFK spell together stay about one unit). Access, secrets, cost, roles, a
colleague's ticket, a new squad, held work and anything that cannot be undone still wait for you. A Lead only asks
high ones. A squad also does not ask what its approved plan or your earlier answers in it
already settle: it acts and tells you (say "ask me again about X" to be asked again). While AFK is on, a done squad
and the morning brief leave **Needs you** (its count and ping too) and wait under **What happened** in the AFK line;
they are back under Needs you when AFK ends. Questions about a PR, pickers and permission
prompts, and `lfg` squads, are not affected. When you are back, nothing needs a Keep; change what you want different:

```bash
bin/ds afk change your-app my-squad q-port "use the careful way"  # the Thinker gets your text as your message
```

The Thinker reworks a changed one and says so with `ds afk settled your-app my-squad q-port`. A decision never
counts as your own answer: `ds review-input` lists decided, kept and changed per risk level apart from your questions.

**What holds a merge.** Only two things stop work: a high question (the work resting on it) and a decision you changed
that its Thinker has not settled. A medium decision merges after the usual review. A unit PR resting on a changed,
unsettled decision is not merged: the loop neither merges it nor tells the Lead to, with `auto_merge` on or off, and
nobody is poked about it. A held merge is never silent: **Needs you** shows one row, **N merges wait on you**, and the
AFK line links to the same list. On the first tick after the Thinker's settle it merges as usual. The hold stays after
AFK ends. A decision holds the unit it names, every unit of the plan it names, or, naming neither (or a document that is
no unit's plan), every unit of its squad that is not done; a unit that depends on a held one waits for it as always.
`ds afk your-app` lists the held units (`merge held: <squad>/<unit> — waits on <id> …`). `lfg` squads merge as today; a
merge GitHub had already armed before the change is not taken back.

**What happened.** The list is a report, not a to-do list. It shows what waits for you, what was decided (the question,
what was picked, the risk and why; medium before low), what merged and what went wrong. A plan made for something you
asked for while away quotes your request. Each decision has a **Change** button: type what you want instead and its
Thinker reworks it on top. A Change counts only for the decision you saw: a question decided again since is refused
with "decided again, look again". Once AFK is off, a **While you were away** row sits under **Needs you** until you
press **Seen** in the list; it is not counted as waiting. A list that cannot be read shows as a row that says so. A
spell of 24 hours or more is grouped per squad. Something that failed and was done after all shows as *recovered*.
While AFK is on, **What happened** on the AFK line opens the same list. A spell that decided nothing leaves no row.

## Small plans that start by themselves

```bash
bin/ds config set your-app limits.conf plan_self_start on    # off again: off (the default)
```

When you pick a direction on the board and the Thinker's plan does only that, a second question ("approve the plan?")
adds nothing. With `plan_self_start` on, such a plan starts at once and a card tells you. It is off until you switch it
on, per project: here, or in Settings → Agents & nudges (`plan_self_start`). Only you or the Studio can change it: a squad's
own agents are refused.

A plan starts by itself only when all of this holds; the loop's store checks it, not the Thinker's word:

- it has one to three units, none `Tier: hard` and none marked `Merge: person`;
- its "Risky or can't be undone" line begins with "nothing";
- it is the plan's first approval: never approved or asked before, and no `## Revisions` section;
- you answered the direction question of that squad on the board (or through an MCP client), and no earlier plan
  started on that same answer. An answer given in a terminal, or decided while you were away, does not count;
- the squad is not in `lfg` and AFK is off: those have their own rules.

If one of these fails or is unclear, the same call asks you to approve the plan as always and keeps the reason with the question. The card shows it as **Not started by
itself:** <reason>.

**The card.** Under **Needs you**, *Started by itself: <plan>* shows what you get, the steps, the direction you picked
and the Thinker's line on why it is exactly that. Nothing waits for your answer: Builders start and PRs merge by the
project's normal rule. The card stays until you answer it, also after the work merged, and then says so.

- **OK** (or Dismiss) only takes the card away.
- **Stop it** takes the approval back: units that have not started are dropped, running Builders are paused with their work kept, and the
  plan's open PRs are held, with GitHub's auto-merge switched off where it was already on. What merged stays merged; the Thinker gets your stop
  and can plan the change back out.

Only those words count as an answer, on the board and through an MCP client: any other text is refused and the card stays.

**After Stop it** a card *Stopped: <plan>* names the merged PRs, the held PRs, the paused units and the units that had not
started. Each unit of the plan that is not cancelled is in one of these lists only. Only two things release them: you approve the
plan again when the Thinker asks, or its units are cancelled. Switching the squad to `lfg` or `ds afk settled` does not. The card stays while a
PR is held; after that **OK** takes it away.

Taking the approval back on the squad's Plans list instead, or changing the plan file after it started, also means your approval on the board is
needed before it counts as approved again.

A plan that started by itself is never recorded as approved by you: it is not in the *While you were away* list, nor among what you decided in
the morning brief.

## Answer questions

A squad's question is answered **at its Lead**: the Lead pings you (`ask-operator.sh`,
a question under the board's **Needs you**). Open that Lead and answer
in its terminal — your reply is a normal turn, no wake needed — and the Lead relays the
answer down to the asker (`orchestration reply`). Only a genuinely cross-squad question
lands in the Studio's own inbox. See `conventions/escalation.md`.

Squads are told to advise doing the work now. A suggestion to wait, park or file work has to name what stops it, and
its card shows that as **Why not now**.

**An alert's card.** An alert from dev-studio itself (a full disk, say) shows its title, then one line that says
what to do. Its parts are folded under **Details**, one per line, and its window shows the same. The card cuts a
long path in the middle and puts a copy button beside it; the window shows the path whole. When the alert has an
action, that button comes first, before **Show squad** and **Dismiss**.

**A Claude dialog.** The loop types nothing into an agent while Claude shows a dialog. When an idle Lead
with unread mail has sat on one for 10 minutes, a **Claude dialog open** card appears under **Needs you**:
answer the dialog in that Lead's terminal. The card goes once the dialog is closed.

**A unit spending a lot.** When a unit's Builder has spent much more than done units of its tier, the squad's Thinker
rules first: the loop sends it the figures, the PR, the Builder's last journal step and the plan, and it says
**keep**, **pause** or **operator**. While it has the question no card goes up and nothing is paused. A **Unit
spending a lot** card appears under **Needs you** when the spend is at or over `unit_spend_max` (there the Thinker
only advises), when the squad has no live Thinker or `thinker_spend` is off, when the Thinker has not ruled within
`thinker_rule_min` minutes or before the spend reached `unit_spend_stop_x` times the figure it was asked at, and when
it ruled **operator**. The card says which, offers **Keep going** and **Pause it**, and names the spend at which the
loop pauses the Builder if nobody answers. The question comes back each time the spend doubles from the last answer,
yours or the Thinker's; after a Thinker's keep or resume also when it passes `unit_spend_max`. **Keep going** (or Dismiss)
closes the card. **Pause it** pauses that Builder. When the loop paused it because the card was not answered, or the
Thinker ruled pause, a **Builder paused for spend** card offers **Resume** and **Keep paused** (Dismiss is Keep
paused). The Lead and the squad's Thinkers are told of either pause. The squad's Thinker can resume a Builder that the
loop or the Thinker paused for spend (`ds spend resume <unit> "<why>"`): the card goes and the Lead is told why. It
cannot once you pressed **Pause it** or **Keep paused** (or Dismiss, or wrote anything else on that card) for this
pause, at or over `unit_spend_max`, with `thinker_spend` off, or while the squad or project is paused. When an answer
cannot run (the squad is paused, the Builder is gone) the card stays and says why. A Builder that runs again after such a pause, however it was
resumed, gets the next question at twice the spend it had then. Both cards show how far the unit is (its stage, how
long its Builder has run, its spend now and the spend the card was raised at), its PR with the checks' state or "no PR
yet", and the Builder's last journal step with its age; a long step is whole under **Details**. A ruling or advice
from the Thinker is the last line, with its why. The text board and the MCP `questions` tool show the same lines.
While the Builder is paused for spend, its unit reads **paused for spend** and the squad's line names the unit and
says what you can do, unless the squad is itself paused or suspended or has an open question. The settings are in
[`settings.md`](settings.md): `unit_token_x`, `unit_spend_max`, `unit_spend_stop_x`, `thinker_spend` and
`thinker_rule_min`. While fewer than 3 done units of a tier have a figure the limit is `unit_spend_max` itself, so
those units go straight to you.

**Answered review threads.** When a Builder has answered a review bot's thread on a unit PR (fixed, or
disputed) and nothing else on the PR is left for it, the squad's Thinker rules first (`thinker_threads`, on by
default, [`settings.md`](settings.md)). It agrees, and the loop replies on the thread as your `gh` login
(`dev-studio: settled by the squad Thinker — <why>`) and resolves it; it rejects, and the Builder gets the
reason and answers again (a second reject comes to you); or it passes the thread to you. The PR question waits
while threads are with the Thinker or back with the Builder, then lists only yours: under **The Thinker asks
you** the product calls, with its recommendation and why, and the threads that wait on you anyway (a person's
thread, which the loop never rules or resolves, a second reject with both sides, a thread nobody ruled or
answered within `thinker_rule_min`). A PR with nothing left for you raises no thread question.

A review thread one of your own agents opens from your `gh` login goes the same way when its first comment ends in
`<!-- ds:opened finding -->`. One ending in `<!-- ds:opened hold -->` means "do not merge until a review passed": it
blocks the merge without asking you anything, the Thinker releases it once the review passed on the PR's head, and you
are asked about it only when it is still unreleased after 24 hours. On the board,
the unit's window shows **Settled by the Thinker (n)** under the PR line, folded, one line per thread with its
link and why, and **Rejected by the Thinker (n)** for the threads sent back to the Builder.

**Chat with a member from the board.** A squad row's chat button (a speech bubble, next to its ⋯; it opens the squad's Thinker, the Lead when no Thinker runs), the chat button on a crew member's row (left of its ⋯; one click, ready to type) and a question card's
**Chat with <asker>** open a Chat panel: that member's recent turns as the loop last read
them (the newest 20, secrets redacted, tool calls as one muted line; the brief the member started with is one line,
**Started with a brief**, never shown as something you said, and each loop message, reminder or finished background
task is one line with an icon, its name, the start of its text and its time: click it, or press Enter on it, to open
the text below it, which says so when the board kept only its first 4,000 characters. Replies in a row show their time
once, under the last; with a mouse a message's time and Copy show when you point at it or Tab to it, and on a touch
screen Copy stays on every message. A Muse member shows
its screen tail) and your recent chats with where each one is: `queued` (with why, e.g.
`working`), `typing…` (the loop is typing it now; it shows once, with no Cancel), `sent`, `turn started`, `not taken` or `failed`. Type your message (at most 2000
characters; Shift+Enter starts a new line, as Enter does on a touch screen) and Send: the loop types
`dev-studio board, the operator says: <text>`, all its lines whole, into that member's own terminal once it sits idle at an empty prompt, never while
it is paused. While it is pausing or paused, a bar takes the place of the message box and says since when and by
what (`Paused since 14:05 · the whole squad is paused · it reads nothing until you resume`, or what it waits
for), with the same Resume button; text typed before is back in the box after it. While it starts again the box
is back, and a message goes in once the member is up. A queued chat shows **Cancel** (it asks for an OK first; a cancelled chat's **Edit**
puts its text back). While the member you chat with, or the Studio, sits at a usage limit (the Studio's robot and its row in the squad list show it too, instead of `Working…`; the Studio's bar has no Restart button, its ⋯ menu has one), a bar above the box reads `Usage limit · resets 19:20 (in 2 h 37 m) · messages wait until then` with a **Restart** button; Send stays on, and a chat sent then stays queued (`waiting for the usage limit (resets 19:20)`) and is typed once the limit ends. The side panel and `ds board` name the account by its label and the window (5-hour or weekly), with the same reset. Chats waiting for one member are typed together, as one message, once it is free (a blank line
between them, up to 2000 characters and 4 files; what does not fit, or was written after an answer or other loop
message still waiting for the member, goes next), and show as one bubble. **Send now** sits on the member's newest
waiting chat; with more than one waiting it reads **Send all now** and takes them all. For a Claude member on this host,
whatever its backend (Orca, orca-lite, tmux or herdr), it puts them into the running turn, which the agent reads between
two steps and is not stopped (an idle member gets them at once). A chat added that way reads `added to turn`, then
`taken` once the agent's transcript shows it (or `not taken`); one the loop could not type yet reads
`not typed yet: <why> · goes in as soon as it can`. The Studio, a Codex or Muse member and one on a side host cannot take
a message mid-turn: their chat reads `sends when the turn ends`, the newest waiting one adds
`This agent can't take messages mid-turn. Stop sends it sooner.`, and **Send now** shows only once they stop working, to
skip the wait after the turn. To
send something new into a running turn, press Send, then Send now. **■** stops the turn. A send that fails turns
red, says why and when it is tried again (about every 30 seconds); **Send now** tries it at once. One still failing
`chat_queue_min` (30 minutes) after its first failure is marked failed with the reason, and your later chats go on
without it. A chat to a role (the Studio too) at its usage limit waits, reading `waiting for the usage limit (resets HH:MM)`: the role cannot answer
before then, and `chat_queue_min` starts only once the limit has ended (**Send now** does not skip this; a role moved to another account takes it at once). When a chat waits or failed because
text is left at the member's prompt (an Enter that did not land, or something half typed there), the panel shows that
text with a **Clear** button: it presses Ctrl-C there, only while the same text is still at the prompt. A chat to a Builder, Tester, Reviewer or Researcher also lands in the
squad's `crew-chat.md`, so its Lead sees it on its next tick. The panel reads
`GET /api/chat` every 3 s while open; `board.json` carries no turns.
A member's restart or new session shows as a "new session" line; earlier messages stay.

**Mail between agents: the Team tab.** A squad's chat has a tab in front of its members, **Team**, with the mail the agents
wrote to each other and to or from other squads: every mail once, the newest 100, oldest first. Each is a bubble with the
sender's robot and `Lead → Thinker`, the time, the subject and two lines of the body; a click on the top opens the whole mail
(up to 4,000 characters; the receiver's Inbox has the rest). One tick means the mail is not read yet and two that it is (point
at them or open the mail for the time), an arrow gives the time it was replied to, and a mail that waits says so. Mail from
the loop is one folded line, `Loop → Builder U4` and its subject; the subject shortens before the receiver does. Mail with you is not there: that is on the Questions page. The tab is for reading only: it has no
message box, marks nothing read, and raises no count, dot or notification. The members' chats and Inboxes stay as they are.
An answer sits right under the mail it answers, a bit to the right, when at most two other mails between agents came in
between (mail from the loop does not count) and both are from the same day. A later answer stays at its own place in time and
shows a quote of the mail it answers: that sender and its subject, on one line. Click the quote to go to that mail, and
**replied** and its time to go to the answer; the mail you land on is outlined for a moment. A quote of a mail that is no
longer in the list is text only.
The Studio's chat has no Team tab.

**Quote a line in the reply.** Select text inside one of a member's replies in the chat log (not across two replies, and not in the
box) and a small **Quote** button shows next to the selection (on a touch screen, docked at the bottom of the chat log once the selection settles, so the phone's own selection menu never covers it). Quote puts
the selected text (a list keeps its bullets and numbers) in a small card above the box, with **✕** to remove it, puts the cursor in the box,
keeps what you had already typed and clears the selection. With a card already there, the next quote goes into the box itself as markdown
quote lines, `> ` on each, so you can quote, answer, quote and answer in one message. The card is part of the member's draft. The member
gets the quote's `> ` lines, a blank line and then your words; a quote can also be sent on its own. The quote counts toward the
2000-character send limit: a longer selection is cut to fit, and a full box takes none.

In the chat log, the `> ` lines of a message you sent show as a quote; a quote taller than four lines is cut and has **Show all** and
**Show less**. **Edit** on a failed send puts its leading quote back in the card.

**Switch members inside the Chat panel.** With two or more live members in the squad, the panel
shows a tab per member under its title in the Crew box's order: `lead`, `thinker` and `tester` by role, a
Builder by its unit's number and the first words of its title (`U1 carry on`), with the member's full name in the
tooltip. A tab starts with the member's robot (each role its own colour and hat), which shows the Crew box's state: it moves
while the agent works, sleeps when idle, has turning rings for eyes while it waits for something of its own (below), has an amber mark when held, looks switched off (grey, with a pause sign for a face) when paused or resuming (while
pausing it keeps working until the agent stops), a red mark when stuck, a grey look with shut eyes and a slowly blinking empty battery when it is at a usage limit (the words say when it resets; the Studio's centre robot looks the same), and X eyes when the agent
stopped unexpectedly (the tooltip says it in words). The tab has a `?` when the member asks you
something and a blue dot at its end when it wrote a reply you have not seen in this browser;
one click shows that member's chat without closing the panel; a phone shows the same tab row. What you
typed for each member stays with it (per browser tab, kept across a switch, a close and a reload) until you send it.

A working robot moves in its role's own way: the Lead marches and waves the flag, the Thinker looks up and the bulb lights
up, the Builder hammers, the Reviewer moves the magnifying glass from eye to eye, the Tester shakes the flask, the Researcher
leans out to look left and right, and the Studio bobs softly with the hat on. With reduced motion it stands still.
A member whose turn has ended but that still waits is not shown as asleep. Its robot has two turning rings for eyes (still with
reduced motion), and the board says what it waits for: **waiting for its own job: <the job's description> · 12 min** (a
command it started in the background), or, for a Builder, **waiting for the checks on PR #<n>**. The words show on a line under
its Crew row, in the robot's tooltip, in the unit's detail and beside the chat's robot; a state cell says `waiting`. A member
that Orca reads as waiting for your answer gets the amber mark **waiting for your input**. The Roles list of an opened account marks it the same way. Every other mark (stopped, limit,
stuck, paused, held) comes first. Only Claude members show a job, and a background watch or your own review page is not one.
The same robot starts each row of an opened squad's Crew list and the member's box in the full-screen chat's right panel;
a role with no robot keeps the state dot.
While a member is working, its Crew row also shows a "doing now" line: the first sentence of its newest plain message (at
most 120 characters; tool calls are skipped) and how long ago it wrote it. A Builder's line starts with its unit's title.
An idle or paused member shows none, and neither does one whose chat the board reads only from its screen.
The full-screen chat shows the same line in two more places: under **Working now** on the Overview tab, and in the
right column's box for the member whose chat is open.
At the bottom of the chat, above the divider over the message box, the member's robot stays in place while the messages
scroll (the text fades out above it). It stands
for its state (a bit smaller on a phone): working with **Working…** beside it, awake with **Reading your message…** from the
moment your message is being typed to the member until its turn shows (its tab's robot wakes with it; a queued or failed
message wakes nobody), asleep when the member is idle (no words), ring-eyed with what it waits for, looking up at its amber mark with the reason when it waits
for you or is held, with flat eyes and **Paused** plus the reason in grey when it is paused (a message to it does not wake
it), and crossed out with the reason when it is stuck or stopped unexpectedly. It hops once when the member's
turn ends. A chat with no messages shows the same robot larger, above the empty text. Messages have no robot, and it stands
still with reduced motion. While you read back, a **↓** as big as the send button, right above it, jumps to the newest message
(a chat with no such line keeps it over the chat's bottom right). A message that went through raises no "done" notice: its own line says where it is.

When the member's agent is gone and should not be, the same line says what the loop does about it:

- **Stopped unexpectedly. Starting again by itself…** with **Restart now**: the loop will start it again.
- **Starting again…**: a restart is waiting or under way; there is no button.
- **Stopped unexpectedly. Waiting for a free slot to start again.**: nothing failed; it starts when a slot is free.
- **Stopped and could not start again.** with **Restart** and, when the loop has one, its reason: the loop gave up.
  A Lead or Thinker that stops right after three starts in a row ends here.
- **The host … cannot be reached.**: the member runs on a side host that does not answer.

A Lead the loop flags as hung or unreachable shows those words with **Restart**. The Studio's chat says when the Studio
stopped, without a button. A member that finished, is paused, is held or whose state is unknown shows none of these. You can
keep typing in all of them.

**Switch squads inside the Chat panel.** The title reads `Chat · <squad> ▾` (in full screen on a wide window just
`Chat · <squad>`, because the squad column does the switching), followed by `· <member>`
only when the squad has one member and so no tab row: the squad is a
button that lists the project's Studio (each project's on a host-wide board) with its own robot (the centre: idle,
working, needs you or stopped) and a dot for a new reply, then, under a **Squads** heading, every squad with a
running Thinker or Lead (a suspended squad is left out). A squad's row is two lines: its name, and below it its crew's
robots, one per member, with a `?` for an open question at the right end; the button's border turns amber, with a `?`, when another
squad has an open question. Picking a squad shows the same
role there (from a Thinker you land on its Thinker, from a Lead on its Lead), else its Thinker, else its
Lead, with that squad's own member tabs. After the squads, a **Proposed** part lists each proposed squad you have
not started or dismissed (a Thinker's, another project's, an MCP client's or the Linear watch's), marked
`starting…` while its start is pending. A click opens that proposal's card in front of the chat, as under Needs
you (**Start…**, **Discuss**, **Dismiss**; **Copy command** for another repo's), without switching the chat;
a started or dismissed one leaves the list on the next refresh. The list ends with **+ Start squad**, which opens the board's Start
squad dialog in front of the chat (on a host-wide board for the shown squad's project); closing it brings
back the chat. A list taller than the screen scrolls, with **+ Start squad** kept in view at its bottom, and
opens on the shown squad. Escape or a click elsewhere closes the list, not the panel.

**Ask from the Chat panel.** For a squad and for the Studio the title has an **Ask** button right after the name, in full
screen and on a phone (the boxed chat on a computer has none), and not in the terminal. It opens the Questions page in
front of the chat, with the ask box on top. For a squad the box is set to the member you were chatting with; on the
Overview tab it is set to the Thinker, or to the Lead when the squad has no Thinker. For the Studio it is set to the
Studio. A badge on the button counts the answers you have not seen, from that squad or the Studio. Escape returns to
the chat.

**The shown role's controls from the Chat panel.** On a phone, and in any chat that is not the full-screen view with its
side panel, the title has a **⋯** button before ✕. It opens the menu of the member you are chatting with, with that
member's Crew-row ⋯ actions except **Inbox**, **Events** and **Wait for dependencies**: Restart, Reload, Move to
main, pause and pin among them. It is not shown on the Team tab, in the terminal or for the Studio.

**Full-screen chat.** On a computer, the full-screen button next to ✕ (four corners) makes the Chat panel fill the board's
window (not the browser's own full screen); pressed again, it brings back the box. The board remembers the choice in
this browser, so the next chat and a reload open the same way. In full screen the talk runs at most about 80
characters wide; a table, code block or image uses the full width. On a phone the panel already fills the
screen, so there is no button. While the chat or another popup is open on a phone, the board behind it
does not scroll; closing it puts you back at the same place.
With the keyboard up on a phone, the message box stops at about a fifth of the visible screen (2 to 6
lines, about 3 on a small one) and scrolls inside itself, so Send and the buttons under it stay on screen.
The chat is compact while you type: the member tabs, **Ask** and `Chat ·` hide, the title reads
`<squad> ▾ · <member>`, and a folded question line takes one line. Closing the keyboard brings them back.

**On a phone: add the board to the Home Screen.** Open the board in Safari and pick Share › Add to Home
Screen. It is offered under the project's name with the dark `>_` icon, and opens as its own app, without
Safari's address bar or tab-group strip. Links to GitHub open in Safari. The app keeps its own saved
settings (full screen, drafts, hidden finished units), separate from Safari's. The clock sits on its own
black strip. An icon added while the board still drew under a see-through clock keeps that look, so delete
it and add it again. For a bug report about the phone layout, open `<board>/?viewport` in Safari, or in the
app Settings → Doctor → **Show screen figures**: a box with the heights and safe-area insets the device
reports, closed with ✕.

**Full screen is the squad view.** On a window at least 900 px wide, a left column lists the same rows as the squad switcher: the Studio, **Terminal**, then a **Squads** heading with
**+ Start squad** at its right end and the squads below it, one click to switch (on a touch screen the
switcher's **Terminal** entry is a button in the title); it ends with the same **Proposed** squads, where a click
opens the proposal's card over the chat. A long squad name wraps to two lines (hover for the full
name). Drag the column's right edge to make it wider or narrower (160–400 px; ← and → move a focused edge
by 16 px), double-click it to go back to 240 px; this browser remembers the width. For a squad (not the Studio) a right panel shows its other
open PRs, the members with open mail, its documents (a name on its own line, up to two lines, with its age, badge
and menu below) and its units, and ends with **Open on board ↗**. On a member's
tab it starts with that member's box (state, context, model, machine), which ends with **Restart**, **Reload** and
**Pause role** (and **Move to main** for a member on a side host);
**◨** in the title shows or hides it (lit while it shows), and the board remembers that. The units are the open ones, in number
order (a click opens the unit over the chat; a leading ticket tag such as `[ABC-123]` or `[#12]` is left to the
tooltip); **show N finished** adds the rest, and the board's Work units box shares that choice at once. The squad's ⋯ menu sits in the title too, after **Ask** (full screen above 600 px); the title's right
end keeps the view buttons: **◨**, full screen and ✕. Escape closes only the topmost layer.

**Accounts and machine bar.** The full-screen squad view has a thin bar along its bottom, with the same
numbers and warnings as the board's Accounts and Machine sections. On the left is one chip per account the
Accounts section lists: what is **left** of its 5-hour and 7-day limits ("—" when unknown), the time to the
nearer reset, and the board's word (`login ended`, `limited`, …) in place of the figures. An account with
no 5-hour limit shows only the 7-day figure. A chip turns amber
at 25% left or less and red at 10% or less; hover it for the full figures. On the right are the machine's load,
memory, swap and disk (with side hosts, the worst host) and when they were sampled. A narrow bar drops one
limit slot, then the machine figures that are fine ("machine ok" when none is left), then the reset time,
then the small bars and names. If it still does not fit, the account chips without room fold into one **+N**
chip (ok accounts before amber or red ones; the machine never folds); a click on it opens the Accounts table.
A click on an account opens the Accounts table above the bar with that row
open; **Manage** goes to Settings → Accounts. A click on the machine opens its four numbers and top consumers.
Escape, a click outside or a second click closes the panel and keeps the chat. The boxed chat and the phone
have no bar.

**The Overview tab.** In the full-screen squad view the member tabs start with **Overview**, also for a
squad with one member, in place of the chat, the right panel and its **◨** button. From the top it shows:
**Needs you** (the open questions, one line per member that is limited, paused, over its context limit, running
twice or failed to move, and the squad's pause and flags; a click on a member line shows that member's tab),
**Working now** (one row per working member: its robot, short name (a Builder's unit number), unit title, "doing now"
sentence and age; a member with no sentence yet says working; a click shows that member's tab; absent when nobody works),
the squad's own **Flow** (only the stages that have a card; merged ones under Merged), the pipeline graph
(folded until you open it), Questions you asked and past answers, the documents, and, when there are any,
leftovers, proposed squads, other pull requests and shared pages. The Crew table and Work units box stay on the
board's squad page. A Flow card opens the unit over the chat, and a question opens its answer window on top.
A member tab brings the chat back, and with the right panel open its first box shows that member: state,
context, model and account, machine use, 7-day spend, any pin and, while it works, its "doing now" line. Opening a chat or switching squads lands on a
member, never on Overview. The boxed chat, the phone and the Studio have no Overview.

**Attach files in the Chat panel.** The paperclip button (or a paste into the box, or a drop anywhere on the
panel) attaches up to 4 files, each uploaded at once. Four kinds are taken:

- **Pictures**, shown as a 56 px thumbnail with ✕. One over 3.5 MiB, with a long side over 2000 px, or of
  a type the server refuses (an iPhone HEIC) is redrawn in the page as a JPEG with its long side at most
  2000 px first; a small one goes as it is. At most 5 MiB stored.
- **Text files** (UTF-8, at most 10 MiB), under any name: `app.log`, `build.out`, `stderr`. A name without a
  text extension (`build.out`, `.env`, `a.svg`) is stored with `.txt` added (`build.out.txt`) and is only ever shown as text.
- **PDFs** (at most 10 MiB).
- **Archives** (`.tar.gz`, `.tgz`, `.tar`, `.gz`, `.zip`, at most 10 MiB): checked by their first bytes (a text file renamed `fake.tar.gz` is refused as `fake.tar.gz: not an archive (no gzip header)`), kept as they are and only ever offered as a download. Nothing opens them on the server: the member unpacks one with its own shell (`tar -xzf <path>`). The chip shows an archive icon, the name and the size, and downloads the file.

**Share a big log.** Paste it into the Chat box (a squad's or the Studio's) or the Start squad box, or attach the file with the paperclip. A paste that would take the box over its limit (2000 characters in Chat, 32 KiB in Start) is attached as `pasted-<HHMM>.txt` (your local time) and the box keeps what it held; the note under the box says so. Send or Start then hands the member the stored path, which it reads in parts. The file is stored on the server for 14 days from the paste, also when you remove the chip before sending, and it is not checked for secrets. Text you type past the limit is still refused at Send.

A text file, PDF or archive goes up as it is and shows as a chip with its name and size (the name cleaned to
letters, digits, `.`, `_` and `-`). Clicking it opens a text file in a new tab and downloads a PDF or an archive; the
same chip sits in your bubble (its size only in the browser tab that uploaded it). A file that is not a picture, a PDF or an archive is taken as text; a binary one under an unknown name is
refused by the server under its own name on its chip, for example `blob.bin: not a text file (it holds a NUL byte)`. A well-known binary kind (an office file such as `a.docx`, an executable, or
another archive such as `.7z` or `.rar`) is refused in the page before any upload: `a.docx: only pictures, text files, PDFs and archives`. A file over its limit is not uploaded, here or in the
Start dialog: `<name>: a PDF is at most 10 MiB` (or `an archive is at most 10 MiB`, `a text file is at most 10 MiB`); a big file with an unknown name says `<name>: only pictures, text files, PDFs and archives (a text file is at most 10 MiB)`. Send works with attachments and no text; the typed line then
ends with the stored paths, which the member opens with its file-reading tool. Attachments are kept 14 days
(an older picture says `image removed`; an older file's link answers that it is gone) and are not checked
for secrets. A Codex or Muse member or a screen-only chat shows `this member may not read PDFs` on a PDF's
chip, and a Muse member or a screen-only chat also shows `this member may not see images`. Attachments stay
in each member's draft across a switch.

**The Studio's robot.** The centre, a round white robot with a soft glow and six coloured dots circling him (your
squads), sits in the board's bottom-right corner, on every page and on a
phone too (there the robot slides half off the edge while you scroll). The robot shows the Studio's state: awake at rest
(eyes open, he floats and the glow breathes; only the crew's robots sleep), at work during a turn, grey without glow (his dots grey and still, two lines for a face) when the Studio is not
available (not adopted, or its folder is gone), awake with an amber dot when an answer or a chat reply is new, and
grey the same way when the Studio stopped. Pausing a project or a squad does not pause the Studio. A chat reply is what the Studio writes
after a line of yours; what it writes in a turn the loop started (such as after it answered your question) lights no dot. Click the robot for a speech bubble:

- **Is everything OK?**, the button above the text box, sends that question to the Studio in one tap. It works like
  **Ask**, and text already in the box stays there.
- **Ask** sends your question to the Studio and closes the bubble; you do not wait for it. A gold spark beside the
  robot shows it was sent, and stays while your question is waiting for an answer. When the answer lands the robot hops once, holds up a note until you read it, and says
  `I have an answer for you`: click it to read the question and the answer (which marks it seen), open it on
  the Questions page, **Discuss in chat**, or ask a **New question**. With several new answers the newest shows first,
  with a count that opens Questions. A refused question stays in the box with the reason, and text you did not send
  stays there when you close the bubble (Esc or ✕). Under the box, **Your questions (N)** opens the Questions page on
  the Studio, so your earlier questions and their answers are always there, waiting ones too; it shows once the
  project has at least one Studio question. A question reaches the Studio even when its terminal still shows unread
  mail: the loop types it in as soon as the Studio is idle.
- **Open chat** opens the Chat panel on the project's Studio, titled `Chat · Studio ▾` (`Studio · <project>` on a
  host-wide board), the squad switcher above. While the box holds text the button reads **Discuss**: it sends that
  text to the Studio's chat at once, empties the box and opens the chat, so you can go back and forth (**Ask** gets
  you one answer later). A chat line holds 2,000 characters, a question 4,000: over 2,000, Discuss sends nothing.
  The loop types your line in once the Studio has been quiet for 10 seconds (`chat_quiet_s`). The button is marked
  when the Studio wrote a reply you have not seen in this browser.
- **⋯** is the Studio menu (above).

A host-wide board has one robot; a click lists the Studios by project first. Until the loop has adopted the Studio's
terminal the robot is greyed out, and a click says why.

**Take back a plan approval.** Approved the wrong plan, or changed your mind? Run
`bin/role/squad-state.sh <state> revoke-plan <plan> --why "<why>"` (or tell the Thinker to).
The plan leaves `approved_plans` (the squad keeps `revoked_plans`: who, when, why), its
approved copy is moved to `<plan>.revoked-<stamp>.md` (never deleted), and a queued Builder of
any of its units is dropped at once. A started Builder is paused on the plan with its work and
worktree kept (the board shows `plan approval: <file>` under its pause); `--keep-started` leaves
it running. It prints one line per unit (`dropped`, `paused`, `left`) and the Lead gets the
same lines. Approving the plan again releases those pauses; a manual pause stays. A plan that
is not approved is a no-op.

On the board, open the squad and use the ⋯ next to an approved plan in its **Plans** list:
**Take back approval…** names how many queued Builders it drops and how many started ones it
pauses, asks a short why (the Lead is told it), and has a box to leave started Builders
running (`--keep-started`). It files one request; the loop runs the command above.

## Ask if everything is OK

Ask the Studio in any words (in its terminal or chat, on the Questions page, or with the robot's **Is everything OK?**
button). It answers with a verdict first, then only what applies:

| Part | What is in it |
| --- | --- |
| Verdict | `yes`: nothing is stalled and work moves. `mostly`: something is stalled, or an agent waits at its prompt, while something else moves. `no`: something is stalled and nothing moves, or the loop or Orca is not answering. `nothing is moving`: all work is on hold or queued. `nothing is running`. |
| Stalled | Since when, why and the next step |
| Waits for you | Your open questions, plans to approve, squads to close |
| On hold | What is paused or held, and why |
| Moving, Waiting | One line per squad; queued units with what they wait for |

Stalled is what the board marks stuck, a squad whose Lead does not respond, and two cases with no sign of work for 60
minutes: a building or open-PR unit, and a squad with no unit in flight or queued that asks nothing. The machine is
mentioned only when load, memory or disk is high, or units wait for the host. There is one report per project; nothing
checks on a schedule. The facts come from `bin/ds status-input <label> [--json]`, which only reads.

## Ask an agent

Ask a running squad member a question without opening its chat, and read the answer later. A question is a row in
loop.db, so the agent gets it after a busy spell, a reload or a restart, and it answers with `ds msg reply <id>`
into a record, not into the chat. Ask from the board, `ds ask <squad> <role> "<question>"` or an MCP client.
`ds ask` is yours (or the Studio's): a squad role is refused and told to ask its Lead with `orch.sh ask`; a Lead is told
to ping you with `ask-operator.sh`.
`ds asked` prints each answer as `answer #<id>`, with a thread's follow-ups and their answers under the question, oldest first;
`ds ask --follow-up <answer id> "<text>"` (or the MCP `ask` tool's `follow_up`) follows up on the newest answer of a
thread as the board's Follow up box does, to the same member, and refuses the same cases (a thread still waiting, an older
answer, a member that ended).

### Questions page

The Questions page lists the questions **you** asked agents. Questions that squads ask you are under
[Answer questions](#answer-questions).

- **Ask the Studio:** the ask box's picker lists each project's **Studio** after the squads. A question to it works like
  one to a squad member: the Studio is woken once it sits idle (it waits while the Studio works), and its answer lands
  here, with follow-ups, clear and "Ask again". A Studio that is not running, or whose terminal the loop has not adopted,
  is refused in the box with your text kept. The squad filter has a **Studio** entry. From a terminal: `ds ask _studio studio "<question>"`;
  over MCP: `ask` with squad `_studio`.
- **Quick Ask:** the ⋯ menu on a squad's row has "Ask Thinker…" (the Lead when it has no Thinker), a crew member's ⋯ menu
  has "ask…" (in the chat, use the title's **Ask** button instead). A small box opens; type, send, and walk away. The question is at most 4000 characters.
- **Questions:** the Questions button in the Squads row (`#questions`) lists every question you asked, across squads,
  latest activity first, 50 a page (`older ›` loads more), with its answer under it as markdown. Filter by state
  (waiting, new, answered), project and squad. Its top box asks too: pick the squad and member (the Thinker by default); **Ask** is the one amber button on the page.
- **New answers:** the "N new" chip counts answers you have not seen. It opens Questions on `new`; once the list has
  loaded the chip drops, and those rows keep their "new" mark until you close it.
- **Fold:** each question's header is a button (Enter or Space too) that shows or hides its answers; the question text
  stays. A `new` answer starts open and one you have already seen starts closed; a row that was `new` stays open when
  it turns answered. "Open all" and "Close all" sit above the list, here and in a squad's section. The board keeps your
  choices in the browser (the newest 200 questions), so a reload does not undo them.
- **Follow up:** under a question's newest answer, a Follow up box sends your next question to the same member. The
  member's message quotes the earlier question and answer after a `--- earlier in this thread: #<question> / #<answer> ---`
  line, so it knows what "yes, do that" means even after a restart; its inbox line reads `re #<answer id>`. The whole
  exchange is one card: the question, each answer, each follow-up and its answers, oldest first. The header shows
  `last activity` and `+N follow-ups`, visible when folded. A card is `new` while any answer in it is unseen,
  `waiting` while its newest follow-up has no answer, and it sorts by its newest question or answer. You can follow up
  only on the newest answer of a thread whose newest question is answered, and only while the member still runs; a
  refusal reads in the box with your text kept.
- **Per squad:** a squad's detail has "Questions you asked", the same list for that squad, with "All on Questions ›".
- **Clear:** a card's **Clear** button hides it from the list (and from the "N new" chip) at once; **Clear all answered**,
  next to Open all, hides every answered card of the list's squad (or of every squad), not only the 50 shown, after you
  confirm. Cards the list marks `new` stay. Nothing is deleted. The **Cleared** filter lists the hidden cards with **Restore**, which shows one again. A
  cleared card that gets a new answer or a follow-up comes back by itself (as `new` for an answer). When every card
  shown is cleared and older ones remain, the list loads those; a card restored after you loaded older pages reloads
  the list from the top.
  `ds asked --status cleared` and the MCP `asked` tool's `cleared` state list them too; clearing is only on the board.
- **Agent ended:** a question whose member ended before it answered says so; "Ask again" opens the box prefilled.

## Morning brief

The Studio can write you a short brief on set days: what needs you, what each squad did since the last
brief, spend when it changed a lot, and suggestions. It only reports: it never wakes a squad or acts on a
suggestion. It is off until you set a time:

```sh
bin/ds config set your-app limits.conf briefing_time 08:30
```

A **New morning brief** alert appears under Needs you (**Mark read** dismisses it). Read the brief in the
board's **Briefs** section, above the Event log. It shows the newest brief. For an older one, use the
row on top of it: **‹** and **›** go to the brief before or after, the date opens a calendar of the days
that have a brief, and **Latest** goes back to the newest. There is one per date, kept in
`state/<project>/briefings/`. The Studio must be running to write it. Settings (`briefing_time`,
`briefing_days` as weekday chips on the board, `briefing_merges_lag_min`): [`settings.md`](settings.md#limits-thresholds-the-board-and-loop-use).

### Watched folders

Name the folders you own, and the morning brief says in plain words what others merged there:

```sh
bin/ds config set your-app limits.conf watch_folders 'contracts,packages/core,!contracts/test'
```

Folders are paths in the project's repos, comma-separated; `!folder` leaves one out; `-` turns it off (the
default). On the board it is under **Settings → Morning brief**. There is no schedule of its own: it runs
with the brief, on the same days and over the same window, so with the brief off nothing is watched.

The brief then has a **Watched folders** part: each change merged to the default branch, what it does, who
wrote it and what is worth a look, with its link. Your project's own squad PRs and the PRs of the GitHub
account the host is signed in with are left out and only counted; a bot's change is said to be a bot's. A
large change is read only in part, and the brief says so. When GitHub could not be read, or no repo has a
folder you named, the brief says that in one line.

A change of more than 3000 files, the most GitHub gives, with no watched file among those is still named: the brief
says its files could not all be read. It was found through the commits of your folder, so it may touch it, for
example only in a subfolder you excluded.

Next to the brief, each piece of work has a proposed squad on the board, `by Watched folders`: its card says what
changed and what is worth a look, and lists the changes with their links. **Start…** starts a squad that reviews them
([`watch-review.md`](../conventions/watch-review.md)), in investigate mode. **Discuss** talks it through with the Studio, which can also
split the proposal or join it with another one when you say so. **Dismiss** takes it off the board, and its changes are not proposed again.

- More changes to the same work are added to the open proposal, so you do not get a second card.
- A change that cannot matter (only comments or formatting) is named in the brief and gets no card.
- At most 10 of these proposals are open at once. A change that has no card yet, for this or another reason, comes
  back in the next brief, for up to 7 days. That starts with the first brief that filed or skipped a change; changes from
  before it are not listed again.

To see the facts the Studio gets, the open proposals included, run `bin/ds watched your-app --date <YYYY-MM-DD>`. The Studio files with
`bin/ds watched propose` and records a change that cannot matter with `bin/ds watched skip`.

## Connect an MCP client

An MCP client (Hermes, Claude Code, Cursor, …) can read the board and act for you through
`ds mcp --client <name>`, a stdio MCP server. List the client first; the name is the record of
who had access. Both are yours or the Studio's: a squad role's `ds mcp --client`, `client add` and
`client rotate` are refused, because a client answers for you (its Approve releases a unit that needs
your approval):

```sh
~/.dev-studio/bin/ds mcp client add hermes              # answer, chat, ask, start and propose squads too
~/.dev-studio/bin/ds mcp client add phone --read-only   # overview, questions, squad and asked only
~/.dev-studio/bin/ds mcp client list
~/.dev-studio/bin/ds mcp client remove hermes           # refused from its next call, even mid-session
```

The tools: `overview` (projects, squads, units left, open questions, squads still starting, what became of
the client's own proposals),
`questions` (the open questions, with the recommendation and the options), `squad` (one squad's
units, plans, questions and last messages), `asked` (the questions you asked members and their
answers, 50 a page, filtered by project, squad and state; a full client marks the answers it returns
seen, a read-only client leaves them unseen), and for a full client `answer`, `chat` (the Studio, a
Lead or a Thinker), `ask` (a question to a squad's Thinker, or another running member, that the agent
answers with `ds msg reply`; it returns the question's id, and `asked` reads the answer later,
"Ask an agent"; `ask` also takes `follow_up`, an answer id from `asked`, in place of project and squad), `start_squad` (a start you asked
for) and `propose_squad` (the client's own suggestion: a project, a brief, and optionally a slug, a type and how it starts). A proposal
starts nothing: it waits as a **Needs you** card until you press **Start…** or dismiss it. `overview` then lists it as `spawned` with the squad's
topic, or `dismissed` with your reason, for 7 days: **the reason you type when you dismiss it is shown to the client.** A client sees
only its own proposals. A write lands as the board's own request, marked
`mcp:<name>` (an answer shows *answered via mcp:hermes*; an `ask` is a message whose `message_sent` event carries the via). Some things stay on the board or in the
terminal: a permission prompt (`answerable` false), an lfg squad, a squad on another backend and
files. Agent text is redacted before it leaves.

The server runs on the host that holds `state/loop.db`. Point the client at it:

- **Hermes** (`~/.hermes/config.yaml`):
  ```yaml
  mcp_servers:
    dev-studio:
      command: ~/.dev-studio/bin/ds
      args: [mcp, --client, hermes]
  ```
- **Claude Code**: `claude mcp add dev-studio -- ~/.dev-studio/bin/ds mcp --client claude-code`
- **Cursor** (`~/.cursor/mcp.json`):
  ```json
  { "mcpServers": { "dev-studio": { "command": "~/.dev-studio/bin/ds", "args": ["mcp", "--client", "cursor"] } } }
  ```
- **From another machine**, over SSH: use `ssh` as the command, with the args
  `<host> ~/.dev-studio/bin/ds mcp --client hermes`.

**Over HTTP** (a client on another machine of yours on the tailnet, with no SSH): the link listener
also answers `POST /mcp` at `http://<tailnet name>:<link_port>/mcp` (`link_port` is 7790 unless you
changed it). It runs by itself while a client is listed (`link_listen auto`); `link_listen off`
turns it off. `ds mcp client add` printed the client's token once (`ds mcp client rotate <name>`
prints a new one); the client sends it as `Authorization: Bearer <token>`:

- **Hermes**:
  ```yaml
  mcp_servers:
    dev-studio:
      url: http://<tailnet name>:7790/mcp
      headers:
        Authorization: Bearer <token>
  ```
- **Claude Code**: `claude mcp add --transport http dev-studio http://<tailnet name>:7790/mcp --header "Authorization: Bearer <token>"`
- **Cursor**:
  ```json
  { "mcpServers": { "dev-studio": { "url": "http://<tailnet name>:7790/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
  ```

`/mcp` answers only on a loopback or tailnet address (never under `DS_LINK_BIND_ANY`) and refuses
browser requests. Keep the token like a password: `ds mcp client remove <name>` stops it from the
next call (401).

Keep `answer` and `chat` behind your client's per-call confirmation, so nothing reaches a squad
as you unless you saw it. A client that only reports (a phone, a daily summary) gets `--read-only`.

## Autonomy

- `--autonomy checkpoints` (default): the squad stops at checkpoints and waits for your
  answer. The Lead and Thinker ask their own questions (plan approval included), and the
  loop asks the PR questions (review, sign-off or waiver). They show under **Needs you**.
  A PR question closes by itself once everything on it is cleared on GitHub (you or anyone else resolved the thread,
  the check passed), and the PR goes on to its merge; one that still needs your approval stays.
  With `plan_self_start` on, a small plan that does what you already picked starts without its approval question ([Small plans that start by themselves](#small-plans-that-start-by-themselves)).
- `--autonomy lfg`: fire-and-forget — the squad decides, logs the assumption, and
  keeps going; assumptions show on the board. See `conventions/autonomy.md`.

## Shipping

Each project ships via `ce-pipeline` (default), `no-mistakes`, `direct-PR`, or
`local-only`. View or change a project's mode with `/ds-mode <project>
[<mode>]`. See `conventions/ship-modes.md` — and [`settings.md`](settings.md)
for where the mode lives.

### A unit that needs your approval

A unit whose plan line ends with `Merge: person` (the Thinker adds it when the project's rules want a person to approve
the change), or that its Lead marked with `squad-state.sh <state> set-unit-approval <slug> --why "<text>"`, is never
merged by the loop on its own, with `auto_merge` on or off. Once its PR is ready, the loop's PR question under **Needs
you** says why it needs you and offers **Approve** first: it approves the PR's current head and the loop merges it. The
other answers stay as they were: **Done — I cleared the gates** is no approval, and **Send back to the Builder** sends it
back. An approving GitHub review of that head counts too, from someone with write access (owner, member or
collaborator) who did not open the PR; a bot's does not, and a later "changes requested" from the same person, or a
dismissed approval, takes it back: the PR waits again and the question comes back with **Approve** once nothing else
holds the PR (while GitHub still shows "changes requested", that holds it). Your own **Approve** on the board stands. The
approval belongs to the PR: another unit pointed at the same PR waits on it too. A new push by the Builder needs a new
approval; the loop's own merge of the base into the PR (GitHub's merge commit on the approved head) keeps it, unless the
repo dismisses stale approvals on a push: then that merge dismisses a GitHub approval too, and only yours on the board
survives it. An
auto-merge someone armed on such a PR is turned off until it is approved. No role can answer that question for you, and
nothing takes the mark off a unit: a running hold is a different thing and does not stand in for it.

If GitHub still shows auto-merge on after three tries to turn it off, an **Auto-merge still on for a held PR** card
appears under **Needs you** (after the `needs_grace_min` wait), with the command to turn it off by hand. The loop keeps
trying, once every `merge_ready_nudge_min`. The card clears by itself once auto-merge is off, the PR is approved (or no
longer held by a run on its branch) with nothing else waiting on it, it merges or closes, or it gets a newer head. The same applies to a PR held by a
run on its branch (next section).

### Runs on the branch hold merge-ready

A PR is merge-ready only once no workflow run its checks do not list is still going on its branch. That covers a run
someone started by hand, such as a `workflow_dispatch` Verify: one on the PR's head, or one dispatched at an earlier head
before the base was merged in. While it is queued or running the PR reads waiting (`run:<name>`). The loop sends no merge
and no ready poke, and an auto-merge armed on the PR is turned off. When the last such run ends green, or a failed one is
re-run green, the loop merges as usual (or pokes the Lead with `auto_merge` off). Nobody needs to hold the PR. A failed
`workflow_dispatch` run on the head blocks the PR as a failing check (`run-failed:<name>`), and the Builder's poke names
it. A failed run of another kind is named like a check that is not required. A cancelled run is ignored. The loop reads
the runs list on each poll while the PR would otherwise be ready, and again just before it merges. A run that starts
after the loop decided to merge makes it wait for the next round. A runs list the loop cannot read keeps the PR waiting
(`runs-unread`); one such read on a merge-ready PR pokes no one again once the list reads. The ready pokes say "required checks green" and name a check that is not required but failed or still runs.

### Approvals hold the merge

Some repos want approving reviews before a merge. A PR with everything else green is then merge-ready for dev-studio, and
GitHub still holds it. The board says so on the unit's Flow card and on the squad's line: `waits for approvals (1 of 3) · asked:
reviewer-a`, or `· no reviewer asked` when nobody was asked for a review. Asking someone is up to you or the PR's author: the
loop does not. A team shows as "a team". Once enough approvals are in and GitHub still wants a review (a code owner's, or one
of the last push), it reads `waits for a required review`.

While it waits:

- the card is never stuck or slow, and no "Merge-ready PR left open" card comes; one that was open clears;
- with `auto_merge` on, auto-merge is armed as usual, so GitHub merges on the last approval. In a repo that does not allow
  auto-merge the loop merges the PR itself once the approvals are in;
- with `auto_merge` off, the Lead is not asked to merge it until the approvals are in.

If the PR is still open two `merge_ready_nudge_min` gaps after the approvals came in, the usual card comes. When auto-merge could not be
armed, its cards stay while the PR waits and name the missing approvals too, because the merge needs both.

## Accounts

dev-studio keeps **one account list for the whole host**, for every agent, in loop.db. Every project picks
from it. It holds:

- each agent's own login on the host: Claude's `~/.claude` (id `system`), Codex's and Muse's own folders
  (id `default`);
- the logins you add with `ds account add`, each in its own folder under `~/.dev-studio/accounts/<agent>/<name>`;
- on a host with the `orca` CLI, the Claude accounts Orca manages. dev-studio imports them and keeps using
  Orca's folder for each one until you move it.

```bash
bin/ds account                                    # JSON: every account and its state (not a removed one)
bin/ds account list --all                         # the removed ones too, each with its removed_at
bin/ds account add acct-b                         # a new Claude login
bin/ds account add acct-c --agent codex           # a new Codex login
bin/ds account add acct-d --dir /srv/logins/acct-d   # a folder that is already logged in
bin/ds account default acct-b                     # the account a worker gets when nothing names one
bin/ds account remove acct-c --agent codex        # off the list; its folder stays on disk
bin/ds account login acct-b                       # log an account whose login ended in again
bin/ds account move <account|label>               # copy a Claude account out of Orca's folder
```

On the board, **Settings → Accounts** (`#settings/accounts`, or **Manage** in the Accounts section) lists the
same accounts, with the adds in progress and each account's switch. It is one table: the enabled accounts first,
the disabled ones below them with a `disabled` badge under **State**. The **Hosts** column names the hosts that hold
each account. On a phone (600 px and narrower) each account is one card.

**On a Mac, Claude's logins are read from the Keychain.** Claude Code keeps a login in the login Keychain, under
a name made from the login folder's path, not in `<folder>/.credentials.json`. dev-studio reads that entry and
never writes it. `ds doctor`'s **agent logins** rows say whether each Claude login was found by file, by Keychain,
by neither, or is unknown (a locked Keychain, as after a reboot before you log in; the account is not counted as
logged out for that). Its **login keychain** row fails when the loop or a running terminal server cannot reach that
Keychain ("Log an account in again", below). Because the entry belongs to the folder's path:

- `ds account move` of such a login is refused: log in again in a new folder (`ds account add`);
- `ds account login` and the board's **Log in again** are refused too: run the `claude auth login` line the
  refusal prints, which logs in to the account's own folder.

**Add a login.** The loop does the add, so it must be running. `ds account add <name>` makes the folder and
opens a login terminal beside a project's Studio (`--project <label>` when more than one has a live Studio; if
no terminal can be opened, it prints the line to run yourself). The command follows the add and prints where
the terminal is, the login link and the end. `--no-wait` returns at once, and Ctrl-C leaves the add running.
A name is a lowercase letter, then up to 31 of `a-z`, `0-9` and `-`; `system`, `default` and a name already
used (a removed one too) are refused. An add that is not logged in within 30 minutes fails and keeps its folder.

- **Claude:** open the link, log in, and paste the code the page gives you into the login terminal, or into
  the board's **Send code** box. The board passes the code to that terminal and keeps it out of loop.db, chat
  files and logs.
- **Codex** (`--agent codex`): a device login. Open the link and type the code shown beside it.
- **Muse:** it keeps one login per host, so `ds account add --agent muse` makes nothing. On Muse Code 1.4.25
  no variable or flag of Muse itself moves its config folder (`~/.config/muse`), and moving `XDG_CONFIG_HOME`
  or `HOME` would move other tools' settings with it. Log in with Muse itself.

On the board, **Add account** asks for the agent, a name and an optional existing folder.

**The login popup.** Every login started on the board (**Add account**, **Log in again**, **Log in on…**) runs in one
popup over what you were doing, and it opens as soon as you press. For Claude it has two steps: **Open login page**
(a new tab, with **Copy link**) and the box with **Send code**; for Codex the device code with **Copy**, then **Open
login page**. After you send a code it reads **Checking the code…**; a refused code or another problem says why in
the same place. It ends with the result and **Close**, or with the reason and **Try again** (a failed add goes back
to the form). Closing it early leaves the login running: the row's button reads **Continue login**, and a line above
the accounts list has **Continue**. That line also shows a login started with `ds account add` or `ds account login`.
If the phone reloads the board while you are on the login page, the popup opens again.

**Log an account in on a side host.** With an accepted [side host](#join-a-side-host), a Claude account that has no
login there shows **Log in on <host>** in the **Hosts** column of **Settings → Accounts** (several such hosts:
**Log in on…**, which lists them). Press it, open the link, sign in as that account and paste the code: there is no
name to type. The login runs in the login popup (above); until it ends the button reads **Continue login** and opens
it again, then **logged in, updating…** until the host's folders
are read again, and the row then lists the host. A host whose link is down has its button disabled and says
`<host> is offline`. Signing in as another account ends the login as failed and names that account when main lists
it; the login stays on the side host and links to that account's row by itself. Logins are per host and never
copied, so each host takes its own login. A login of an account main does not know yet is made with **Add account**.

**Log an account in again.** When an account's login ends, a **login ended** card shows under Needs you.
On the board, press **Log in again** on the card (or in the window it opens): it opens the login popup for that
account, and the card goes away by itself after the login. The card has the button when the account's row has it,
and reads **Continue login** while that login runs; **Logged in** and **Switch it off** work as before.
The same button is on the account's row: in the Accounts section (the full-screen chat's account panel
too) or in the **State** column of **Settings → Accounts**. The login popup opens: open the login page, paste the
code, and it ends with `logged in again`. Closed early, the button reads **Continue login** and opens it again;
after a failure, **Try again** (or the button) starts a new one. The button shows for a login on main of an agent
with a login command, on a project's board; elsewhere the row says to log in in a terminal.
From a terminal, `ds account login <account|label>` (`--agent <agent>` for a Codex account) opens the same login terminal as an
add and follows it the same way, but logs in in a scratch folder: the account's own folder changes only when the
new login is that account's. Then the new credentials (and, for Claude, the `oauthAccount` entry of its
`.claude.json`; for the `system` account, `~/.claude.json`) replace the old ones, the login-ended hold ends by
itself and the accounts are read again: `logged in again: <label>`. Signing in as anyone else fails, names the
login it was (`that was <label>'s login, not <account>'s`) and changes nothing; so does a login that is not
finished within 30 minutes. The scratch folder is removed either way. It is refused for a removed account, an
agent with no login command (Muse), an account whose login id dev-studio has never read, while an add or login
of the same account is running, and with `--host` or `--dir`.

Logged it in another way? **Logged in** on the card, or `ds account enable <account|label>`, ends the hold at once. The
command names what it cleared: `login hold cleared`, `out-of-credits hold cleared`, or both. The hold stays off until an
agent fails to log in again: an old `Not logged in` line still on a screen does not bring it back, a new turn that ends
in that line does.

A restart you ask for (`ds restart`, `ds restart-role`, **Restart** on the board) does not wait for a login: when no
other account is free, or the role is pinned to this one, it starts on the logged-out account. If the login is really
gone, the restarted agent says so and the account is held again. Out of credits, a usage limit, the weekly limit and an
account you switched off still stop it, and a restart the loop or an update makes waits for the login.

**What the board calls it.** A member stopped by its login is labelled **Login ended**, and one that cannot reach
the Mac's login keychain **Cannot reach the Mac keychain**, on the squad card, in the chat (with a bar above the
message box) and in the text board. **Usage limit · resets HH:MM** means a real usage limit only.

`/login` sent from the board's chat (or over MCP) types nothing into the agent. The chat answers with the
`ds account login` line for that agent's account, or, for one that cannot reach the keychain, with the keychain
repair. A message that only mentions `/login` is sent as usual.

**On a Mac: a login that ended, or a keychain the agents cannot reach.** Claude prints `Not logged in · Please run
/login` for both, and the repair differs. Only processes started from the Mac's desktop session can search the login
keychain. When cron starts the loop in its own session (a Mac without the LaunchAgent below), the loop, the terminal server it starts (herdr or tmux) and every agent in it run
outside that session, so every account looks logged out there while all of them are fine. To tell them apart:

| What you see | What it is | What to do |
| --- | --- | --- |
| Claude's line ends in `· Run in another terminal: security unlock-keychain` | the agent cannot reach the keychain | the card below |
| The plain line, and `ds doctor` fails on **login keychain** | the same | the card below |
| The plain line, and **login keychain** passes | the login ended | **Log in again**, above |

For a keychain the agents cannot reach, the board shows one card per project under Needs you, **Agents cannot reach the
Mac's login keychain**. The account is not held and no agent moves to another account, because every account would fail
the same way. Logging in again does not help. The card names the agents and the command that repairs it, `ds fix-session`.
The card goes away when no agent of the project shows the state. When nobody is logged in on the Mac's desktop, the card
says to run `security unlock-keychain` instead. A terminal server that was started before dev-studio kept this record
counts as unknown: `ds doctor` then says nothing about it, and the plain line reads as a login that ended.
When agents on a side host are affected, the card names that host: run the command on that Mac, not here. The loop here
cannot read a side host's record, so it takes the plain line there as a login that ended: check that host's **login
keychain** row in `ds doctor` first.

**The loop starts at your desktop login.** Run `bin/host/install.sh` once in Terminal on the Mac's own desktop (every
`ds update` runs it too). It writes a LaunchAgent, `~/Library/LaunchAgents/ds-loop.plist` (`ds-side-loop.plist` on a side
host), and launchd then runs the loop in your desktop session. After a reboot you only log in on the desktop: the loop
starts, and every agent it starts can reach the login keychain.

- The cron line stays as the watchdog. It asks launchd to start the loop and never starts one in cron's own session.
- While nobody is logged in on the desktop, the loop waits, and `state/loop.log` says so once. `bin/loop/loop.sh --status`
  says it too.
- `bin/loop/loop.sh --stop` unloads the job, so launchd does not start the loop again. The cron line does, within a minute.
- A Mac you only reach over SSH gets no LaunchAgent: cron starts the loop there, as before.
- `DS_LOOP_LAUNCHD=0 bin/host/install.sh` turns it off: it removes the LaunchAgent, and later installs and updates keep
  your choice. `DS_LOOP_LAUNCHD=1 bin/host/install.sh` turns it on again.
- An install that writes the LaunchAgent for the first time, or changes it, restarts the loop once. The herdr or tmux
  server that already runs stays in the session it was started in: run `ds fix-session` once to move it too.

**`ds fix-session`: repair the Mac's session.** Run it in Terminal on the Mac's own desktop:

```
~/.dev-studio/bin/ds fix-session          # lists the agents it will stop, then asks
~/.dev-studio/bin/ds fix-session --yes    # does not ask
```

It stops the loop and every herdr and tmux server of dev-studio on that Mac, of all projects, and starts the loop again
from that Terminal (through launchd when the LaunchAgent is installed), so the loop and every server it starts can reach the login keychain. Then it brings up each project's
Studio that runs on herdr or tmux. The other agents start again from their journals. Orca is left alone: it is a desktop
app. On a side host it brings up no Studio, because those are on main.

It refuses, and stops nothing, over SSH or in any other shell outside the desktop session, and inside a herdr or tmux
server it would stop: use a plain Terminal window. If a server does not stop or the loop does not come back, it says
which and what to run. On Linux it says it is not needed and changes nothing.

**`--dir`: a folder that is already logged in.** dev-studio uses the folder where it is. It never moves,
copies, writes or deletes it. On the board, give its full path in **Existing folder**, or press **Add** on a
`folder only` row: a login folder the host has and no account uses.

**The same login twice.** An add whose login is already listed adds nothing (`already there as <label>`) and
removes only the folder that add made. Adding a login you removed brings the old entry back under its old
name. When two or more folders hold one login, the board warns and the picker counts them as one account.

**Default, remove and disable.** An account whose folder is gone, or that you removed, is never picked.
`remove` deletes no folder; it refuses an agent's own login and the current default. To keep an account listed but unused, disable it (see
[`settings.md`](settings.md), Accounts).

**Move an account out of Orca's folder** (Claude only; the board's **Move** button). `ds account move` copies
the folder into dev-studio's accounts folder and uses the copy; the account keeps its id, and Orca's folder
stays as it is. It is refused while a member or an agent process uses the account, and while Orca still lists
it unless you pass `--force`: two copies of one login rotate its token, so the first copy to refresh logs the
other out at that copy's next refresh.

> **Warning: never remove in Orca an account that dev-studio uses from Orca's folder, and never run
> `orca account remove`.** Orca's own account remove deletes the profile folder, and with it the login
> dev-studio runs on. `orca account remove` cannot remove a Claude account at all (it takes only
> `--agent opencode|devin`). This applies while dev-studio uses Orca's folder. After `ds account move`,
> removing the account in Orca is safe and ends the board's duplicate-login warning, unless the move's result names a plugin path that still runs through Orca's folder (reinstall that plugin first).

A Codex account other than `default` starts on every backend on the main host: the loop sets `CODEX_HOME` to
its folder.

## Configure roles and models

View and change which agent/model each role uses with `/ds-roles` (or
`bin/commands/roles.sh`):

```sh
bin/commands/roles.sh list your-app                             # view the effective roster
bin/commands/roles.sh set  your-app thinker claude fable         # thinker -> fable for this project
bin/commands/roles.sh set  your-app thinker-deep claude opus elevate  # hard-topic planning model
bin/commands/roles.sh set  your-app builder claude opus always high   # ...with high reasoning effort
bin/commands/roles.sh set  your-app builder claude opus "" - claude:sonnet  # fall back to sonnet when no account has opus left
bin/commands/roles.sh set  your-app builder claude opus "" "" "" "" up     # ...and move an idle Builder back to opus once it has room
bin/commands/roles.sh reset your-app thinker                     # back to the default row
```

The optional 5th column is **effort** — the model's reasoning effort
(`low|medium|high|xhigh|max`; blank = the model's default).

The optional 8th column is **return**: `up` moves an idle member back up to a higher
rung of its row once it has room, `stay` keeps it on its fallback, `-` or omitted inherits
(the default row, then the base role's row, else `stay`). The default roster moves only the
Thinker back up; `roles.sh list` shows the resolved value in its `back up` column.

`thinker-deep` is an `elevate` row: it never starts a terminal. It names the model
the Thinker hands one hard planning step to (`conventions/thinker-routing.md`); its
effort column is ignored.

Changes write a **per-project override**, the project's `roles.conf` row in `state/loop.db`
(it survives `git reset --hard` and can differ per project; `docs/settings.md`); the
repo default `conventions/roles.conf` (`name agent model spawn`) is never touched.
The override is **per role**: `set` writes that one role's row, every role the project
never set runs the default row (and follows later changes to it), and `reset` or `rm`
drops the project's row so the role runs the default again.
New values apply to the **next** spawn, not running squads. Rationale for the
defaults is in `conventions/models.md`. Available accounts: `bin/ds account` ([Accounts](#accounts)).
Every role row, limit key, and other setting is described in
[`settings.md`](settings.md).

### Lift an account's limit by hand

A limit blocks its account until the notice's reset. A Muse or Codex notice counts only on a
`muse` or `codex` worker, so one quoted on a Claude screen no longer blocks anything; if an
account is blocked that should not be (or you know its limit has passed), lift it:

```sh
bin/ds limit-lift claude acct-a    # [--wait <s>] until the loop has done it
```

The loop clears the account's host-wide limit episodes, `limited_until` in the board's account rows
and `accounts.tsv` (so `accounts-refresh.sh` does not restore it) and on its members, and logs one
`account_limit_lifted` event. The loop does the same by itself, with the usage reading in the event, when an
account it stopped for its usage reads below `limit_pct` again; what a role on the account prints never lifts it.
A new real notice blocks the account again as before; so does the same notice while it is still on
screen, so lift after it has gone.

## Rename a squad

A squad's topic slug (`rename-squads-option`) is picked at spawn and is its key for files, branches, worktrees and the
loop, so it never changes. You can give the squad a display name on top of it, at any time, with one command:

```
bin/ds rename <project>/<topic> "Squad rename"
bin/ds rename <project>/<topic> ""                # back to the slug
```

The name is one line of at most 60 characters. The command refuses a longer or multi-line name, `_studio`, an unknown or closed
squad, a squad that is being closed, and a squad whose last rename the loop has not applied yet. It prints the request id; the loop
applies it on its next tick (it runs `squad-state.sh <state> set-name`) and the text board then shows `▣ Squad rename (rename-squads-option)`
(`board.sh --json` carries the squad's `name`). 
On the web board, a squad's **⋯** menu has **Rename…**: a small dialog with one field (the slug as its placeholder; Enter or Save sends it,
an empty field goes back to the slug). A refusal shows as `not sent: <reason>` and the dialog stays open with your text. Once the loop applies
the name, the squad card, the archived row, the chat title and squad switcher, the chat's squad panel and the squad name on Needs-you and
Questions rows show it, with the slug beside it or in its tooltip. A squad without a name looks as before.

## Closing a squad

When a squad is done (or you want to abandon it), press **Close squad** on the board
(**Archive squad** for a squad that is not done), or close it with `/ds-close-squad
<topic>` in the Studio, or from a shell:

```sh
bin/commands/close-squad.sh name:your-app add-login   # remove worktrees, ARCHIVE the squad
```

The board's button writes the loop's close wish itself, so it works while the Studio is
busy or stopped; the squad shows `archiving` on the next refresh. `/ds-close-squad` and the
script write the same wish and return at once.

**Uncommitted edits are named first.** When a Builder's folder (a live one, or one kept after it
was retired) holds uncommitted edits, the board's confirm lists each such unit with its number of
changed files and whether its PR is merged. Untracked files under `.scratch/` and `.lavish/` do not
count, because the archive copies them out. A folder that cannot be checked is listed as "could not
check <unit> for uncommitted edits". The script prints the same lines and archives nothing; add
`--discard` to archive anyway. With nothing to list, both behave as before.

The loop removes exactly this squad's recorded worktrees (Lead + roles + any fanned-out
Builders — tracked in the state file, so a sibling topic with a shared name prefix is
never touched) and **archives** its state + plans to
`state/<project>/archive/`. So the squad leaves the *live* board but stays viewable in
the **Archived** section at the bottom of the board, under the Event log, closed until you
open it and then as you left it (its units, PRs and plan are still there). The squad closed last is at the top, also on
a board that shows several projects.
Removing a worktree stops its worker. Branches and PRs are kept, and a worktree that is
dirty or unpushed is recorded as a leftover at first. `--force`, `--keep-state` and `--purge` are
still accepted and ignored. The squad's lightweight Run is left as-is.

**Leftovers of an archived squad are removed.** The loop retries a leftover every 10 minutes. Once its
squad is archived, the retry removes the folder whatever it holds: uncommitted edits are lost and
nothing is saved. Before each removal the loop sets `refs/ds-leftovers/<folder>` to the folder's HEAD,
so its commits stay in the repo (a detached HEAD's too), and the branch stays. Nothing is removed while
a member of any squad still works in that folder, or while the project or squad is paused. A live
squad's leftover goes when everything in it equals `main`, or when it has no uncommitted or untracked
file and its PR is merged; otherwise it stays under **Leftovers** on the board, with no card. Only
when an archived squad's removal itself fails three times does one card, "Leftover worktree cannot be
removed", say why; the loop keeps trying, and the card goes with the folder.

**A Lead doesn't close its own squad**: closing stays your call. When a squad finishes,
its Lead marks it `done` and **pings you**; you press Close squad on the board (or run
`/ds-close-squad <topic>` in the Studio).

**Chat a finished squad and it is running again.** A chat from the board (or MCP) to the Lead or Thinker of a
`done` squad sets it back to `running` (the board shows it as `thinking`), so it gets what a running squad gets, including a move off an account
that hit its limit. A squad being closed stays as it is, and so does one you paused. The loop sets it `done` again by
itself once nothing is open (no unit, question, message or Tester) and the Lead and Thinker have been idle for
[`reopen_idle_min`](settings.md) minutes (default 60). If the chat leads to a new unit or plan, the squad stays
running and its Lead closes it as above.

## Remove a project

When you no longer work on a project, remove it. Removing **archives**: the project leaves the board, nothing
runs or is ticked for it, its history stays readable under `state/.removed/`, and its label is free again.
It is your command, from a host shell or the board.

```sh
bin/ds remove-project your-app --dry-run    # what blocks it, or what it would stop, move and keep; changes nothing
bin/ds remove-project your-app              # remove it: prints each step, then the archive path
bin/ds remove-project your-app --no-wait    # file the request and return
```

A Treehouse slot the project already returned is the pool's folder, not a blocker; a slot it still leases blocks with `ds worktree rm <path>` (never `git worktree remove`). When the project leased any slot, the dry run and the finished removal name an optional `treehouse destroy <pool> --all` (a dry run; `--yes` removes) for the pool. It is never run for you, and the repo clone stays.

The command takes the project's label and asks for no second confirmation, so run `--dry-run` first. On the
project's board, **Settings → Danger zone** has the button, which names the project (**Remove `<project>`…**). It lists what blocks the removal; with
nothing in the way, **Remove** is enabled once you type the label exactly.

The running loop does the work. With the loop down, the command refuses and changes nothing. While a removal
is open, `ds up` and new squads for that label are refused, and running `ds remove-project <label>` again
joins the open removal.

### What blocks a removal

A removal is refused, with nothing changed, while any of these holds. The refusal and `--dry-run` name each
item with the way to clear it.

| Blocker | How to clear it |
|---|---|
| The project is paused | `bin/ds resume project <label>` |
| A squad that is not `closed` or `gone` (a `done`, `failed` or paused one counts) | [close it](#closing-a-squad) (`bin/ds close-squad <label> <topic>`); a squad with no state file takes `bin/ds want squad <label>/<topic> gone` |
| A worktree folder of the project, other than the Studio's, is still on disk | for an open squad's leftover, the board's leftover **Remove** (its uncommitted edits are lost; commits stay on its branch); else, a closed squad's leftover included, `bin/ds worktree rm <path>` (save what it holds first; `--force` removes a tree with changes). Where the loop has no record of the worktree's repo, check it for unsaved work, then `git -C <path> worktree remove <path>` |
| A member outside the Studio still has a live worker | the command the refusal prints for it |

A squad that never started does not block, and neither do the old member rows of closed squads: both go with
the project. The repo clone does not block either.

### What it does

The project's exposed services are stopped through their stop commands. The Studio's terminals are closed and
its worktree removed, after its changes are saved. Then the board server stops, `state/<label>/` moves to the
archive, and the project's `loop.db` rows are copied into the archive and deleted from `loop.db`. Its settings
are among those rows. A board page you removed the project from ends on **This board has stopped**, with the
archive's location and the command that prints the result once the removal is done.

If a removal stops part-way, the command prints why (the board shows it while its server runs), and another
project, when there is one, gets a "Project removal stopped" card. Fix the cause and run
`bin/ds remove-project <label>` again. Do this even when the folder is already archived, and **finish it
before you run `ds up` with that label**: a failed removal no longer holds `ds up` back, and the old rows may
still be in `loop.db`. A removal that failed after it began deleting rows can leave them in two archive
folders: the first keeps what it copied, and the next run puts what was left in a new one.

### The archive

The archive is `state/.removed/<label>-<YYYY-MM-DD>/`, with `-2`, `-3` and so on when that name is taken. It is
the old `state/<label>/` folder (squad files, plans, notes, journals, pages) plus:

- `loop-rows.db`: the project's `loop.db` rows, in tables of the same names. Its `removed_meta` table records
  the label, the time and the row count of each table.
- `removed.json`: the record, written when the removal finishes: rows per table, the Studio's old and new
  branch names, and where its changes were saved.
- `pages/_studio/leftovers/<worktree>/`: the Studio worktree's saved changes, `changes.patch` (uncommitted
  changes to tracked files) and, when there were any, `untracked.tar`. Its last commit is also kept in the repo
  as `refs/ds-leftovers/<worktree folder name>`.
- Now and then `after-move/` (files written at the old path after the move) or `loop-rows.partial-<n>.db` or
  `loop-rows.stale-<n>.db` (an unfinished or a finished copy that was set aside and redone).

Read `loop-rows.db` with any SQLite tool, for example:

```sh
sqlite3 -readonly state/.removed/your-app-2026-11-26/loop-rows.db ".tables"
sqlite3 -readonly state/.removed/your-app-2026-11-26/loop-rows.db \
  "SELECT datetime(at, 'unixepoch'), squad, kind, payload FROM events ORDER BY at DESC LIMIT 20"
```

### What stays

- The repo clone `repos/<label>` (when `ds up` made one) and the Orca repo registration.
- The Studio's branch, renamed to `<branch>-removed-<YYYY-MM-DD>`.
- Feedback notes and drafts, which stay in `loop.db`.
- The `loop.db` tables that belong to no project, such as the accounts. Two things tied to the project do not
  stay as they were: the health rows of its exposed services go into the archive, and open model or account
  pins that name it are closed, with a copy in the archive.

### Bring a project back

There is no restore command. Run `ds up` again with the URL or selector you used the first time, plus
`--label <label>` when the label is not the repo's name. A project that did not run on the defaults needs its
`--backend` (and `--worktree`) again, else it comes up on `orca`:

```sh
bin/ds up https://github.com/you/your-app
```

This is a new project under the old label, with no old squads, settings or events. A URL reuses the kept
clone. The Studio gets a new branch with the usual name, `ds-<label>-studio`; the old one stays under its
archived name. The archive is for reading: set again any settings you want, and take saved work from the old
branch, ref or patch.

## Updating, and reloading running squads

Update the host checkout with `/ds-update` in the Studio (pull, relink, and do
only what the new commits need: skills changed → workers restart once idle; instructions changed →
workers re-read them, no new session; code only → no worker restarts), or by hand: `git -C
~/.dev-studio pull` (or `fetch && reset --hard origin/<its branch>`); re-run
`bin/host/install.sh` if a command was added/removed. Three things
then propagate differently:

- **Scripts** (`bin/*/*.sh`, the backend adapter) — run their latest version on the
  next call. Nothing to do.
- **Loop code** (`bin/**/*.ts`, the migrations) — the running loop compares its commit with
  the checkout's between ticks and, when the new commits change loop code, exits for systemd (on a
  Mac launchd) to start the new code, or starts it itself where neither runs the loop
  (`bin/loop/core/code-watch.ts`, event `loop_code_changed`). A plain `git pull`
  is enough; the loop restarts itself within about 10 seconds, and a pull of docs or tests alone
  restarts nothing.
- **Instructions** (`roles/*.md`, `conventions/*.md`, `AGENTS.md`) — a running agent
  only picks them up when it **re-reads** the file. Agents self-refresh when their
  `watch.sh` tick prints `INSTRUCTIONS: changed` (a fingerprint of `AGENTS.md`, their own role file and the
  project's rules files, below), so they
  catch up on their own; to apply an update **immediately**, run
  **`/ds-reload`** in the Studio (or `bin/commands/notify-squads.sh <project>`), which
  writes a reload wish on every live member of every open squad, whatever its backend
  (a suspended squad and one not started yet are skipped); the loop delivers each one to its
  owner's inbox. (The board's **Reload instructions** button writes the same wishes itself, and one
  for the Studio, which reloads when it is idle. You do this from the Studio, your
  cockpit.)

**Your own rules for a project.** Put them in `state/<label>/rules/AGENTS.md` (every role) or
`state/<label>/rules/<role>.md` (one role, e.g. `builder.md`) in the dev-studio checkout; both are
optional. They win over the repo's own rules and dev-studio's defaults on the subjects the repo owns
(tickets, findings, PR text, lessons); you and the approved plan still come first
(`conventions/project-rules.md`). New role sessions are told to read them, an edit reaches running
roles on their next watch tick, and a reload names them. A worker on a side host cannot read those
files, so its start line names `bin/role/rules.sh <project> <role> print`, which prints them from main;
neither a watch tick nor a reload there reports an edit, so tell it to run that again.
A file can name repo files to read fresh from origin/main, so you need not paste that into each squad.

**A reload is a message, so the agent must be reachable to see it.** On a loop root the loop's
poke wakes squad members, and the Studio has its **rewake Stop hook** (armed at spawn). On a
squad the loop does not run, an agent started *before* the hook existed in its worktree has
no hook, so a message won't wake it — and a plain `restart-role` does **not** add one (it
only reuses the existing `settings.local.json`). For those, either **close and re-spawn the
squad** (a fresh spawn arms everything) or arm it by hand:
`~/.dev-studio/bin/hooks/arm-rewake.sh <wt> -- <project> <topic>` for a Lead, `-- --worktree` for a
Thinker/Studio. New squads started after an update are fine.

## ds-feedback notes: snags in dev-studio itself

When dev-studio itself gets in a role's way (not the project's code), the role jots a note with
`bin/role/ds-feedback.sh "<what>"`. A first argument that starts with `-`, or a single word such as `list`,
prints the usage and stores nothing. A note reaches nobody at once; you read the notes later:

```sh
bin/ds feedback list                 # --status, --project, --limit, --json
bin/ds feedback dismiss <id>         # bin/ds feedback restore <id> brings it back
bin/ds feedback triage 12,14 --as planned --why "<why>" --squad <topic>
```

`triage` records a verdict on notes you or a review round already handled: `already-fixed`, `project-only`,
`planned` (with `--squad`, the squad that builds it), `fixed` (`--pr <n>` names the PR) or `dismissed`. It
works only on `new` or `planned` notes. When one named note is in another state, nothing is written and the
refusal names that note's state. A triaged note is never drafted.

The board's **Feedback** panel in the header has the same notes, under **Notes**, **To review** and
**Filed**. **Notes** opens on the **Open** filter: `new`, `drafted` and `planned` notes, a planned one with its
squad until you mark it `fixed`. **All** shows the closed ones too, and **Dismissed** only those. The tab's
count and the text board's `FEEDBACK` line count the same open notes. With `feedback on`, the Studio drafts GitHub issues from the notes. Nothing reaches GitHub until
you press **Post** on a draft; you can also **Edit** or **Dismiss** it. A leak check can block a post, and
it needs the host's leak word list. Settings (`feedback`, `feedback_repo`, `feedback_draft_batch`):
[`settings.md`](settings.md#limits-thresholds-the-board-and-loop-use).

## Self-review: a squad that looks back at the week

A self-review round is a squad in investigate mode that reads the past week's facts (`bin/ds review-input`)
and asks you which fixes to do. A dev-studio project's round reviews dev-studio, across every project on the
host; any other project reviews itself, and sends dev-studio findings to ds-feedback.

The dev-studio round asks whether the last work helped, and covers the program, how you use it and the
dev-studio repo, with the open GitHub issues, those posted by other machines apart. When it is also the one
that checks dev-studio (below), it asks where you had to steer and what the tokens bought, and ranks what
saves steering or tokens first: it reads the board chats of every project on the host, your dismissed cards
and the answers that differ from the suggestion. No quote from a
chat goes into an issue, a PR or the repo. When another project checks dev-studio (below), its round reads the
same facts and writes at most five feedback notes, with no dev-studio fix.

It is off by default. Switch **Self-review** on in Settings → Self-review (`self_review`), then start a round
with the **Start a self-review now** button there, `/ds-review` in the Studio, or:

```sh
bin/ds review start <project> [--wait <s>]
```

The loop starts a `self-review-<date>` squad. A new start is refused while a round of the same kind is
undecided (its direction question is not answered): the refusal names that squad, and the button reads
`review open: <squad>`. All dev-studio rounds on the host count as one; a project round counts only in its
own project.

Switch Self-review on in every project you work on, and on one dev-studio project. Run the project
rounds a day before the dev-studio round (for example Monday for the projects, Tuesday for
dev-studio): the dev-studio snags a project round notes with ds-feedback then reach the dev-studio
round the same week.

The squad's Thinker follows [`conventions/self-review.md`](../conventions/self-review.md): it reads the
facts (the files that needed the most `fix` commits in the window and what code reviews found in that
project among them; a kind of finding seen in three or more PRs gets an automatic check), writes a ranked list to
`state/<label>/squads/<topic>-findings.md`, names for each repeated problem the automatic check or shared
part that would end it, and asks one
`direction-review` question: plan the top items in this squad, propose them as separate squads, or
nothing this week. A dev-studio round also marks the feedback notes it read (`ds feedback triage`) and
fixes dev-studio. A project round fixes only its own project and never triages notes.

A dev-studio round also runs Anthropic's prompt-audit and harness-audit, report only, but only when the
facts' **Audit triggers** section says something changed since the last audit: no audit is recorded, a role
or fallback model differs, Anthropic updated one of the two checklists, or 25% or more of the instruction
text changed. What they find goes into the findings as `audit hypothesis` items, below the ones the week's
facts back up. After running them the Thinker records it with `bin/ds review audited <label> --commit <sha>
--findings <path>`. A project round never runs them.

### Which project is dev-studio, and which one checks it

A project is dev-studio when its GitHub repo is the origin of this host's dev-studio checkout, also when
the project's own checkout is behind. A repo that holds `conventions/self-review.md` (a fork) counts too.

One project checks how dev-studio worked on this machine. Settings → Self-review → **Host** tab picks it
(`dev_studio_review`), and the line under the picker says what happens, for example
"shop checks dev-studio on this machine and writes to feedback":

- **Automatic** (`auto`, the default): the dev-studio project while its `self_review` is on, else nobody.
- A project: the dev-studio project proposes fixes; any other writes what it finds to feedback.
- **Nobody** (`off`). A project that no longer exists also reads as nobody, with that reason.

```sh
bin/ds host set local dev_studio_review <auto|off|label>
```

Another machine's dev-studio takes part by sending notes, not chats. There, pick a project that is
not dev-studio under Self-review → **Host**, switch `self_review` on for it and `feedback` on, set up the leak word list, and
press **Post** on each draft: the note arrives here as a GitHub issue. Let only one machine propose the fixes.

### The weekly card

Set `review_time` (`HH:MM`, host clock; default `off`) and `review_days` (default `mon`) in the
Self-review block while the switch is on: the time is a field (Enter saves it), the days are one chip per weekday (press
the days you want, then **Save**). Each shows where its value comes from, and the block shows the next slot. A time set after today's slot waits
for the next allowed day. At the slot the board's Needs-you list gets one card:

- **Self-review due**, with the window, the count of new feedback notes and how many of last round's notes
  are still planned. **Start review** starts the round; **Skip this week** clears the card until the next slot.
- When a round may not start (one is still undecided, for example), the card gives the reason and offers
  only **Skip this week**. For an undecided round, answer its direction question to start this week's review.

The next slot replaces a card you never answered. A project round whose window saw no unit dispatched and
no squad started gets no card; a dev-studio round always does, and so does the project that checks dev-studio. Switching `self_review` off ends an open card.

## Learnings

Squads compound learnings into each **worked project's** `docs/solutions/` using
the existing `ce-compound` skill — the Reviewer captures a non-obvious lesson at
ship time, the Thinker reads prior learnings when planning. Nothing to maintain
here; see `conventions/learnings.md`.

## Which backend to pick

A project runs on one backend: its squads' terminals, and the Studio's, follow the project's
backend, the one its Studio runs on. Use `orca` (Orca with Runs, the default) for real work. The other three are
alternatives a project can start on, and each has a runbook with what its trial recorded.

| Backend | What it is | Worktree tools (first is the default) | The host needs |
|---|---|---|---|
| `orca` | Orca with Runs, tasks and dispatch | `orca` | Orca |
| `orca-lite` | Orca's terminals and worktrees with no Run | `orca` | Orca |
| `tmux` | One tmux server per project, one session per squad | `git`, `treehouse` | `tmux` on `PATH` |
| `herdr` | herdr's pinned release: one workspace per squad | `git`, `treehouse` | its release, installed with `bun bin/backend/herdr.ts install` |

- **The Studio's backend is the project's.** New squads start on the backend the project's Studio runs on
  (default `orca`). A squad takes no other backend: `spawn-squad --backend <name>` and the board's Start
  squad dialog name the Studio's backend or are refused, with the `ds up <project> --backend <name>` line
  that moves the project. The dialog shows `<backend> (the Studio's)` as a line, not a choice.
- **Set or change it.** The first `bin/ds up <url> --backend <name>` sets it; `bin/ds up <project> --backend <name>`
  on a project already up moves the Studio and the project's squads together. It is checked and refused, with the
  reason and the fix, when it does not fit: a `worktree_provider` the backend cannot use, a missing
  binary, or a roster row naming an agent the backend cannot launch (Claude, Codex and Muse have a launch
  line on every backend, so the shipped roster runs anywhere; an agent with none is refused, fallbacks
  included; `docs/backends/agents.md` is what a new agent needs).
  `default_backend` is no setting any more: setting it is refused with that `ds up` line, and a row an old
  project still holds is ignored. A settings import never copies `worktree_provider` to another project.
- **Running squads.** A move touches new squads only, and is refused while any squad is open. Each running
  squad keeps its backend and worktree tool for life. To move a topic, close its squad and start it again.
- **What still needs Orca.** The main host needs Orca only for projects on `orca` or `orca-lite`;
  `bin/host/install.sh` and `ds doctor` check it then. A side host needs no Orca; it starts Claude and Muse, but no Codex (Codex's
  folder-trust step runs on the main host only). The account list is dev-studio's own ([Accounts](#accounts)), so a project
  on another backend needs no Orca account.
- **Worktree tool.** `worktree_provider` is `auto` (the default: Orca's own for `orca` and
  `orca-lite`, `git` for `tmux` and `herdr`), `git`, or `treehouse` (a warm pool of leased worktrees,
  only on `tmux` and `herdr`; the binary comes from `DS_TREEHOUSE_BIN` or `PATH`). A tool the backend
  cannot use is refused at spawn. On a real repo only cold slots were measured and pooled was slower (2026-12-01 run); see
  [backends/trial-treehouse.md](backends/trial-treehouse.md).
- **Which to try next.** The current recommendation is in [backends/trial.md](backends/trial.md)
  ("Recommendation"). At the time of writing it is `tmux`, with `worktree_provider` left at `git`.
  Each backend's runbook is in [orca-lite](backends/trial-orca-lite.md), [tmux](backends/trial-tmux.md)
  and [herdr](backends/trial-herdr.md).

## Add a backend

All terminal access is behind the backend contract (`bin/backend/contract.ts`). To add a backend,
write its adapter and register it in `bin/backend/registry.ts`, as `conventions/backend.md`
describes. A project then starts on it with `ds up <project> --backend <name>`, as above.

## Commands and skills

Convenience slash-commands live in `.claude/commands/` (all `ds-` prefixed to
avoid collisions; installed into `~/.claude/commands/` by `bin/host/install.sh` so
they work in every worktree):

There is no `/ds-remove-project`: these commands are typed in an agent's terminal, mostly the Studio's, and a
removal closes the Studio. Use `bin/ds remove-project` or the board ([Remove a project](#remove-a-project)).

- `/ds-update [<project>]` — bring everything to the latest dev-studio: pull, relink, then (`update-squads.sh <project> --auto`) restart, reload or leave the squads alone, by what the new commits touch (skills / instructions / code). Each project records the commit its squads run (`state/<project>/squads-rev.json`), so a project the shared checkout moved ahead of is refreshed by its next `/ds-update` even when the checkout is current.
- `/ds-board [<project>]` — run `bin/board/board.sh` and show the overview (one project, or all).
- `/ds-review [<project>]` — start a self-review round now ([Self-review](#self-review-a-squad-that-looks-back-at-the-week)).
- `/ds-start-squad <plain topic>` — spawn a squad (derives slug/framing/repo); explicit `--repo`/`--topic` also work.
- `/ds-q` — inside a squad's Lead or Thinker: pop its open questions into a picker and answer them.
- `/ds-roles [set|rm …]` — view or change the per-role agent/model/effort/fallbacks (per-project override).
- `/ds-afk [<project>] [on|off …]` — say you are away, or back ([Say you are away](#say-you-are-away-afk)).
- `/ds-limits [set|rm …]` — view or change the context/usage/token thresholds (per-project override).
- `/ds-accounts [list | disable|enable <agent>:<account|label>]` — list the accounts agents run on (with `state`), or switch one off/on host-wide (`bin/ds account`). No pick uses a disabled account; members running on it switch at their next restart. See `docs/settings.md` (Accounts). The board's Accounts table has a **Free resets** cell per account (`2 · first by 10 Dec` = two resets left, the earliest use-by date; a grant with none left or past its use-by date is not shown or counted; hover for each grant's label, what it refills, use-by date and left/total; `0`, `not reported` for Muse, `?` when unknown), and the text board's account strip adds `free resets <n>`. Click any account row to open it: each grant is listed with what it refills, left/total and use-by date and, when the provider says it is usable now, a **Use** button (it asks first); the opened account also holds its **Enable/Disable** button, and the roles table when it has roles. The closed row shows only the summary and a small marker for a use in the last hour. A grant usable now has a **Use** button: it asks first (a reset cannot be undone), then the loop uses that grant once (`POST /api/account-reset`; a second press waits for the first) and a toast says what happened (`reset used`, `nothing to reset` keeps the grant, `no grant left`, `already used`, `failed`; `skipped` when you pressed **Skip** after the loop had filed its own use); the cell shows `last HH:MM · <outcome>` for an hour (not a `skipped` one while that grant still reads `skipped` in the cell) and the accounts are read again. **A reset is also used automatically before it expires:** 3 hours before its use-by the loop uses a grant that is usable now and has one left, on any account, switched-off ones included (the event feed says so, and the cell shows the same `last HH:MM` line). After `nothing to reset` or a failure it tries again hourly until the use-by; a grant with no use-by date is never used this way. A reset cannot be undone; `reset_auto_use_h` sets the hours, and `0` turns it off (`ds host set local reset_auto_use_h 0`, `docs/settings.md`). **When each reset will be used** is shown per grant, in the cell and in the opened row's **Auto-use** column: `auto-use 10 Dec 20:00`, `skipped`, or `auto-use off` at `0` (nothing for a grant with no use-by date or none left). In the opened row, **Skip** keeps the loop from using that one grant, also a use it has already filed and not yet sent (a call already running finishes), and **Use** still uses a skipped grant; **Auto-use again** undoes it; it takes effect on a paused project too. The text board's account strip adds `auto-use <day HH:MM>` for the account's next planned use. **You are warned first:** a day before that automatic use (`reset_heads_up_h`, `0` = no card) every project that is up shows a Needs-you card `<account>: free reset expires <day HH:MM>`, naming the grant, what it refills and when the loop will use it. **Use now** uses it at once, by the Use button's rules (a toast says what happened, or why it could not); **Skip** stops the automatic use of that grant. While a press is open the account shows its line: `use in progress` while a try runs, and `waiting: <why> · next try HH:MM` when the provider did not answer and the loop will try again; its **Cancel** button ends a waiting press (`cancelled`, never tried again), and a try that is already running finishes first and keeps its outcome. A cancelled loop press is not filed again for an hour. Either one clears the card on every board; **Dismiss** clears only the one you dismissed and changes nothing. If Use now finds nothing to reset, the card does not come back; the loop still tries to use the reset itself in its last hours. An MCP client's `answer` can do the same, and its Use now is recorded as `mcp:<name>`, or refused with the reason when it cannot run. While the account's resets cannot be read, Use now is refused and the card stays. The card also goes by itself once the reset is used, gone, expired, skipped or no longer usable now. The Accounts section has the same switch: an **Enable/Disable** button in each opened row (`POST /api/account`; disabling an agent's last enabled account asks first). The section shows one row per enabled login, tagged `Orca + ds`, `ds only` or `system`, with the `default` chip on dev-studio's default, a warning for a login found in two or more folders and a **folder missing** warning. A disabled account leaves it once no role runs on it (until then: a dimmed row with a `disabled` badge, no top-strip flag), as does a login folder no account uses (`folder only`); the header says how many are hidden. **Manage**, at the top of the section, opens **Settings → Accounts**, which lists every account and `folder only` login with its tag, warnings and the same switch (a `folder only` login is not an account and has none), and adds and moves accounts ([Accounts](#accounts)). The text board lists every account.
- `/ds-mode [<project>] [<mode>]` — view or change a project's ship mode.
- `/ds-reload [<project>]` — reload instructions: yourself in a role terminal (a Lead also writes a reload wish per running child), or all squads from the Studio.
- `/ds-restart [<project>] [--topic …] [--role …]` — restart roles fresh: a whole project and its Studio, one squad, or one role. It runs `bin/ds restart` ([below](#restart-a-project-or-a-squad)). Each restart picks from the top of its role, tier and current phase ladder before stopping anything. With no room, a running member stays put (`WAIT <epoch>`, exit 3); a stopped member waits for the next free pick. Direct `restart-role.sh` placement flags (`--agent`, `--model`, `--effort`, `--account`) force a choice, with an active member override taking priority. `/ds-resume --suspended` restores a suspended squad's conversation.
  An unknown project, squad or role is refused, and a restart wish that cannot be written is named and the command exits non-zero (so do `update-squads.sh` and `/ds-dismiss-fix` for their writes).
- `/ds-suspend <topic>` — suspend a squad: remove its worktrees to free terminal slots, keep state, branches, and conversations.
- `/ds-pause <project|squad|member> <project> [squad] [role] [suffix]` — checkpoint and pause work without removing worktrees.
- `/ds-resume <project|squad|member> <project> [squad] [role] [suffix]` — clear pause intent; the loop starts eligible unfinished roles fresh from journals.
- `/ds-resume --suspended <project> <topic>` — restore a suspended squad and its conversations. A squad that does not exist or is not suspended is refused.
- `/ds-reclaim <project> [--topic …]` — free leaked Orca long-poll slots (settled dispatches) that pile up across restarts.
- Orphaned worktree folders and Orca entities: the board's **Host tidy** card (shown only when something needs you; its first line says why) and `ds observed cleanup --project <label>`, which lists every row. A worktree a squad keeps as a leftover is sized and listed with its squad as `leftover` ("Remove under the squad's Leftovers"); `host_tidy apply` never removes it.
- `/ds-team [--topic …] [--switch … | --reap]` — show a squad's roster, jump to a role's terminal, or clean up stale terminals.
- `/ds-approve-fix …` — start a squad's proposal from a terminal, as an independent squad (the board's **Start…** does it too).
- `/ds-dismiss-fix <project> <topic> <proposal-id> [--why "<text>"]` — dismiss a proposed squad (not now): it leaves the board and the squad's Lead is told (a suspended squad's Lead reads it on resume, as with a start); approving it later still spawns it.
- `/ds-close-squad [<topic>]` — close a squad: remove its worktrees and archive it off the live board (omit the topic to pick from a list).

They are thin wrappers over the `bin/*/*.sh` scripts — the scripts remain the real
entry points. The system *uses* the `orca` CLI and these environment skills:
`ce-brainstorm` / `ce-plan` (Thinker), `ce-work` (Builder), `ce-code-review`
(Reviewer), and `no-mistakes` (ship gate).
