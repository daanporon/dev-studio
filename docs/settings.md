# Settings

Every setting in one place, grouped by where you change it. For each one:
what it does, its default, its allowed values, and how to change it.

Quick map:

| What | Where it lives | Change it with |
|---|---|---|
| Role models (who runs on what) | `conventions/roles.conf` | `/ds-roles`, or board Settings → Roles |
| Thresholds (context, compaction, picker) | `conventions/limits.conf` | `/ds-limits`, or the board's Settings page (one page per group) |
| Ship mode (how work reaches its target) | `conventions/projects.conf` | `/ds-mode` |
| Autonomy (checkpoints vs fire-and-forget) | per squad, at spawn | `/ds-start-squad` options |
| Accounts (whose quota a role spends) | loop.db's account list (usage cached in `state/accounts.tsv`) | `ds account …`, or board Settings → Accounts |
| Host behaviour (board, loop) | environment variables | export them where the loop/board runs |

Per-project overrides of roles, limits, models and ship mode are rows in the loop's
database (`state/loop.db`, table `config`), so they survive `git reset --hard` and
`/ds-update`. The repo defaults are never edited in place. Every change goes through
`bin/loop/settings/settings.ts`: `/ds-roles`, `/ds-limits`, `/ds-mode`, the board's Settings
and `ds config set|rm|reset` all write a row and one `config_history` row (who, when,
old and new value; `ds config history`). The board's Settings and Roles tabs show the last one per override (who, when; "imported <date>" for the migration) with an undo button that files a `config-undo` request and so leaves a history row of its own. See [Project overrides](#project-overrides-the-rows-and-their-backup)
for the backup and how to put one back.

## Roles: which agent and model each role runs on

Default roster: `conventions/roles.conf`. One row per role:

```
name  agent  model  spawn  [effort]  [fallbacks]  [plan]  [return]
```

- `agent` — which agent runs the role (`claude`, `muse`). The agent and its
  model are picked together; see `conventions/models.conf` for the valid pairs.
- `model` — the model alias (`sonnet`, `opus`, `fable`, …). Aliases move with
  the agent's latest; never a version number.
- `spawn` — `always` (started at squad spawn), `ondemand` (the Lead starts it
  later), or `elevate` (never starts a terminal; names the model for a one-shot
  call).
- `effort` — optional reasoning effort (`low`, `medium`, `high`, `xhigh`,
  `max`, and `minimal` on models that offer it — see `conventions/models.conf`;
  `-` or blank = the model's default).
- `fallbacks` — optional ordered `agent:model[:effort],…` list. The picker
  tries the role's own model first, then each fallback in order. `-` = none.
- `plan` — optional: restricts the first step to that observed account plan. `-` = any.
- `return` — optional: `up` moves an idle member started from this row back up to a higher
  rung once it has room (after a limit moved it down), at most once per `fallback_return_min`;
  `stay` keeps it where it is. `-` or omitted inherits: the default row of the same name, then
  the base role's row (`builder-standard` from `builder`), else `stay`. The default roster
  sets `up` on `thinker` and `studio`. `up` is refused on an `elevate` row. On `studio` (resolved from
  its own rows only) `up` moves the Studio back up through `studio_move` (below). A Builder
  whose unit is done or merged is never moved; one stopped to move up keeps its seat under
  `max_builders` until it is placed again. `roles.sh list` shows the resolved value as
  `back up`.

The default roster:

| Role | Agent | Model | Spawn | Effort | Fallbacks |
|---|---|---|---|---|---|
| `lead` | claude | sonnet | always | default | none |
| `thinker` | claude | opus | always | default | none |
| `thinker-deep` | claude | fable | elevate | default | none |
| `studio` | claude | opus | ondemand | medium | claude:opus:medium, claude:sonnet:medium |
| `builder` | claude | opus | ondemand | default | claude:sonnet, muse:muse-spark-1.3 |
| `builder-standard` | claude | sonnet | ondemand | default | claude:opus |
| `builder-standard-babysit` | claude | sonnet | ondemand | default | claude:opus |
| `builder-hard-babysit` | claude | sonnet | ondemand | default | claude:opus |
| `builder-review` | claude | opus | elevate | default | muse:muse-spark-1.3 |
| `builder-review-standard` | claude | sonnet | elevate | medium | muse:muse-spark-1.3 |
| `review-leaf` | claude | sonnet | elevate | default | claude:opus |
| `reviewer` | claude | fable | ondemand | default | claude:opus |
| `tester` | claude | opus | ondemand | default | none |
| `researcher` | claude | fable | ondemand | default | none |

Six rows need one extra line:

- `thinker-deep` is the model the Thinker passes to `ce-plan` for a hard topic.
- `builder-standard` is the model a Builder gets when its unit is tiered
  `standard`, and only in the `ce-pipeline` ship mode (whose review runs on the
  `builder-review-standard` row for a standard unit).
  Everything else uses the `builder` row. See `conventions/plan-shape.md`.
- `builder-review` is what `bin/review/review-unit.sh` runs a `hard` unit's full
  review on; `builder-review-standard` is the cheaper row every delta review
  and every other unit runs on (a unit with no tier counts as `standard`).
  Without a `builder-review-standard` row everything runs on `builder-review`.
- `review-leaf` names the model for the merge, report and validator steps of a
  review (the bookkeeping that collects and formats the reviewers' findings). It
  resolves like the review rows (account, fallbacks, usage limit); when it
  resolves to a Claude model, the review prompt tells ce-code-review to run those
  subagents on it while every reviewer stays on the session's model, and the review
  log line names it after the engine in the same column (`claude:opus leaf=sonnet`). With no row, or a review on Codex
  or Muse, nothing changes.
  A review never starts on a fallback agent whose
  accounts are all disabled or limited, and the cross-model peer runs only on
  an enabled, unlimited account.
- `builder-standard-babysit` and `builder-hard-babysit` are what a Builder
  moves to once its unit's PR is open and it sits idle: the loop restarts it
  fresh in the same worktree, with a prompt naming the unit, branch, PR and
  journal, to take the PR to merge-ready (`bin/loop/reconcilers/phases.ts`).
  Not in `local-only` mode. With no row, it stays on `builder-<tier>` /
  `builder`.

Change it per project (the normal way):

- `/ds-roles` — `bin/commands/roles.sh list [<project>]` shows the effective roster;
  `set <project> <role> <agent> <model> [spawn] [effort] [fallbacks] [plan] [up|stay]` writes that one
  role's row for the project; every role the project has no row for runs the default
  row (U267); `reset <project> <role>` (or `rm`) drops the project's row, so the role
  follows the default again.
- Web board: **Settings** → **Roles** tab (the same row, via `POST /api/roles`). An `always`/`ondemand` row has a **Move back up when there is room** checkbox (column 8: ticked writes `up`, unticked `stay`, "use inherited" writes `-`; absent on `elevate` rows, and `up` on one is a 400; on `studio` its hint says it closes the Studio tab and opens a fresh one from its journal, when idle, following `studio_move`).
  A change applies to the next spawn, not to running roles.

## Limits: thresholds the board and loop use

Defaults: `conventions/limits.conf`, one `key value` per line. Resolution
order for every key: **env var** beats **per-project override**
(the project's `limits.conf` rows) beats **repo default**. `show` marks each
key's source.

### Host keys: set per machine, not per project

A key whose comment in `conventions/limits.conf` starts with `[host]` is about a
machine: `seats`, `builder_host_brake`, `restart_rss_gb`, `agent_mem_max_gb`, the `machine_*` lines,
`host_tidy` and the `cleanup_tmp_*`/`cleanup_trim_globs` thresholds,
`disk_card_free_pct`, `disk_watch_paths`, `tick_alarm_*`, `reset_auto_use_h`, `reset_heads_up_h`, `web_terminal`, `afk_working_hours` and `dev_studio_review` (side-loop-host U25,
KTD16). Its order is **env var on the host that reads it** beats **that host's
override** beats **repo default**. A project's own row of a host key is never
read: an old one stays in place, and a search in the board's Settings shows it as
"now per host, unread". Main is the host `local`; a side host reads its own overrides from the
settings copy main sends it.
`dev_studio_review` is main's alone: a side host has no value of it.

    ds host set <host> <key> <value>    # one host's override (one config_history row)
    ds host rm <host> <key>             # back to the repo default
    ds host show <host> [--json]        # every host key with its value and source

`ds limits set` refuses a host key and names `ds host set`. `ds limits show` shows
main's value with source `env`, `host` or `default`.

On the board, a host key is never on a project's page. Each category that has host
keys (Accounts & model picking, Agents & nudges, Board & machine, Self-review, Host tidy) has a
**Host** tab next to its **Project** tab, at `#settings/host-<slug>`; a host key with
no category is under **Other**. The tab shows one host's keys (main first; a picker
when there are side hosts), each with its source, and saves each one as `ds host set`
does. A search in Settings lists host keys last, read-only, with a link to their tab.
`ds host accept` gives a new side host `seats` (its `--seats`, default 2) and
`builder_host_brake on`; main's brake default stays `off`. Main's brake reads only
main's machine sample and a side host's brake only its own; `max_builders` counts only
Builders on main (side-loop-host U11).

Placement (side-loop-host U11, `bin/loop/capacity/place.ts`): the loop's own pick
starts a Builder, Tester or Researcher on main first. A Builder that main holds (its
`max_builders` slot or main's brake), or a Tester or Researcher while main's sample
crosses a `machine_*_crit` line, goes to the first side host in name order that is
online, not draining or fenced, on main's link version and newest migration, has a
seat free under its own `seats`, and has a fresh sample of its own that hits no crit
line (for a Builder: while that host's brake is on). The host need not have the project
cloned: the start clones it. The choice is written to `members.host` before the start,
and the pick's reason names the host and main's wait. With no host free the Builder
waits on main and the reason lists each host passed over; a Tester or Researcher starts
on main. A Lead, Thinker or Studio never leaves main, a shell start (`ds pick`,
`add-role.sh`) is not placed, and a member with a worktree, or one sent with
`ds request --host`, stays where it is. Asking again with `ds request` after a failed
start drops a host that placement chose, so it is chosen again.

A project with `side_hosts off` is not placed: no host is walked, a held Builder keeps
main's wait (with `side hosts: off for this project` on the line once a host is
accepted), a Tester or Researcher starts on main, and `ds request --host <side host>`
is refused. A member placed or forced there with no worktree yet does not begin there.
One that already has its worktree there carries on and may restart there; **Move to
main** brings it back. Nothing is moved, stopped or removed when the setting changes.

Migration 0064 set
main's brake `on` when any project had it on, `host_tidy apply` when any project had
it, each cleanup glob key to the union of the projects' lists, and
`cleanup_tmp_age_h` to the longest project value when it beats the default.

Two keys KTD16 named stay per project, because they are bound to a project:
`cleanup_on_close` (what closing that project's squads tidies) and
`worktree_provider` (the worktree tool that project's squads use).

| Key | What it does | Default | Allowed | Env override |
|---|---|---|---|---|
| `context_warn` | Context tokens at which the board goes amber; a Builder under this resumes on an account switch | 100000 | non-negative integer | `DS_RESUME_MAX_CTX` |
| `context_compact` | Context tokens at which the board goes red; an idle agent above this gets compacted | 150000 | non-negative integer | `DS_LIMIT_CONTEXT_COMPACT` |
| `context_compact_lead` / `_thinker` / `_builder` / `_studio` | Per-role threshold for the loop's idle compaction; falls back to `context_compact` when unset | 100000 / 120000 / 150000 / 150000 | non-negative integer | `DS_LIMIT_CONTEXT_COMPACT_<ROLE>` |
| `compact_idle_min` | Minutes idle before an agent is compacted. Main sessions cache for one hour: an agent woken within it needs no compaction, one left idle compacts just before its cache expires. Keep it under 60. | 55 | non-negative integer | `DS_LIMIT_COMPACT_IDLE_MIN` |
| `compact_cooldown_min` | Minutes between two compactions of the same agent | 30 | non-negative integer | `DS_LIMIT_COMPACT_COOLDOWN_MIN` |
| `auto_compact_lead` | Auto-compact window (tokens) set at launch for the Lead | 200000 | non-negative integer, or `off` (= the agent's own) | `DS_LIMIT_AUTO_COMPACT_LEAD` |
| `auto_compact_thinker` | Same, for the Thinker | 200000 | same | `DS_LIMIT_AUTO_COMPACT_THINKER` |
| `auto_compact_builder` | Same, for Builders | 200000 | same | `DS_LIMIT_AUTO_COMPACT_BUILDER` |
| `auto_compact_studio` | Same, for the Studio (a `studio` role, not `auto_compact_other`) | 200000 | same | `DS_LIMIT_AUTO_COMPACT_STUDIO` |
| `auto_compact_other` | Same, for every other role | 400000 | same | `DS_LIMIT_AUTO_COMPACT_OTHER` |
| `limit_pct` | Account usage % treated as the limit | 100 | non-negative integer | `DS_SWEEP_LIMIT_PCT` |
| `limit_wait_max` | Minutes: a limited Lead, Thinker or Builder whose limit reset is known and at most this far away is parked until the reset (one `limit_wait` event, a poke after the reset) instead of being switched to another account; a later or unknown reset switches. 0 = always switch | 30 | non-negative integer | `DS_LIMIT_LIMIT_WAIT_MAX` |
| `reset_auto_use_h` | Hours before a free limit reset expires that the loop uses it on its own (a grant with a use-by that is usable now and has one left; after `nothing to reset` or a failure it tries again hourly until the use-by). 0 = never. A [host key](#host-keys-set-per-machine-not-per-project): main's value counts, `ds host set local reset_auto_use_h 0` turns it off | 3 | non-negative integer | `DS_LIMIT_RESET_AUTO_USE_H` |
| `reset_heads_up_h` | Hours before that automatic use (`reset_auto_use_h`) that each project's board shows a Needs-you card for the reset, with **Use now** and **Skip**. 0 = no card; with `reset_auto_use_h` at 0 there is none either. A [host key](#host-keys-set-per-machine-not-per-project) | 24 | non-negative integer | `DS_LIMIT_RESET_HEADS_UP_H` |
| `pick_session_max` | Picker skips an account at or above this session % | 95 | non-negative integer | `DS_PICK_SESSION_MAX` |
| `pick_weekly_max` | Picker skips an account at or above this weekly % (opus/fable models) | 95 | non-negative integer | `DS_PICK_WEEKLY_MAX` |
| `pick_room_pct` | Loop picker: an account has room while its real session % + the load of members placed on it in the last `pick_ttl_s` + the new member's stays under this. Members running longer are already in the real %, so they add nothing | 95 | non-negative integer | `DS_LIMIT_PICK_ROOM_PCT` |
| `pick_load_hard` / `pick_load_standard` | Session % one hard / standard (or untiered) member adds to its account while it counts as newly placed | 20 / 10 | non-negative integer | `DS_LIMIT_PICK_LOAD_HARD` / `DS_LIMIT_PICK_LOAD_STANDARD` |
| `pick_load_lead` / `pick_load_thinker` | Session % one Lead / Thinker adds to its account while it counts as newly placed, whatever its tier (U180). Measured on 2026-11-09/10: the real 5-hour % rose at most 3% on a Max account in a Lead or Thinker's first 10 minutes, so 1 × the Max scale of 4 | 1 / 1 | non-negative integer | `DS_LIMIT_PICK_LOAD_LEAD` / `DS_LIMIT_PICK_LOAD_THINKER` |
| `pick_ttl_s` | Seconds a newly placed member's load counts (a start or a `run-switch`); also how long a limit switch the actuator holds back keeps its first pick before it picks again, and how long a fallback stop holds its reservation (below) | 600 | non-negative integer | `DS_LIMIT_PICK_TTL_S` |
| `fallback_return_min` | Loop: an idle member whose `roles.conf` row resolves `return` to `up` (column 8; the default roster: the Thinker and the Studio), on a fallback rung (any rung below the first of its row, on any agent), is moved to the highest rung above it that has room again; this is the minutes between tries per member (and between the Studio's moves back up, when its `studio` row says `up`). `0` turns it off. In one tick the moves share the room: a member is stopped only when its pick, with the tick's earlier picks and moves counted as load, still lands above its rung, so three Thinkers aiming at room for one stop one. The stop reserves that place until the member is placed or `pick_ttl_s` passes: other picks count it as load, and its own start keeps it while it still fits. A start that lands on another agent or model anyway logs `fallback_missed` with the pick's reason, and the member waits out this window | 15 | non-negative integer | `DS_LIMIT_FALLBACK_RETURN_MIN` |
| `unit_token_x` | Runaway-unit alert: × the median weighted spend of done units of its tier | 3 | non-negative integer | `DS_UNIT_TOKEN_X` |
| `thinker_spend` | Whether the squad's Thinker rules on a unit that spends a lot (keep, pause, operator) before you get a "Unit spending a lot" card. It only rules below `unit_spend_max`. `off` = you get the card at once and `ds spend rule` is refused | on | `on` or `off` | `DS_LIMIT_THINKER_SPEND` |
| `unit_spend_max` | …or this absolute weighted-spend cap, used while fewer than 3 done units of the tier have a figure. At or over it you decide and the squad's Thinker only advises, so those units go straight to you (weights: cache write ×2 or ×1.25, cache read ×0.05 Opus / ×0.1 others, output ×5, input ×1). Replaces `unit_token_max` (cache writes only), which a stored row may keep and nothing reads | 60000000 | non-negative integer | `DS_LIMIT_UNIT_SPEND_MAX` |
| `unit_spend_stop_x` | While a "Unit spending a lot" card (Keep going / Pause it) is unanswered and the unit's weighted spend reaches this × the figure the card was raised at, the loop pauses that Builder, tells the Lead and the squad's Thinkers and raises a "Builder paused for spend" card (Resume / Keep paused). The spend card names that figure. After such a pause or a Pause it, a Builder that runs again gets the next card at 2 × the spend it had then, and the pause at this × that card's figure. 0 turns the pause off | 2 | non-negative integer | `DS_LIMIT_UNIT_SPEND_STOP_X` |
| `max_builders` | Live Builder agents the project runs at once (U145). A Builder start over it (add-role, a restart, a resume after pause, a crash restart) waits for a slot: `add-role.sh` exits 3 `WAIT slot: <project> at max_builders <n>` and leaves the unit planned; the loop leaves the wish open and asks again each tick. A free slot goes to the oldest work first: a dispatched unit before a planned one, then the lower unit id. Live = not paused and its agent runs; a live Builder's own restart (hung restart, run-switch, limit move, phase switch) never waits. The check lives in the account pick (`bin/loop/capacity/pick.ts`, so `bin/ds pick` answers it too); Leads, Thinkers and the other roles are never limited | - (no limit) | positive integer, or `-` | `DS_LIMIT_MAX_BUILDERS` |
| `max_light_builders` | Light lane (adaptive-builder-capacity U3): extra Builder slots on top of `max_builders` that only units marked `Lane: light` on their plan line take. A normal unit starts while live normal Builders < `max_builders` and the live total < `max_builders` + `max_light_builders`; a light unit starts while the live total is under that sum, in a light slot, or in a free normal slot while no normal unit of the project waits. The wait names both lanes: `WAIT slot: <project> normal 6/6, light 2/2`. Needs `max_builders` set; `0` is today's single lane | 0 | non-negative integer | `DS_LIMIT_MAX_LIGHT_BUILDERS` |
| `light_lane_cpu_h` | CPU-hours (the unit's `unit_cpu`) after which a light unit counts as normal: it keeps running, the loop records one `unit_lane_moved` event (unit, CPU-hours, rule), and the project starts no new normal unit while normal Builders are over `max_builders` | 3 | positive number | `DS_LIMIT_LIGHT_LANE_CPU_H` |
| `afk_hours` | `12` | How long `ds afk <project> on` lasts when neither `--for` nor `--until` is given, in whole hours, 1 or more ([Say you are away](USAGE.md#say-you-are-away-afk)). |
| `afk_working_hours` | `off` | A [host key](#host-keys-set-per-machine-not-per-project), read on main only (env `DS_LIMIT_AFK_WORKING_HOURS`, then `ds host set local afk_working_hours …`, then this default): `off`, or `<days>@HH:MM-HH:MM` with no spaces, like `mon-fri@09:00-18:00`. Every project goes AFK by itself at the end of working time, until the next start, on main's clock; the days are written as for `briefing_days`, and the start must be before the end on the same day. A value set while it is not working time counts from the next end; **I'm back** holds until the next end; a spell you set yourself is never shortened ([Say you are away](USAGE.md#say-you-are-away-afk)). A bad value is refused with the reason; a bad env value counts as `off` and `ds afk <project>` says why. A squad role cannot set or remove it. On the board the value is a form (tick box, times, a chip per weekday, **Save hours**), here in Agents & nudges next to `afk_hours` and in the Go AFK popup, where a line above it says a change applies to every project on this host; hours saved in one place show in the other. |
| `plan_self_start` | With `on`, a Thinker's small plan starts without an approval question when it does what you already picked: one to three units, none hard and none that needs a person's approval to merge, a "Risky or can't be undone" line that begins with "nothing", its first approval, and an answer you gave on the board (or through an MCP client) that no earlier plan started on. Not in an `lfg` squad and not while AFK is on. If any of it fails or is unclear, the plan is asked as always. A card under Needs you shows what started, with **OK** and **Stop it** ([Small plans that start by themselves](USAGE.md#small-plans-that-start-by-themselves)). A squad role cannot change it. A settings import skips it unless picked | off | `on` or `off` | none: a squad's own shell could set it |
| `focus_squad` | The project's focus squad (squad-priority U1; one at most). While Builder seats are full, its queued units take the next free seat after urgent units and units that block started work, ahead of older units of other squads, the one with the most open dependents first (`unblock_first`), never over `max_builders`. Per lane it gets at most that lane's seats − 1, so the last normal and the last light seat still go oldest first and a one-seat lane ignores it. Only a live feature squad can be set; a suspended one keeps the key without effect; the loop clears it when the squad closes, finishes or goes. Set with `ds focus <project> [<squad> \| --clear]` or the board; each change logs one `focus_set` event | - | a squad slug, or `-` (none) | `DS_LIMIT_FOCUS_SQUAD` |
| `lead_card_needs_h` | Hours a board card its squad's Lead can handle (a red or old PR, unread Run mail, a failed rebind, …) waits on the squad's row, under **With its Lead**, before it moves to **Needs you**, counted from the card's first raise. `0` = at once. It does not move while the squad is suspended or on hold ([Read the board](USAGE.md#read-the-board)) | 12 | non-negative integer | `DS_LIMIT_LEAD_CARD_NEEDS_H` |
| `flow_stuck_floor_min` | The board's Flow calls a card late when its time in the stage passes the larger of twice the typical time and this many minutes. The typical time is the median over the project's units done in the last 7 days, per tier (standard, hard) once a tier has 5 of them, else for the project | 10 | minutes | `DS_LIMIT_FLOW_STUCK_FLOOR_MIN` |
| `ticket_required` | With `on`, no unit is registered without a ticket (tickets on units): `register-plan` refuses the whole plan, naming each unit line that has neither a leading `[ID]` in its title nor a `Link:` line, and `add-unit` refuses a new unit without `--link` or an `[ID]` slug (`u3-abc-12-fix-the-toast`). Units already registered by `add-unit` stay; a re-registered plan is checked on every line. The Thinker writes or finds each unit's ticket at plan time. A settings import skips it unless picked | off | `on` or `off` | `DS_LIMIT_TICKET_REQUIRED` |
| `ticket_url` | The project tracker's address. When set, a unit whose title starts with `[ID]`, or else ends with a single `[ID]`, gets a link chip labelled with the id, first in its links (a plan `Link:` with the same URL is not shown twice, and it does not count toward the 5-link cap). An id is like `ABC-12`, `12` or `#12`; the `#` is dropped from the address. Set it per project: `ds config set <project> limits.conf ticket_url https://tracker.example/issue/{id}`, or in the board's Settings. A settings import skips it unless picked Also links the project's ticket ids in chat replies, plans and docs ([`USAGE.md`](USAGE.md#tickets-in-linear)): GitHub `#12`, or the `[ID]` keys of its units. | `-` (none) | an http(s) URL holding `{id}`, at most 500 characters, without spaces, quotes or a login; or `-` | `DS_LIMIT_TICKET_URL` |
| `tracker` | The project's issue tracker (tickets on units, [`USAGE.md`](USAGE.md#tickets-in-linear)). With `linear`, before a unit's Builder starts the loop assigns the unit's ticket (its `[ID]`, or a `Link:` naming `/issue/<ID>`) and moves it to started, and it posts one comment per stop (a pause, the cancel, a failed finish). The API key is read from `$DS_LINEAR_KEY_FILE`, else `~/.config/dev-studio/linear-key` (mode 600). A failed call raises one card; the Builder starts anyway. With `none`, no call is made for this. A unit that waits on a ticket (`ext-deps: ABC-12`, [`USAGE.md`](USAGE.md)) reads that ticket with the same key file whatever this says; a bare `ABC-12` is a ticket of this tracker, or of Linear with `none`. A settings import skips it unless picked | none | `none` or `linear` | `DS_LIMIT_TRACKER` |
| `tracker_assignee` | Who the loop assigns a started ticket to, with `tracker linear`: a Linear email, display name or name that matches exactly one user. `-` assigns the API key's own user. A settings import skips it unless picked | `-` (the key's user) | an email or name without spaces; or `-` | `DS_LIMIT_TRACKER_ASSIGNEE` |
| `ticket_watch` | Where the ticket watch reads ([`USAGE.md`](USAGE.md#tickets-in-linear)): space-separated `<provider>:<scope>` entries; the one provider is `linear`, whose scope is comma-separated Linear team keys. "You" is the owner of the Linear API key (`$DS_LINEAR_KEY_FILE`, else `~/.config/dev-studio/linear-key`, mode 600), not `tracker_assignee`, and it works whatever `tracker` says. Every `DS_LOOP_TICKET_S` (600) seconds one read takes the teams of every project together and records each open ticket and who assigned it; three failed reads in a row raise a "Ticket watch failed" card on each watching project, cleared by the next good read. With `assigned` in `ticket_watch_events`, each ticket someone else assigned you that no squad, unit or proposal covers becomes a proposed squad on the project's board ([`USAGE.md`](USAGE.md#tickets-assigned-to-you)). A team that several projects watch is proposed on each of their boards: Dismiss is per board, and a Start on one takes it off the others. With `-` on every project, no read is made and the key is not opened. It replaced the Linear-only watch setting: migration 0076 rewrote each project's teams `PRD` as `linear:PRD`, and an older export's row imports the same way. A settings import skips it unless picked Its team keys also link `PRD-12` in chat replies, plans, docs and unit titles. | `-` (off) | `<provider>:<scope>` entries, space-separated, such as `linear:PRD` or `linear:PRD,OPS`; or `-` | `DS_LIMIT_TICKET_WATCH` |
| `ticket_watch_events` | What the ticket watch hands on, for a project whose `ticket_watch` reads somewhere: `assigned` is the proposal per ticket someone else assigns you (above). `comments` sends new comments on tickets a squad of the project covers to its Thinker (its Lead when it has none), and `mentions` sends a mention of you to the covering squad, or to the project's Studio when no squad takes it; both start from the first read after you set them (nothing older, [`USAGE.md`](USAGE.md#comments-and-mentions)). The board shows one checkbox per value; at least one must stay ticked. A settings import skips it unless picked | `assigned` | comma-separated from `assigned`, `comments`, `mentions` | `DS_LIMIT_TICKET_WATCH_EVENTS` |
| `flow_quiet_min` | A late Flow card reads **stuck** (red) only when its Builder shows no sign of work for this many minutes: not working, no review or checks running, no output, and under 5% CPU. A late card whose Builder is active reads **slow** (amber). A stale card, and a ready PR waiting for its Builder to run `finish-unit` or on the Lead to merge it (`auto_merge` off), are stuck whatever the activity (U279). A ready PR that GitHub holds for approving reviews is neither | 20 | positive integer, minutes | `DS_LIMIT_FLOW_QUIET_MIN` |
| `unblock_first` | With `on`, while Builder seats are full, a queued unit that open units wait on takes the next free seat before an older one nothing waits on (picker-prefers-unblocking-units U1): after urgent units, units that block started work, the focus squad's room and resumed work, the unit with the most open dependents goes first (`planned` or `dispatched` units waiting on it through `deps` and `ext_deps`, the whole chain, each once, not held or superseded, in a live squad). Inside the focus squad it always counts; outside it only while the lane has room (its seats − 1 − its live seats whose unit has open dependents), so the last seat of each lane still goes oldest first and a one-seat lane ignores it. Never over `max_builders`. `slot()`'s wait says `(next: unlocks N)` | on | `on` or `off` | `DS_LIMIT_UNBLOCK_FIRST` |
| `seats` | A host key (side hosts): the Builder seats the host gives main, shared by all projects; `ds host accept --seats` sets it, `ds host set <host> seats N` changes it (U25) | 2 | non-negative integer | — |
| `builder_host_brake` | A host key (U25): with `on`, no new Builder agent starts on that host, in any project, while the latest host sample (the board's machine panel) crosses a `machine_*_crit` line: load, memory, swap or pressure (U4; the same levels the board colours red). The start waits with `WAIT host: <metric> <value> ≥ crit <line>` and is asked again next tick. A missing or stale sample (older than 3 × `DS_LOOP_MACHINE_S`) never brakes; a running Builder, a live Builder replacing its own agent and every other role are never braked The board shows it while it holds (board-shows-host-brake U2): the Builders tile turns red with `host brake`, the queued lane opens with a banner naming the metric, its value, the crit line and key, how many queued units would start without it and this setting, those cards sit under `for the host`, and the text board prints a `BRAKE` line; with the brake off in this project but on in another, the same host sample shows as a muted note, never as holding. | off | `on` or `off` | `DS_LIMIT_BUILDER_HOST_BRAKE` |
| `restart_rss_gb` | An idle agent whose resident memory (RSS, U149) passes this many GB is restarted once it is idle (U153), at most once per 60 minutes per member; a fresh start drops a Codex agent's retained heap. `-` turns it off | - (off) | positive number, or `-` | `DS_LIMIT_RESTART_RSS_GB` |
| `agent_mem_max_gb` | Memory limit for each local agent on a Linux host with systemd: within two machine scans of its start, each agent the loop sees runs in a systemd scope of its own (an Orca terminal's scope gets the limit in place; an agent in a herdr or tmux server's unit moves to a `ds-agent-<project>-<member>-<pid>.scope` bound to that unit) with this `MemoryMax`, 4 GB of swap (at most the limit) and `OOMPolicy=continue`. A process that passes it is killed by the kernel while its agent, the other agents and the server live on, and the loop writes an `agent_mem_oom_kill` event. A change reaches running agents at the next scan. `-` turns it off (running scopes lose their limit). Without systemd, or on macOS, it does nothing | 48 | positive number, or `-` | `DS_LIMIT_AGENT_MEM_MAX_GB` |
| `expected_checks` | Checks a PR must have run before `finish-unit.sh` and the board read it ready; absent or only skipped reads `required:<context>` | - (none) | comma-separated context names, no spaces | `DS_LIMIT_EXPECTED_CHECKS` |
| `auto_merge` | Merge method the loop arms GitHub auto-merge with on a merge-ready unit PR (U166): `off` keeps today's Lead merge poke (KTD17), repeated as `merge_ready_repoke_min` says. Either waits for the Builder's finish of the PR's head (ds-feedback-triage-plan U5), and for every workflow run on the PR's branch that its checks do not list (a dispatched Verify) to end green (feedback-fixes-plan U2). While GitHub holds the PR for approving reviews, auto-merge is armed all the same, and the Lead's poke and the loop's own merge wait for them (`docs/USAGE.md`, "Approvals hold the merge") | `off` | `off`, `squash`, `merge`, `rebase` | `DS_LOOP_AUTO_MERGE` |
| `base_update` | How a Builder brings a moved base into its unit branch (U182): `merge` never rewrites the pushed branch, so it is the default; a rebase needs an operator-approved force-push | `merge` | `merge`, `rebase` | `DS_LIMIT_BASE_UPDATE` |
| `github_budget_share` | Share of the hourly GitHub GraphQL budget (5000 points) the PR observer may spend (U286): the next read waits `max(DS_LOOP_GITHUB_S, cost × 3600 / (share × limit))`, and for GitHub's reset when fewer than two reads' cost remain. Host-wide (one gh user): the smallest share any project sets wins | 0.5 | number above 0, at most 1 | `DS_LIMIT_GITHUB_BUDGET_SHARE` |
| `pr_stale_min` | Minutes a blocked unit PR stays blocked before the loop flags it stale on the board | 0 | non-negative integer | `DS_LIMIT_PR_STALE_MIN` |
| `stale_repoke_min` | Minutes of quiet (no push, Builder idle at its prompt, its worktree under 5% CPU, no check running) after a blocked unit PR's first pr-stale poke before the second comes without a push; `0` = only after a push | 30 |
| `stale_lead_min` | Minutes after a Builder's second pr-stale poke (or after the second's due time, `stale_repoke_min` after the first, when it could not be sent) before a unit PR still not merge-ready is reported to its Lead, once per red stretch | 30 | non-negative integer, `0` = never | `DS_LOOP_STALE_LEAD_MIN` |
| `stale_alert_min` | Minutes after that Lead request before a unit PR still blocked raises one Studio alert for the stretch (U178) | 60 | non-negative integer, `0` = never | `DS_LOOP_STALE_ALERT_MIN` |
| `stale_rearm_h` | Hours a blocker kind (review threads, a conflict, a failing check, changes requested) must have been off a blocked unit PR whose stale ladder already ran before its return runs the ladder once more, a new round: two Builder pokes, the Lead, the card (squads-stuck-after-account-reset U4) | 6 | non-negative integer, `0` = never (one ladder per stretch) | `DS_LOOP_STALE_REARM_H` |
| `empty_turn_min` | Minutes a Builder, Tester or Researcher sits idle after its turn ended on a question typed in its own terminal (last paragraph ends in `?`, or lists numbered or lettered options) before the loop pokes it once to ask its Lead with `orch.sh ask` instead. A second such turn within the hour also files one request to its Lead. Quiet for a reply to the operator's board line, and for a member with an open ask, unread mail, a dialog, a usage limit or a finish record (stall-checks U2) | 3 | non-negative integer, `0` = off | `DS_SWEEP_EMPTY_TURN_MIN` |
| `rest_min` | Minutes every member of a running feature squad sits idle while open units cannot move (a unit waits on a cancelled one, its Builder start failed, its plan lost approval), with no question open and no PR on its way, before the loop pokes the Lead once for that stop. A Lead that turned working after the poke has answered it; one that never wakes is poked again, then a "Squad at rest: Lead did not answer" card is raised. The same idle wait holds back the Lead's "only held work is left" message in a parked squad (there `0` = no extra wait). A member whose agent is gone counts as idle from when the loop first saw its worktree without one | 30 | non-negative integer, `0` = off | `DS_LIMIT_REST_MIN` |
| `prompt_wait_min` | Minutes a Builder that Orca reads `working` may sit at its prompt before the loop nudges it: its transcript has not moved, its worktree is under 5% CPU, no review runs on its unit, the only thing open is a background command (say a wait loop that never ends) and the unit has no open PR. The nudge names the command; the idle ladder follows (a second nudge `stale_min` later, then a report to its Lead), and its Builder gets no quiet poke meanwhile (builder-idle-no-pr-card U1) | 20 | non-negative integer, `0` = off | `DS_SWEEP_PROMPT_WAIT_MIN` |
| `gone_min` | Minutes a member Orca still reads `working` may show no agent process in its worktree before the loop reads it gone and restarts it: every process walk since a time after its last start found none, its transcript has not grown since, it has no finish row of its generation and the loop did not stop it. A failed or split walk proves nothing and keeps the clock; a walk that finds the agent stops it (orca-backend-alternatives U21a) | 3 | non-negative integer | `DS_SWEEP_GONE_MIN` |
| `reviewer_idle_h` | Hours a Reviewer that sent its report may have no mail or operator chat, in or out, before the loop closes it. Only mail and chat since it was asked for count, and a restart does not reset them. A working or paused Reviewer, one with unread mail or an open question, one on an unreachable host and one that never sent a report stay | 12 | non-negative integer, 0 = off | `DS_LIMIT_REVIEWER_IDLE_H` |
| `msg_chase_min` | Minutes a `ds msg` message may stay unread after its poke before the loop pokes the receiver once more, while it is idle (U277); `0` = never | 15 | non-negative integer | `DS_LIMIT_MSG_CHASE_MIN` |
| `notes_cap` | Most notes a role keeps per project in `notes.sh`; every role prints all its notes at start, so a higher cap costs context in every session of that role. Lowering it deletes nothing: a role over the cap just cannot add until it drops one | 20 | whole number 1-100 | `DS_LIMIT_NOTES_CAP` |
| `msg_reply_alert_min` | Minutes a needs-reply message may get no reply before one Studio alert names sender, receiver and subject; the reply clears it (U277); `0` = never | 60 | non-negative integer | `DS_LIMIT_MSG_REPLY_ALERT_MIN` |
| `side_hosts` | Per-project switch for side hosts. With `on` (default) the loop may start this project's Builders, Testers and Researchers on an accepted side host (see Placement above). With `off` its new ones start on main only, and it covers every side host at once. It does not move or stop what already runs there, and files already copied to a host stay. `on\|off` only; set it with `ds limits set <project> side_hosts off` or on the board under Settings → Hosts → Projects. | on | `on` or `off` | `DS_LIMIT_SIDE_HOSTS` |
| `debrief` | Per-project switch for the squad debrief. With `on` (default) closing a squad runs the archive step: the Lead is asked for the final debrief and a `Debrief: <topic>` card follows. With `off` the archive closes the Lead at once with no message and no hold, raises no `Debrief:` card and writes no `No debrief was written` line; a step open when it flips settles skipped with no card; a hand-written debrief (`set-debrief`) is archived as written; the board's done card and status meanings, the Lead's wrap-up text and the morning brief name no debrief. Squads closed while it was off keep none | on | `on` or `off` | `DS_LIMIT_DEBRIEF` |
| `reopen_idle_min` | A `done` squad whose Lead or Thinker you chat (board or MCP) is `running` again; the loop sets it `done` once no unit or question is open, no Tester is up, nothing waits for the Lead or a Thinker and they have all been idle this many minutes (one on this host with no agent left counts from when it was found empty). A new unit or plan ends this: the Lead closes the squad as usual | 60 | non-negative integer | `DS_LIMIT_REOPEN_IDLE_MIN` |
| `archive_debrief_min` | Minutes an archive (`ds want squad … gone`, `/ds-close-squad`, the board's Archive) keeps a live Lead to write the final debrief before the squad closes with the done-time debrief and a line naming the units added after it (debrief-on-archive U1); `0` = no wait | 10 | non-negative integer | `DS_LIMIT_ARCHIVE_DEBRIEF_MIN` |
| `required_wait_min` | Minutes a unit PR waits on `required:<context>` alone (no human gate) with its Builder idle before the Builder gets one poke, and again before its Lead gets one request (U179) | 15 | non-negative integer, `0` = never | `DS_LOOP_REQUIRED_WAIT_MIN` |
| `red_repoke_min` | Minutes after the last pr-news poke before a red unit PR whose failed check ran again and failed again gets one more poke naming the failed lanes (U214). Only while the Builder is idle, at most 2 per head; a new head, a new failing check or more threads are news at once | 15 | non-negative integer, `0` = never | `DS_LOOP_RED_REPOKE_MIN` |
| `merge_ready_repoke_min` | With `auto_merge` off, a merge-ready unit PR gets two Lead pokes and one "Merge-ready PR left open" alert; after that the Lead is poked again every this many minutes while the PR stays open, and the board reads `ready · waiting on the Lead`. None of these come while GitHub holds the PR for approving reviews; the count starts once they are in | 60 | non-negative integer, `0` = never again | `DS_LOOP_MERGE_READY_REPOKE_MIN` |
| `thinker_threads` | Whether a unit PR's answered review threads that a review bot or our own agent opened, and no person wrote in, go to the squad's Thinker to rule on (agree, reject, operator) before the operator's PR question names them (review-thread-gate-routing U3). `off` = every answered thread is the operator's gate at once | on | `on` or `off` | `DS_LIMIT_THINKER_THREADS` |
| `thinker_rule_min` | Minutes the Thinker has to rule on a routed thread, and the Builder to answer a Thinker's reject, before the thread goes on the operator's PR question (a hold thread of our own waits 24 hours instead). Also the minutes it has to rule on a unit's spend before you get the card | 60 | non-negative integer, `0` = at once | `DS_LIMIT_THINKER_RULE_MIN` |
| `compact_mode_lead` | How the loop compacts the Lead | compact | `compact`, `clear`, `off` (`off` = never) | `DS_LIMIT_COMPACT_MODE_LEAD` |
| `compact_mode_thinker` | How the loop compacts the Thinker. `clear` types `/clear` only when nothing is open: no open question it asked, the squad past planning, every `<topic>-*-plan.md` approved, no file of its transcript dir (session and `subagents/`) written within `compact_idle_min`, no unread mail; otherwise it types `/compact`. `compact` turns clearing off. | clear | `compact`, `clear`, `off` | `DS_LIMIT_COMPACT_MODE_THINKER` |
| `compact_mode_studio` | How the loop compacts the Studio: `compact` types `/compact` into the Studio's own terminal when it is idle and its input line is empty (see below) | compact | `compact`, `off` (`off` = only the `studio.ctx` card) | `DS_LIMIT_COMPACT_MODE_STUDIO` |
| `studio_move` | What the loop does when the Studio's account is limited: `auto` moves it to the account the picker chooses for the `studio` role (its own tab closed and a fresh one started there from studio.md and its journal), only while it sits idle with an empty prompt; `ask` shows a card whose "move it" answer does the same; `off` only shows the card with the command to run. No adopted Studio terminal or no account with room always gives the card. It also rules the move back up of a Studio whose `studio` row says `up` (`auto` moves, `ask` cards first, `off` never) | auto | `auto`, `ask`, `off` | `DS_LIMIT_STUDIO_MOVE` |
| `compact_mode_builder` | How the loop compacts Builders | compact | `compact`, `clear`, `off` | `DS_LIMIT_COMPACT_MODE_BUILDER` |

The Studio's compaction (U263) types `/compact` only into the Studio terminal the loop adopted
(never by worktree: the Studio's worktree also holds the `ds-loop` panes and a shell), at most once
per `compact_cooldown_min`, when its context is at `context_compact_studio` and it is ready: no
output on that terminal and no transcript write for `compact_idle_min`, an empty input line, no
unread mail, no request waiting for the Studio and no open question it asked. The check runs again
right before the text is typed. A busy Studio is left alone. When it is idle but something else
blocks the compaction (text on the input line, unread mail, a waiting request, an open question), the
`studio.ctx` card appears after `DS_LOOP_STUDIO_COMPACT_HOLD_S` seconds (600) and names the reason.
With `compact_mode_studio off`, or when the loop holds no Studio terminal, the Studio gets only the
card, once it is idle. The card clears once the context drops.

A Studio out of credits (U264) is moved per `studio_move` through the one terminal the loop adopted,
under the same ready check, which runs again right before anything is closed. The exception is a Studio sitting on Claude's own limit menu ("What do you want to do?"): nothing is typed into that menu and the move opens a fresh terminal briefed from the journal, so it moves at once, without waiting for an idle prompt. The loop closes that
tab only (never the worktree's other panes), starts the Studio in the same worktree on the pick
(`studio-start`, with the auto-compact window and the Studio's skill overrides), tells it to read its
journal briefing, and records the new terminal; the move stays in the Event log under Crew
(`studio_moved`). A Run the old tab coordinated is bound again from a fresh `ds-loop` pane, and the rewake
hook lives in the worktree, so the new tab keeps it. While the Studio is busy nothing happens; when
it stays not ready (text on the input line, unread mail, a waiting request) for
`DS_LOOP_STUDIO_MOVE_HOLD_S` seconds (600) the `studio.limit` card says why and gives the command to
run. One move at a time: the next waits `DS_LOOP_STUDIO_MOVE_SETTLE_S` (300) after the last try. A
start that fails after the close leaves a `studio.move` card with the command to start it by hand. A
replay of a start that may still be running (a crash, or the background call timing out) records the
new Studio tab it finds instead of starting another, or waits `DS_LOOP_STUDIO_MOVE_START_S` (300)
first. A Studio off Orca (`studio_backend`) starts through its backend instead, and its move waits up to
`DS_LOOP_STUDIO_PROMPT_S` (60) for Claude's prompt on the new terminal, closing it and leaving the same card
when it never shows (`conventions/backend.md`, project-start U52a). With `ask`, only answering the card with its suggestion "move it" approves the move; Dismiss
or any other answer (for instance after restarting it yourself) only clears the card.

A Studio whose `studio` row says `up` (column 8, configurable-role-elevation U3) is also moved back
up: while it is not limited, runs on a lower rung of its ladder (by agent, model and account plan;
rungs that differ only in effort count as the first) and the picker has room on a higher one, the
same move runs with `why: back-up` (in `studio_moved`). `auto` moves it once it is ready, with no
time limit and no held card; `ask` first shows its own "Studio can move back up" card (subject
`studio.up`) whose "move it" answer approves it; `off` never moves it. At most one move back up per
`fallback_return_min` (0 = never). The card and its approval clear once the move is no longer owed,
and a limited Studio takes the limit move instead.

A red unit PR is one stretch from the read that blocks it until it is ready, merged,
closed or waits on a `required:<context>` alone; GitHub reshuffling its reasons on one
head does not start a new one (U178). In a stretch the Builder gets two pr-stale pokes (the second after a push, or after `stale_repoke_min` of quiet),
plus one per new session (placed or cleared after its last poke about the PR); pr-news
only for a new head, a blocking reason the stretch has not sent yet, or a draft whose CI
turned green (once per head: "mark it ready if the reviews cover this head"); the Lead one
request `stale_lead_min` after the second poke (or after its due time when the loop could not
send it: a limited, paused or busy Builder, a draft in its prompt); and the Studio one alert
`stale_alert_min` after that. Once that ladder is spent (the Lead's request went out, or the
Builder's two pokes did), a blocker kind (review threads, a conflict, a failing check, changes
requested) the PR has not had for `stale_rearm_h` hours starts it once more, a new round, with
the same steps and timers; the first record of a PR's kinds starts nothing
(squads-stuck-after-account-reset U4).

A unit PR that waits on `required:<context>` alone waits on a context nobody has posted,
often the Builder's own ship receipt (U179). When none of those contexts is a human gate
(those go through the PR-question path), the wait is `required_wait_min` old and the
Builder has been idle that long, the Builder gets one poke: post it if its ship step
does, else ask the Lead. `required_wait_min` later, still waiting on the same contexts,
the Lead gets one request. A new head or other missing contexts start over; a working
Builder and a `local-only` squad get nothing.

Change it:

Review thresholds apply when a Builder runs `bin/review/review-unit.sh`:

| Key | Default | Values and effect |
|---|---|---|
| `review_block_severity` | `P1` | `P0`, `P1`, `P2`, `P3`; findings at or above this severity block |
| `review_block_severity_risky` | `P2` | Same values; threshold for a finding on a matching risky path |
| `review_risk_paths` | `-` | Comma-separated shell globs on repo-relative file paths; `-` means none. A delta re-review touching one runs full |
| `herdr_sound` | `on` | `on`, `off`; per project, on the Notifications page. `off` = the herdr attach command `ds up` and `ds team` print starts with `HERDR_DISABLE_SOUND=1`, so that client plays no sound; it applies the next time you attach with the printed command. The board's own desktop-notification switch (Off / Silent / On) is kept in the browser, and Orca's sound switch is in Orca → Settings → Notifications |
| `feedback` | `off` | `off`, `on`; `on` = the Studio drafts GitHub issues from the project's ds-feedback notes; you post each draft yourself |
| `feedback_repo` | `-` | `owner/name` of the repo the issues are filed in; `-` = the dev-studio checkout's origin. Set with `ds config` or the environment only |
| `feedback_draft_batch` | `20` | 1-100: notes the drafter reads per pass |
| `self_review` | `off` | `off`, `on`; `on` = the project can start [self-review rounds](USAGE.md#self-review-a-squad-that-looks-back-at-the-week) |
| `dev_studio_review` | `auto` | host key, main only: `auto`, `off` or a project label; which project's self-review [checks how dev-studio worked](USAGE.md#which-project-is-dev-studio-and-which-one-checks-it) on this machine. `auto` = the dev-studio project while its `self_review` is on, else nobody |
| `review_time` | `off` | `HH:MM` (24h, host clock) the [weekly Self-review card](USAGE.md#the-weekly-card) is raised while `self_review` is on; `off` = no card |
| `review_days` | `mon` | Days it is raised: `daily`, `mon-fri`, or a comma list/ranges (`mon,wed,fri`, `mon-wed,fri`). The board shows one chip per weekday (at least one pressed) and saves `daily`, `mon-fri` or a comma list |
| `briefing_time` | `off` | `HH:MM` (24h, host clock) the Studio's morning brief is sent; `off` = no brief |
| `briefing_days` | `mon-fri` | Days it is sent: `daily`, `mon-fri`, or a comma list/ranges (`mon,wed,fri`, `mon-wed,fri`). The board shows it like `review_days` |
| `briefing_merges_lag_min` | `15` | Minutes (0-120) the repo's merge record may end before the brief closes and still count as `complete up to HH:MM`; further back it is `partial` (counts still shown). The next brief carries the unread minutes over |
| `watch_folders` | `-` | Repo folders whose changes merged by others the morning brief reports ([`USAGE.md`](USAGE.md#watched-folders)): comma-separated paths (`contracts,packages/core`), `!folder` leaves one out, `-` = off. A path outside the repo, a wildcard or a list of exclusions only is refused. It follows `briefing_time` and `briefing_days`; a project's own setting, so a settings copy or import skips it unless picked |
| `review_delta_wide_lines` | `400` | A delta re-review with more non-test executable changed lines than this runs wide: the full reviewer set at full depth (`depth:full`) on the delta's scope, not the whole branch (legacy `review_delta_full_lines` still read when unset) |
| `review_unit_max` | `6` | After this many runs that reviewed something (full, delta, wide delta) in a unit's worktree, a narrow delta that touches no `review_risk_paths` is not reviewed: the receipt is re-stamped and the log line is `budget`. A run that left no receipt does not count, and the call after it is reviewed. Full, wide, risk-path, `--full` and `--retry` runs still happen; `0` means no budget |
| `review_skip_lenses` | `-` | Comma-separated reviewer lenses the project drops (`security`, `learnings`, …); never `correctness`; `-` means none |
| `host_tidy` | `report` | `report`: the loop only keeps the Host tidy card. `apply` (exactly that word): it also removes, one at a time per project, each row the card calls removable, after reading it again (processes are stopped, Claude temp dirs and glob files removed, helper checkouts and orphaned worktrees removed without force, their branches kept). A paused or refused project gets no removal. Each removal writes one `cleanup_removed`, `cleanup_stopped` or `cleanup_failed` event. The card is in Needs-you only when something needs the operator (a refusal or failed backend list, an invalid glob, a removable row while not `apply`, a failed removal under `apply`) and starts with `Needs you:`; `ds observed cleanup --project <label>` lists every row at any time |
| `cleanup_tmp_globs` | `-` | Comma- or space-separated absolute globs of host temp files the loop may clear: wildcard in the last path segment only, at least 3 literal characters there, and a parent that is not `/`, the home dir, the dev-studio root, the state dir, a workspaces dir or a repo clone. An invalid glob matches nothing. `-` means none. Read whole (`limitLine`), unlike other keys |
| `cleanup_trim_globs` | `-` | Cache folders the loop keeps but trims inside: the same glob rules as `cleanup_tmp_globs` (an invalid one is listed on the Host tidy card and trims nothing). Each matched folder stays; only the entries directly inside it are judged (one class `f` row per glob). With `host_tidy apply`, a file older than `cleanup_tmp_age_h`, of this uid and open in no process is unlinked (a symlink's target stays) and a folder inside goes only when nothing in it is newer, in capped passes. A glob may also sit in `cleanup_tmp_globs`: that one removes whole old folders, this one trims the live one. `-` means none. Read whole (`limitLine`) |
| `cleanup_tmp_age_h` | `48` | Hours a match must be untouched before it is cleared; non-negative integer, else 48 |
| `cleanup_on_close` | `-` | Command run in a member's worktree before the loop removes it (read whole, e.g. `docker compose down -v`). A ` #` starts a comment, so point it at a script when the command needs one. `-` means none |
| `disk_card_free_pct` | `20` | A Studio card `Disk <path> low: <free> free (<pct>%)` opens when a disk's free share drops below this percent and names up to 8 consumers (Docker build cache, images and volumes, the Host tidy rows, `disk_watch_paths`; a project's leftover worktrees are one line, `Leftover worktrees (<project>, <n>): <size>`) and ends the list with `Not named above: <size> of <used> used` (used minus every consumer's size, 0 when they sum past it). It clears once free space is above the value plus 5 points. `0` = off. The card deletes nothing. |
| `tick_alarm_ms` | `6000` | A Studio card `Loop ticks slow: <avg> s` opens when the average tick time of each of the last `tick_alarm_windows` `tick_slow` events is over this many ms; it names the three slowest steps and how long ticks have been slow. It clears once the newest event is at or under the limit, or when no `tick_slow` event came for twice `DS_LOOP_SLOW_EVERY_S` (600 s). `0` = off. |
| `tick_alarm_windows` | `3` | How many `tick_slow` events in a row must be over `tick_alarm_ms` (1 to 20). |
| `link_listen` | `auto` | Host-level (side-loop-host U2; any project's `on` wins over another's `off`, the env var over both): when main's link server for side hosts runs. `auto`: while a host is pending or accepted (`ds host list`); `on`: always, so a first `ds join` can reach main; `off`: never. It binds loopback and the tailnet address only. |
| `board_https` | `off` | Host-level (any project's `tailscale` wins over another's `off`, the env var `DS_LIMIT_BOARD_HTTPS` over both): `off` serves the web board over plain HTTP; `tailscale` has the loop fetch this machine's certificate with `tailscale cert` into `state/loop/tls/` (renewed when under 30 days are left) and restart each board to serve `https://<MagicDNS name>:<port>/` on the tailnet IP, while `http://127.0.0.1:<port>/` stays plain HTTP. It needs HTTPS Certificates on in the Tailscale admin console and `sudo tailscale set --operator=$USER` on the host; when the fetch fails the boards stay on HTTP and one Studio card names both fixes (`docs/USAGE.md`, "HTTPS and notifications"). Changing it restarts the boards. |
| `web_terminal` | `off` | Host-level, read on this machine only (env `DS_LIMIT_WEB_TERMINAL`, then `ds host set`, then this default; a project's row is never read): `tailscale` puts **Terminal** in the board's header, a login shell on this machine for your own untagged, unshared tailnet devices, never from the machine itself ([Read the board](USAGE.md#read-the-board), "Terminal"). Turned on only from a shell, `bin/ds host set local web_terminal tailscale`: the board's Settings → Board & machine, Host tab, and its requests can set it `off` or reset it, never on. Every board checks it every 15 s, and `off` closes open terminals and ends the session. |
| `link_port` | `7790` | Host-level (the first project that sets it, else this default): the port side hosts dial (`ws://<main>:<port>/link`). Fixed: the loop never moves it to another port. |
| `host_grace_min` | `15` | Host-level (the default row only): minutes a side host's link to main may stay down before the side loop pushes each Builder branch that is ahead and closes its own workers (`bin/loop/reconcilers/side-fence.ts`); main requeues their units 60 s after its own count of the same grace. |
| `disk_watch_paths` | `-` | Host-level, summed: the paths of the default row and of every project the loop ticks (a `zz…` test project's row is not read) are all sized, once each; the env value `DS_LIMIT_DISK_WATCH_PATHS` wins alone. Comma- or space-separated absolute paths (a leading `~/` is the home; no `..`, no wildcard) the disk card sizes with `du -sk`, e.g. `~/.bun/install/cache,~/.claude/projects`. Set it through an import like `cleanup_tmp_globs`. While it is unset, the disk card says to set it to size big caches. |

`cleanup_tmp_globs`, `cleanup_trim_globs`, `cleanup_on_close` and `disk_watch_paths` hold spaces, slashes and `*`, which `limits.sh set` and `ds config set` refuse today: set them through an import, `ds config export --project <project> > f`, add the line under `#== limits.conf` in `f`, then `ds config import --project <project> f`.

For example, `/ds-limits <project> review_risk_paths contracts/*.sol,src/auth/*`
uses the risky threshold for those files. Globs match the whole path; `*` also
matches `/`. Invalid severities and empty or whitespace-separated path lists
refuse before review starts. A finding with no severity or one outside P0–P3
always blocks.

A PR gets one full review, then deltas. The line count is the review skill's
non-test executable lines when it can count them, else added plus removed lines
outside test paths. A skipped lens leaves a delta's reviewer list, and a full
review asks the skill not to select it, unless the unit touches a
`review_risk_paths` file. If the report still lists a skipped lens, the run warns
and still writes its receipt. Every run appends
`<epoch> <sha> <full|delta|delta-wide|carried|budget|retry> <reason> <lenses> <engine:model>` to
`.git/ds-review-log`. A `budget` line is a narrow delta that was not reviewed
(`review_unit_max`).

A completed review writes `blocking-findings.json` and `noted-findings.json`
beside its report and prints their counts and paths. Builders fix the blocking
findings and put noted titles and file:line under **Review notes (not fixed)** in
the PR description, without another fix round (a repo whose rules forbid deferring
a finding has them settled its way, `conventions/project-rules.md`). At the defaults, an ordinary P2
bug can remain unfixed; its note keeps it visible. The receipt still counts all
actionable findings and retains its existing format.

- `/ds-limits` — `bin/commands/limits.sh show [<project>]` lists every key with its
  value and source; `set <project> <key> <value>` writes the project's row;
  `rm <project> <key>` drops back to the default.
- Web board: **Settings** → the setting's group page (the same row, via `POST /api/limits`).
  Applies on the next loop minute.

## Skills and MCP servers: what each role's session loads

`conventions/skills.conf` holds `<role> <pattern> <level>` rows; the board's Settings → Skills tab edits them per
project (`config` rows, file `skills.conf`). Skill rows set `skillOverrides`; `hook:<name>` rows (level `on` or `off`)
gate start hooks; **`mcp:<server>` rows (level `on` or `off`, globs as for skills) set which MCP servers a session
loads** (U283). Servers: `linear-server` (a user server in `~/.claude.json`), `claude-docs` (the claude.ai connector
"claude.ai Claude Docs"), `context-mode` (plugin server, on for every role but `review`: a `required` row),
`easel` (plugin) and `claude-artifacts` (built into Claude Code, loaded by interactive sessions; off by default for
every role and the Studio, probed on Claude Code 2.1.341). Shipped: all off except context-mode; `thinker` and
`studio` keep Linear. A project turns one on for a role with a row such as `lead mcp:linear-server on` or
`thinker mcp:claude-artifacts on`, or in the Skills tab's "MCP servers" group, which takes effect at that
role's next start.

**`plugin:<plugin id>` rows (level `on` or `off`) turn a whole plugin off** for a role's sessions (review-unit-no-receipt
U1): the id as `enabledPlugins` keys it (`<name>@<marketplace>`, no glob), and an `off` puts
`enabledPlugins: {"<id>": false}` in the one `--settings`, which drops the plugin's skills, hooks and MCP server
together. Only a plugin a row names is set, and only `plugin:` rows set it: a role's blanket `*  off` reaches no plugin. Shipped:
`review plugin:context-mode@context-mode off required`, because the plugin's output stubs hid the review's own run
folder from the reviewer; every other role keeps context-mode. Probed on Claude Code 2.1.327: the review session's
init lists no context-mode server, plugin or `ctx_*` tool, and a long command output has no stub. Claude Code itself
still saves a tool output over about 30 KB to a file and shows a 2 KB preview with the file's path, which the
reviewer reads with Read.

How it reaches a session: `ds skills resolve <project> <role> --all` (or `--wt <worktree>`) prints `{skillOverrides,
mcp, deniedMcpServers, plugins, enabledPlugins}`; `bin/backend/orca.ts` (`compactSettings`: role start, resume,
Studio start) and `bin/review/review-unit.ts` (`reviewSettings`, role `review`) put `deniedMcpServers` and
`enabledPlugins` into the one `--settings` JSON. Probed on Claude Code 2.1.326: `deniedMcpServers: [{"serverName":
"<name>"}]` stops a user, a plugin (`plugin:<plugin>:<server>`) and a connector server and keeps the rest;
`--strict-mcp-config`, `ENABLE_CLAUDEAI_MCP_SERVERS=false` and `enabledPlugins` are coarser and are not used for a
server alone. A failing resolve starts the session with every server (one logged line); nothing in `.claude.json` or
any config file is changed, and your own sessions outside the loop are unaffected. `tests/loop/mcp-per-role.test.ts`,
`tests/loop/skills.test.ts`, `tests/orca-adapter.sh`, `tests/review-unit.sh`, `tests/board-serve.sh`.

## Ship mode: how finished work reaches its target

What it does: picks the delivery pipeline each Builder runs for its unit.
Default: `ce-pipeline`. Allowed: `ce-pipeline`, `no-mistakes`, `direct-PR`,
`local-only` (see `conventions/ship-modes.md` for what each runs).

Resolution order (first match wins):

1. Operator override: the project's `ship-mode` row (`ds config get <label> ship-mode mode`).
2. Committed default: a line in `conventions/projects.conf`:
   `<repo-selector> <mode>` (first field = the project label, or a string in
   its repo selector).
3. Fallback: `ce-pipeline`.

Change it: `/ds-mode <project>` shows the current mode and where it comes
from; `/ds-mode <project> <mode>` sets the override; `/ds-mode <project>
default` clears it. Applies to each squad's next ship — no restart needed.

## Project overrides: the rows and their backup

Until the settings cut-over (U256) a project's overrides were files, `state/<label>/limits.conf`,
`roles.conf`, `models.conf` and `ship-mode`, read on every loop tick. The first loop tick on the new
code (or `bin/loop/db/migrate-host.ts`, or the first `ds limits|roles|ship-mode|config` write) moves them,
once: each file's lines become the project's rows, with one `config_history` row by `migration`; the
file is renamed `<file>.imported-<date>` (kept, never deleted); `state/<label>/settings.export` is
written; and the state root gets the mark `state/.settings-migrated`, written last, so a crash part way
is finished by the next run with the same rows and no second history row.

After that the rows are the only copy:

- `state/<label>/settings.export` is a backup of the project's rows, one `#== <file>` section per file
  in conf syntax, rewritten on every change. Nothing reads it.
- A settings file that appears again in `state/<label>/` (an old script, a restored backup, a hand edit)
  is not read and changes nothing; the Studio gets one `<label>: <file> is not read` alert per file
  version, which clears when the file goes.
- `ds config import --project <label> <path> [--file <file>]` is the only way back in: a
  `settings.export` (every section; a file it lacks loses its rows) or one file, named by `--file` or
  by its own name (`limits.conf`, `limits.conf.imported-2026-11-17`, …). The file's rows become
  exactly the text's, unchecked, each change one history row by `ds config import`.
- `ds config export --project <label>` prints the same rows as the backup (skills rules included) with a
  first line `#! ds-settings 1 from=<label> rev=<short commit> at=<iso>`, the file header that marks a
  transfer file; the backup itself has no header. An older export without the header or the `skills.conf`
  section still reads.
- `ds config import --project <label> <path> --dry-run` prints the rows the restore would change and writes nothing.
- `ds config copy <from> <to>` is the checked copy (not a restore): `<from>` is a project on this host or an
  export file from another host. It prints one line per row (`[x]` picked, action `add|change|same|remove|skip`,
  file, key, current → new, why) and writes nothing; `--apply` writes the picked rows, each with a history row
  by `import:<from>`. Unknown keys (`hooks_ts`) and rows the target refuses are skipped with their reason;
  project-specific keys (`ticket_url`, `ticket_required`, `tracker`, `tracker_assignee`, `ticket_watch`, `ticket_watch_events`, `plan_self_start`, `watch_folders`, `worktree_provider`, `auto_merge`, `expected_checks`, `focus_squad`, `review_risk_paths`,
  `cleanup_tmp_globs`, `cleanup_trim_globs`, `cleanup_on_close`, `disk_watch_paths`, `ship-mode`) are not picked unless named with `--include <key>`.
  `--only <file>` limits it to a file, `--skip <key>` unpicks a key, `--replace` also drops target rows the
  source lacks, `--json` prints the plan as JSON. The three options may repeat or take a comma list.
- `ds config prune <project>` lists the project's rows whose key this dev-studio doesn't know and, with
  `--apply`, drops them (one history row each).

### Copy settings with the board's Import and Export

The Settings page's menu has **Export** and **Import** (settings-export-import U3). Its search box (in the menu; in the page header under 900px) finds General settings from every group by key, meaning, group, value or env var name, and sections by name. A name with a dash or underscore matches as written. The word clears when you switch sections.
Esc or ✕ clears it; nothing is written or stored, and Save still saves edits the search hides.

- **Export** downloads `<project>-settings.txt` (`GET /api/settings-export?project=`): the export text with a
  first line `#! ds-settings 1 from=<label> rev=<commit> at=<time>` and the `skills.conf` rows.
- **Import** writes to **this project**, which the pane names. It has three sources: another project on this host,
  a file, or pasted text. **Preview** (`POST
  /api/settings-import/preview {project, text|from}`) shows one row per setting: action (`add`, `change`,
  `same`, `skip`), file, key, now → new, and why. Each row has a tick box, and a tap anywhere on the row ticks it. Settings that fit one project only
  (`ticket_url`, `ticket_required`, `tracker`, `tracker_assignee`, `ticket_watch`, `ticket_watch_events`, `plan_self_start`, `watch_folders`, `worktree_provider`, `auto_merge`, `expected_checks`, `focus_squad`, `review_risk_paths`, ship mode) start unticked and can be
  ticked; a key this dev-studio doesn't know, a value it would refuse, and the shell-only keys
  (`cleanup_on_close`, `cleanup_tmp_globs`, `cleanup_trim_globs`, `disk_watch_paths`, shown `shell only`) are greyed and can't be ticked.
- **Apply** (`POST /api/settings-import {project, text|from, picks: [{file, key, expect}]}`) files one
  `settings-import` request; the loop writes only the picked rows, each one `config_history` row by
  `board` (so the settings group pages and the Roles tab can undo them one by one), and answers with what it `written`,
  `skipped` and found `stale` (a row that changed after the preview). The dialog shows the three counts and
  the group pages and the Roles tab read their rows again.

## Autonomy: checkpoints vs fire-and-forget

What it does: decides whether a squad stops for your nod or decides on its own
and logs each assumption for after-the-fact review. Default: `checkpoints`. Allowed:
`checkpoints`, `lfg`. The checkpoints are plan approval, the loop's PR questions,
the merge (by [`auto_merge`](#limits-thresholds-the-board-and-loop-use)) and the
"Never decide alone" calls.

Set it per squad at spawn: `/ds-start-squad` (`--autonomy checkpoints|lfg`;
"fire and forget" maps to `lfg`). It is recorded in the squad state file and
shown on the board. `lfg` skips plan approval; the loop's PR questions and the
"Never decide alone" list in `conventions/escalation.md` (closing squads, force-push,
scope/cost/secrets, merging or closing a PR) still apply. A merge-ready unit PR merges
as [`auto_merge`](#limits-thresholds-the-board-and-loop-use) says: the loop arms or runs
the merge, or with `off` it asks the Lead to, once the unit's Builder finished the PR's head with no work sent to it
since (`finish-unit.sh`). See `conventions/autonomy.md`.

## Accounts: whose quota a role spends

dev-studio keeps one account list for the whole host, for every agent, in loop.db. List it with
`bin/ds account`. Add a login with `ds account add <name> [--agent codex]`, or with **Add account** on the
board's Settings → Accounts tab; `--dir <folder>` adds a folder that is already logged in
([USAGE](USAGE.md#accounts), which also warns against removing accounts in Orca).

- Usage and limits are cached in `state/accounts.tsv`, rewritten by
  `bin/lib/accounts-refresh.sh` (the loop refreshes the same account data).
- The picker (`bin/ds pick`, called by spawn and add-role) tries the
  role's own model first, then its fallback models in order. For each, it
  tries every account of that agent, the one that resets soonest with room first, and skips
  one at/above `pick_session_max` / `pick_weekly_max` or still limited.
  Unknown usage is eligible. An agent with no managed account runs on its
  default login. When nothing is free, the work waits for the earliest reset.
- The picker also skips an account you disabled (below). Its `why` (`bin/ds pick ... --json`)
  names it, e.g. `fill_first; acct-a disabled`.

No setting to change here day to day: add accounts with `ds account add`,
and tune the skip thresholds with `pick_session_max` / `pick_weekly_max`
above.

**Disable or enable an account** (`/ds-accounts`, `bin/ds account`):

```bash
bin/ds account                                   # JSON: agent, account, label, plan, state, listed, running
bin/ds account disable claude:<account|label>    # no pick uses it any more (label = accounts.tsv's, e.g. an email)
bin/ds account enable  claude:<account|label>    # pickable again
```

- The switch is host-wide (every project). It is stored in loop.db (`accounts.state`), so an
  `accounts.tsv` refresh keeps it. Each change records an `account_disabled` or
  `account_enabled` event.
- A disabled account is never picked: not for a start, a restart, a limit move, a fallback return
  or a held pick. Members already running on it keep running and switch at their next restart.
  A resumed squad's members on it get a fresh pick and start fresh from their journal.
- When every account of an agent is disabled, the picker goes to the next fallback, else waits. It
  never uses that agent's default login instead.
- An override or explicit `--account` on a disabled account waits (reason `account disabled`).
  The board refuses to set such an override.
- An unknown or ambiguous name exits 2.

## Pins: an override for a member, a squad, a role or the project

A pin (override) fixes a model, effort, and an account or plan until it is cleared. It has a scope:

- **member**: one role's session; it ends when that member's work is done.
- **squad**: every member of one squad; it ends when the squad closes.
- **role**: every member of that role in the project (every Builder, say).
- **project**: every member of the project.

The board's pin dialog has a **For** choice for these. A member sees the narrowest pin that sets a field:
a member pin beats a squad pin, which beats a role pin, which beats a project pin, field by field.
The account and the plan count as one choice, so a narrower plan replaces a broader account.
A pin on a model the role cannot use, or on a disabled account, is refused as before.
Squad, role and project pins stay until cleared: the squad card has a Clear button for its pin, and
Settings → Pins lists the role and project ones. From a shell:

```
ds override                       # every open pin with its scope and target
ds override clear <id>            # one pin
ds override clear --squad <project>/<squad> | --role <project>/<role> | --project <project>
```

## Environment variables: host behaviour

These are read where the loop, board, or scripts run. Unset = the default.
The active `DS_SWEEP_LIMIT_PCT` name remains a compatibility alias for `limit_pct`.
The loop also reads the `DS_SWEEP_*` settings listed below under their compatibility names.

| Variable | What it does | Default |
|---|---|---|
| `BACKEND` | Backend adapter behind every `orca` call | `bin/backend/orca.sh` |
| `DS_BIND` | IPs the web board listens on (space-separated) | `127.0.0.1` + the tailnet IP |
| `DS_LINK_BIND` | IPs the side-host link server listens on (space-separated); an address that is neither loopback nor the tailnet IP is refused | `127.0.0.1` + the tailnet IP |
| `DS_LINK_BIND_ANY` | `1` lets the link server bind any address (outside a tailnet, put TLS in front); `/mcp` still answers only on a loopback or tailnet listener (403 elsewhere) | unset |
| `DS_LINK_PING_MS` / `DS_LINK_DEAD_MS` | How often each end of a side-host link pings, and the silence after which it calls the link down | `10000` / `30000` |
| `DS_BOARD_HOSTS` | Extra allowed `Host` values for the web board | localhost, 127.0.0.1, ::1, hostname, tailnet names |
| `DS_PREFIX` | Worktree-name namespace (`ds-…`) | `ds-` |
| `DS_PICK_WAIT_S` | Fallback wait when no account reset time is known | 3600 (1h) |
| `DS_TOKEN_DAYS` | Days of session logs token scans cover | 7 |
| `DS_SWEEP_SPAWN_GRACE_MIN` | Minutes after spawn during which the loop never reports a member dead or exited | 5 |
| `DS_SWEEP_SILENT_MIN` | Minutes quiet before the loop pokes an agent with unread messages; also the usage-limit quiet threshold: how long a limit line must sit on a screen before the role reads limited. The quiet minutes do not apply to Claude's limit menu ("What do you want to do?"): a role with the menu on screen is limited on the next pass, whether it reads working, idle, done or waiting. A waiting role on any other prompt is not read as limited | 10 |
| `DS_SWEEP_HUNG_MIN` | Minutes without output before the loop reports a worktree hung | 30 (a member whose command is still running waits `long_step_min` more; one whose only open job is a background `lavish-axi poll` waiting on the operator is never hung) |
| `DS_SWEEP_GONE_MIN` | Minutes every process walk may find no agent in a member's worktree, while Orca still reads it working, before the loop reads it gone and restarts it (limits `gone_min`) | 3 |
| `DS_SWEEP_RECHECK_MIN` | Minutes between liveness pokes and before checking restart or usage-limit recovery | 5 |
| `DS_SWEEP_REBREAK_MIN` | Window in which a second break stops the loop from restarting a member automatically | 30 |
| `DS_SWEEP_POKES` | Liveness wake-up pokes before the loop escalates a quiet agent | 2 |
| `DS_SWEEP_TOKENS_MIN` | Minutes between loop refreshes of token usage and squad spend | 5 |
| `DS_SIT_NUDGE_MIN` | Minutes a `watch.sh` waiter sits before nudging | 15 |
| `DS_SIT_RESTART_MIN` | Minutes before it restarts instead | 45 |
| `DS_WORKER_START_RETRIES` | Retries starting a worker | 8 |
| `DS_WORKER_START_BACKOFF` | Seconds of backoff between those retries | 2 |
| `DS_REWAKE_BACKOFF_SEC` | Seconds the rewake hook waits before re-arming when a message is still present | 900 |
| `DS_REWAKE_WINDOW_SEC` | How long the rewake hook keeps watching; always peeks at least once | 21600 (6h) |
| `DS_REWAKE_POLL_GAP_SEC` | Seconds between rewake hook polls | 20 |
| `DS_GH` | `gh` binary used for PR queries | `gh` |

### Historical sweep variables

The following settings belonged to the sweep removed in U19, or to the shell scripts the loop replaced (U154, U158). Current loop installs do not read them; their former defaults are retained here as historical notes.

| Variable | Former behaviour | Former default |
|---|---|---|
| `DS_SWEEP_POKE_TEXT` | The wake-up text poked into a quiet agent's terminal | `dev-studio sweep: you went quiet…` (former default; current text in `bin/loop/reconcilers/liveness.ts`) |
| `DS_SWEEP_ACCOUNTS_FG` | `1` = refresh accounts in the foreground (for debugging) | 0 |
| `DS_SWEEP_LIMIT_POKE_MIN` | Minutes between loop pokes to an agent sitting on a usage limit | 15 |
| `DS_SWEEP_LIMIT_POKES` | Maximum usage-limit pokes from the loop | 24 |
| `DS_RESTART_STAGGER` | Seconds between restarted workers when restarting many squads | 3 |
| `DS_CLOSE_TERMINALS` | `0` = leave terminals open when closing roles/squads | 1 |
| `DS_RELEASE` | `0` = skip worker release when closing or restarting a role | 1 |
| `DS_REAP` | `0` = skip reaping stale terminals on role restart | 1 |
| `DS_RECLAIM` | `0` = skip freeing settled long-poll slots when restarting squads (`/ds-update`) | 1 |

Internal and test hooks (`DS_NOW`, `DS_STATE_ROOT`, `DS_LAVISH_LOG`, `DS_LOOP_LAVISH_WAIT_MS`,
`DS_TOKEN_DIR`, `DS_CLAUDE_HOME`, `DS_USAGE_CACHE`, `DS_USAGE_TTL_S`,
`DS_USAGE_URL`, `DS_INSTR_FILES`, `DS_INSTR_SEEN`,
`DS_REWAKE_LOG`, `DS_REWAKE_PIDDIR`, `DS_REWAKE_SEEN`,
`DS_BOARD_SERVER`, `DS_BOARD_BIND_TRIES`, `DS_LOOP_BOARD_PING_MS`, `DS_LOOP_BOARD_WAIT_MS`,
`DS_LOOP_BOARD_WINDOW_S`, `DS_BOARD_SERVE_WAIT`, `DS_SPAWN`,
`DS_CLAUDE_SYSTEM_JSON_DIR`,
`DS_ACCOUNTS_LIMIT_S`, `DS_ORCA_DATA`, `MUSE_MODEL_CATALOG_DIR`, …) are not
operator settings — leave them alone.
