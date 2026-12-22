// kinds.ts — every kind the loop writes and the shape of its payload, in one place (U43).
//
//   WISHES     the states a squad, member or service can be wished into, and a wish's payload
//   FACTS      `store.fact(kind, …)`: the kind and the payload of its `events` row
//   REQUESTS   `store.request(kind, …)`: the one-off rows a person, a script or a reconciler writes
//   ACTIONS    what the actuator hands a fulfiller: every request kind, plus the kinds reconcilers raise
//
// store.ts checks a wish, fact or request when it is written: an unknown kind or a payload that does
// not match is thrown with the kind and the field named, and nothing is written (no row, no event).
// A row already in loop.db is never checked again: fulfillers read old rows as they always did.
// A fulfiller takes its payload from `payloadOf(action)`, typed by ACTIONS, instead of asserting it.
//
// Adding a kind: add a line here; the type of its payload follows from the shape (`Val<…>`).
// The unknown-action-kind alert in actuator.ts stays for rows written before this module.
import { any, arr, bool, either, lit, num, obj, opt, rec, str, type ObjShape, type Shape, type Val } from "./schema.ts";

// ---------------------------------------------------------------- wishes
export const WANTS = ["running", "suspended", "gone"] as const;
export const MEMBER_WANTS = ["running", "stopped", "gone"] as const;
export const SERVICE_WANTS = ["running", "stopped"] as const;
export const ONE_TIME = ["restart", "reload", "clear"] as const;
export const RESTART_MODES = ["now", "idle"] as const;

// A wish's payload (`want_payload`), by subject. A string is a stored replay and is not checked.
export const WISH_PAYLOADS = {
  squad: obj({ from: opt(str), id: opt(num), backend: opt(str), backend_host: opt(str), worktree_provider: opt(str) }),   // backend…: U9, chosen once at spawn
  member: obj({ why: opt(str), prompt: opt(str), agent: opt(str), model: opt(str), effort: opt(str), account: opt(str), ctx: opt(num),
    request: opt(bool), unit: opt(str), spec: opt(str), pauseResume: opt(str), main_only: opt(bool), hold: opt(bool) }),
  service: obj({ bind: opt(str), hosts: opt(str) }),
} as const;
export type WishPayload<S extends keyof typeof WISH_PAYLOADS> = Val<(typeof WISH_PAYLOADS)[S]>;

// ---------------------------------------------------------------- requests
const replay = obj({ argv: arr(str), kind: opt(str), key: opt(str), cwd: opt(str), from: opt(str), member: opt(str), gen: opt(str), wt: opt(str) });
const MERGE = obj({ n: opt(num), repo: opt(str), method: opt(str), unit: opt(str), topic: opt(str), base: opt(str), ref: opt(str), head: opt(str), ep: opt(str) });
const THROUGH = { request: opt(num) };

export const REQUESTS = {
  account: obj({ agent: str, account: str, enabled: opt(bool) }),
  // account-free-resets U4: one press of a grant's Use button; `key` is the idempotency key every try reuses.
  "account-reset": obj({ agent: str, account: str, grant: str, key: str, ...THROUGH }),
  // expiring-reset-auto-use: the board's Skip (`skip: true`) / Auto-use again toggle on one grant.
  "account-reset-skip": obj({ agent: str, account: str, grant: str, skip: bool, ...THROUGH }),
  // The board's Cancel on an account's open `account-reset` press that waits (fulfil/account-reset-cancel.ts).
  "account-reset-cancel": obj({ agent: str, account: str, ...THROUGH }),
  // `ds account add` (issue #125, U5): a new login folder and its login terminal, or a logged-in --dir folder.
  "account-add": obj({ agent: str, name: str, project: opt(str), dir: opt(str), host: opt(str), account: opt(str), relogin: opt(bool), by: opt(str), ...THROUGH }),
  // `ds account move` (issue #125, U8): copy an Orca-folder account into the accounts root and repoint its row.
  // `ds doctor` (ds-doctor U2): the host checks, run in this loop's own process (fulfil/doctor.ts).
  doctor: obj({ by: opt(str), host: opt(str), ...THROUGH }),
  "account-move": obj({ agent: str, account: str, force: opt(bool), by: opt(str), ...THROUGH }),
  "leftover-remove": obj({ wt: str, fingerprint: opt(str), ...THROUGH }),   // archive-leftovers U4: the board's Remove
  "remove-project": obj({ label: str, by: opt(str), ...THROUGH }),   // remove-project U3: fulfil/remove-project.ts (project NULL)
  alert: obj({ id: opt(str), title: opt(str), text: opt(str), option: opt(str), why: opt(str), unit: opt(str), card: opt(str), reason: opt(str), fields: opt(rec) }),
  "alert-clear": obj({ prefix: opt(str), id: opt(str) }),
  answer: obj({ id: str, answer: str, seq: opt(num), card_wt: opt(str), choices: opt(arr(any)), transcript: opt(str), tool_use_id: opt(str), via: opt(str) }),
  board: obj({ file: str, text: str }),
  chat: obj({ text: str, via: opt(str), request: opt(num), files: opt(arr(str)), now: opt(bool), live: opt(bool) }),
  "chat-cancel": obj({ chat: num, request: opt(num) }),
  "chat-now": obj({ chat: num, request: opt(num) }),
  "chat-live": obj({ chat: num, request: opt(num) }),   // Add to turn on a waiting chat (fulfil/chat.ts)
  "chat-dismiss": obj({ chat: num, request: opt(num) }),
  dismiss: obj({ id: str, answer: opt(str) }),
  duplicate: obj({ wt: opt(str), handle: opt(str), newest: opt(str), runHandle: opt(str), mismatch: opt(bool), first: opt(num) }),
  // ds-feedback-github-issues U3: the operator's review of one feedback draft or note (fulfil/feedback.ts).
  "feedback-post": obj({ draft: num, ...THROUGH }),
  "feedback-add-to": obj({ draft: num, target: num, ...THROUGH }),
  "feedback-edit": obj({ draft: num, title: opt(str), body: opt(str), ...THROUGH }),
  "feedback-dismiss": obj({ draft: opt(num), note: opt(num), why: opt(str), ...THROUGH }),
  "feedback-restore": obj({ note: num, ...THROUGH }),
  // dev-studio-self-improvement-loop U3: a hand start of a self-review round (fulfil/review-start.ts).
  "review-start": obj({ by: opt(str), ...THROUGH }),
  // afk-switch: the operator's AFK switch from the board (fulfil/afk.ts). `for` and `until` as `ds afk` takes them;
  // scope `all` switches every project (afk-all-projects), absent or `project` the request's own.
  afk: obj({ on: bool, for: opt(str), until: opt(str), note: opt(str), by: opt(str), scope: opt(lit("project", "all")), ...THROUGH }),
  // afk-decide: the board's Change on one AFK decision (fulfil/afk-review.ts), as `ds afk keep|change` take them; `seen`
  // is the away list's Seen button (squad and id empty, row the newest decision it showed).
  "afk-review": obj({ squad: str, id: str, row: num, verdict: lit("keep", "change", "seen"), text: opt(str), by: opt(str), ...THROUGH }),
  "finish-unit": replay,
  // `text` (+ `enter`): typed as is (a digit answers a picker). `keys` (board chat U19): named keys pressed
  // with no Enter added, even while the member works (an Escape stops it); `via` "board".
  keys: obj({ text: opt(str), enter: opt(bool), keys: opt(arr(str)), via: opt(str), draft: opt(str) }),
  lavish: obj({ port: either(num, str) }),
  "config-undo": obj({ file: str, key: str, history: num }),
  "settings-import": obj({ text: opt(str), from: opt(str), name: opt(str), picks: arr(any) }),
  "limit-lift": obj({ agent: str, account: str, ...THROUGH }),
  limits: obj({ key: str, value: opt(either(str, num)) }),
  // side-loop-host U17 (fulfil/host.ts): the board's Hosts actions.
  "host-member": obj({ host: str, action: str, fingerprint: opt(str), by: opt(str), ...THROUGH }),
  "host-key": obj({ host: str, key: str, value: opt(str), by: opt(str), ...THROUGH }),
  "host-update": obj({ host: str, action: opt(str), by: opt(str), ...THROUGH }),
  // side-loop-host U16 (fulfil/member-move.ts): the board's "Move to main" on one side member (`id`: its row).
  "member-move": obj({ id: num, ...THROUGH }),
  merge: MERGE,
  "notify-squads": replay,
  override: obj({ model: opt(str), effort: opt(str), plan: opt(str), account: opt(str), clear: opt(bool), scope: opt(str), role: opt(str) }),
  picker: obj({ op: str, id: str, squad: opt(str), reason: opt(str) }),
  poke: obj({ text: str, reason: opt(str), request: opt(num), delivery: opt(num), wt: opt(str), handle: opt(str), quietS: opt(num), messages: opt(arr(num)), allowWorking: opt(bool) }),
  "reassert-roles": replay,
  reply: obj({ id: str, answer: str, run: opt(str), message: opt(num) }),
  "request-restart": obj({ target: opt(str), key: opt(str), who: opt(str), topic: opt(str), cause: opt(str), since: opt(num), what: opt(str), command: opt(str), path: opt(str), text: opt(str) }),
  "request-switch": obj({ target: opt(str), key: opt(str), who: opt(str), topic: opt(str), cause: opt(str), since: opt(num), what: opt(str), command: opt(str), path: opt(str), text: opt(str) }),
  "request.file": obj({ target: opt(str), key: opt(str), who: opt(str), topic: opt(str), cause: opt(str), since: opt(num), what: opt(str), command: opt(str), path: opt(str), text: opt(str) }),
  roles: obj({ role: str, agent: opt(str), model: opt(str), effort: opt(str), spawn: opt(str), fallbacks: opt(str), reset: opt(bool), plan: opt(str), return: opt(str) }),
  "send-peer": replay,
  "send-role": replay,
  skills: obj({ role: opt(str), reset: opt(bool), set: opt(rec) }),
  squad: obj({ id: opt(num), op: opt(str) }),
  studio: obj({ action: str, topic: opt(str), line: opt(str), framing: opt(str), files: opt(arr(str)), id: opt(str), answer: opt(str), request: opt(num), label: opt(str), date: opt(str), since: opt(num), until: opt(num), spend: opt(any), merges_upto: opt(any) }),
  "studio-move": obj({ handle: opt(str), agent: opt(str), account: opt(str), model: opt(str), effort: opt(str), from: opt(str), why: opt(str), notice: opt(str), backend: opt(str), provider: opt(str), wt: opt(str), by: opt(str) }),
  withdraw: obj({ of: opt(str), key: opt(str), episode: opt(str) }),
  "worktree.remove": obj({ label: opt(str), topic: opt(str), wt: opt(str), path: opt(str), branch: opt(str), unit: opt(str), merged: opt(bool), gone: opt(bool) }),
  "plan-revoke": obj({ plan: str, why: str, keep_started: opt(bool) }),
  "squad-rename": obj({ name: str }),
  "proposal-dismiss": obj({ id: str, why: str }),
  "unit-action": obj({ action: str, slug: str, why: opt(str) }),
  // board-actions-as-wishes U1: `ds update <project>` (fulfil/update.ts): pull, reinstall, restart the loop and
  // refresh the project's squads in a job outside the loop; its progress and result live in the request's `result`.
  update: obj({ by: opt(str), ...THROUGH }),
  // board-actions-as-wishes U6: the board's Start squad (fulfil/squad-start.ts): the dialog's checked fields; the loop
  // writes the brief file, names the squad (the slug, else one model call) and writes its running wish. `proposal`
  // (squad-proposal-handoff U2): the squad's proposal this start answers; the fulfiller marks it spawned.
  "squad-start": obj({ framing: str, files: opt(arr(str)), slug: opt(str), type: opt(str), autonomy: opt(str), start: opt(str), backend: opt(str), by: opt(str),
    proposal: opt(obj({ topic: str, id: str })), ...THROUGH }),
  "wt-set-parent": obj({ wt: str, parent: str, request: opt(num) }),
} as const satisfies Record<string, ObjShape<any>>;
export type RequestKind = keyof typeof REQUESTS;
export type RequestPayload<K extends RequestKind> = Val<(typeof REQUESTS)[K]>;
export const isRequestKind = (k: string): k is RequestKind => Object.hasOwn(REQUESTS, k);

// ---------------------------------------------------------------- actions
// The kinds a reconciler raises that no request row carries.
const ONLY_ACTIONS = {
  member: obj({ id: num, stop: opt(bool), why: opt(str) }),
  "member.close": obj({ id: opt(num), phase: opt(str), why: opt(str) }),
  rebind: obj({ wt: opt(str), handle: opt(str), dispatch: opt(str), redo: opt(str), giveup: opt(bool), settle: opt(str), task: opt(str), tasks: opt(arr(str)), count: opt(num), status: opt(str) }),
  unbind: obj({ wt: opt(str), handle: opt(str), dispatch: opt(str), redo: opt(str), giveup: opt(bool), settle: opt(str), task: opt(str), tasks: opt(arr(str)), count: opt(num), status: opt(str) }),
  stray: obj({ wt: opt(str), handle: opt(str), state: opt(str), title: opt(str) }),
  "pause-control": obj({ id: opt(num) }),
  "cancel.stop": obj({ wt: opt(str), unit: opt(str) }),
  "cancel.remove": obj({ wt: opt(str), unit: opt(str) }),
  "cancel.pr": obj({ wt: opt(str), unit: opt(str) }),
  "cleanup.act": obj({ class: str, key: str, path: opt(str) }),
  "cleanup.report": obj({ refused: opt(str) }),
  // exposed-cleanup U2: run one group of queued stop commands (exposed rows `ids`, one command) once.
  "expose.stop": obj({ ids: arr(num), cmd: str, cwd: opt(str), host: opt(str) }),
  // linear-tracker U4: one stop's comment on a unit's ticket (reconcilers/tracker.ts, fulfil/tracker.ts); stop pause|cancel|fail.
  "tracker.comment": obj({ unit: str, stop: str, ref: str }),
  // linear-watch U2: file a project proposal for one Linear ticket, or withdraw the open one (reconcilers/ and fulfil/ticket-proposals.ts).
  "linear.propose": obj({ ticket: str }),
  "linear.withdraw": obj({ ticket: str, id: str }),
  // main-red-liveness-test U2: merge the base into a merge-ready unit PR that is only behind it.
  "update-branch": obj({ n: num, repo: str, ref: str, head: opt(str), unit: opt(str), topic: opt(str), base: opt(str) }),
  // feedback-fixes-plan U1 (fulfil/merge-disarm.ts): turn off the auto-merge armed on a PR that waits on a person's approval.
  "merge-disarm": obj({ n: num, repo: str, ref: str, unit: str, topic: str, head: opt(str) }),
  // ds-feedback-github-issues U2: one drafter pass over the `new` notes (`keys`, oldest first) for `repo`.
  "feedback.draft": obj({ repo: str, keys: arr(str) }),
  // review-thread-gate-routing U4 (fulfil/thread-resolve.ts): resolve the thread of an agreed round, with one reply.
  "thread-resolve": obj({ id: num }),
  board_start: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  board_restart: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  board_stop: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  board_giveup: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  // side-loop-host U2: the link server as a service (reconcilers/services.ts, fulfil/link.ts).
  link_start: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  link_restart: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  link_stop: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  link_giveup: obj({ id: opt(num), counted: opt(bool), why: opt(str) }),
  // side-loop-host U15 (reconcilers/host-fence.ts, fulfil/host-fence.ts): main fences a lost host and requeues its
  // members; a fenced host back online has the terminals of its moved members closed before it is used again.
  "host.fence": obj({ host: str, since: opt(num), members: arr(num) }),
  "host.return": obj({ host: str, members: arr(num) }),
} as const satisfies Record<string, ObjShape<any>>;
export const ACTIONS = { ...REQUESTS, ...ONLY_ACTIONS } as const;
export type ActionKind = keyof typeof ACTIONS;
export type ActionPayload<K extends ActionKind> = Val<(typeof ACTIONS)[K]>;

/** An action's payload as its kind's shape (a missing payload is `{}`; an old row may lack fields, so treat optional ones as such). */
export function payloadOf<K extends ActionKind>(a: { kind: string; payload?: unknown }, _kind?: K): ActionPayload<K> {
  return (a.payload ?? {}) as ActionPayload<K>;
}

// ---------------------------------------------------------------- feedback (migration 0057)
// A ds-feedback note's states (feedback_notes.state) and a draft's (feedback_drafts.state); the
// tables' CHECKs list the same words.
export const FEEDBACK_NOTE_STATES = ["new", "drafted", "project-only", "already-fixed", "planned", "filed", "fixed", "closed", "dismissed"] as const;
// The notes still waiting for work: what the board's Feedback panel and FEEDBACK line call open.
export const FEEDBACK_OPEN_STATES = ["new", "drafted", "planned"] as const;
// dev-studio-self-improvement-loop U2: the verdicts `ds feedback triage --as` writes (migration 0072 adds `planned`).
export const FEEDBACK_TRIAGE_STATES = ["already-fixed", "project-only", "planned", "fixed", "dismissed"] as const;
export type FeedbackTriageState = (typeof FEEDBACK_TRIAGE_STATES)[number];
export type FeedbackNoteState = (typeof FEEDBACK_NOTE_STATES)[number];
export const FEEDBACK_DRAFT_STATES = ["review", "posting", "filed", "dismissed", "fixed", "closed"] as const;
export type FeedbackDraftState = (typeof FEEDBACK_DRAFT_STATES)[number];

// ---------------------------------------------------------------- facts
const ep = obj({ episode: opt(str), account: opt(str), notice: opt(str), reset: opt(num), kind: opt(str), until: opt(num) });
const svc = { id: num, name: opt(str), project: opt(str), topic: opt(str), port: opt(num) };
const delivery = { delivery: num, state: opt(str), settled_at: opt(num), tries: opt(num), at: opt(num), verify_at: opt(num) };
const wishDone = obj({ result: opt(str), want: opt(str), id: opt(num), subject: opt(str), rescued: opt(str), dropped_questions: opt(num) });
const anyOf = obj({}); // payload is the written columns: not fixed

export const FACTS = {
  cancel_wish_cleared: obj({}),
  coordinator: obj({ bound: opt(any), handle: opt(str), pane: opt(str), run: opt(str), was: opt(any) }),
  delivery_escalated: obj(delivery),
  delivery_sent: obj(delivery),
  delivery_verified: obj(delivery),
  exposed: obj({ name: str, role: opt(str), scope: opt(str), suffix: opt(str), url: opt(str), audience: opt(str), stop: opt(bool), ports: opt(arr(num)) }),
  // The web terminal (bin/board/terminal.ts, KTD17), written by a board: never a typed or printed byte.
  terminal_started: obj({ via: str, unit: opt(str), pid: opt(num), port: num }),
  terminal_opened: obj({ device: str, peer: str, port: num }),
  terminal_closed: obj({ device: str, peer: str, port: num, code: opt(num) }),
  terminal_ended: obj({ reason: str, port: num }),
  terminal_refused: obj({ reason: str, peer: str, port: num }),
  // A local agent's memory limit (bin/loop/observers/agent-mem.ts): a move or an in-place limit, a kill inside
  // the limit, and a systemd call that failed (not tried again for that process).
  agent_mem_scoped: obj({ pid: num, scope: str, how: lit("moved", "set"), from: opt(str), limit_gb: opt(num), pids: opt(num) }),
  agent_mem_oom_kill: obj({ pid: num, scope: str, kills: num, total: num, limit_gb: opt(num), agent_gone: opt(bool) }),
  agent_mem_failed: obj({ pid: num, action: str, error: str, limit_gb: opt(num) }),
  feedback_imported: obj({ file: str, lines: num, added: num, renamed: opt(str) }),
  feedback_noted: obj({ key: str, project: str, member: opt(str), source: str }),
  feedback_drafted: obj({ repo: str, notes: num, drafts: num, blocked: num, kept: num, model: opt(str), account: opt(str), head: opt(str) }),
  // U3: a draft on its way out, out (filed #issue), edited, dismissed (a draft or one note), a note restored.
  feedback_posting: obj({ draft: num, repo: str, kind: str, target: opt(num) }),
  feedback_filed: obj({ draft: num, repo: str, issue: num, url: str, notes: arr(num), found: bool }),
  feedback_edited: obj({ draft: num, leak: str }),
  feedback_dismissed: obj({ draft: opt(num), notes: arr(num), why: opt(str) }),
  feedback_restored: obj({ note: num }),
  // dev-studio-self-improvement-loop U2: one `ds feedback triage` call over one or more notes.
  feedback_triaged: obj({ notes: arr(num), as: str, why: str, squad: opt(str), pr: opt(num), by: str }),
  // dev-studio-self-improvement-loop U3: a `review-start` refused by the loop (a round appeared since it was filed).
  review_start_refused: obj({ id: num, reason: str, by: str }),
  // afk-switch: a spell switched on or given a new end (until absent = until the operator is back), and its end.
  afk_on: obj({ id: num, by: str, until: opt(num) }),
  afk_off: obj({ id: num, how: str, by: str }),
  // afk-decide: a Thinker decided a question itself while AFK was on (afk_decisions row `id`), and the
  // operator's verdict on it: keep, change, or settled (the Thinker reworked a change).
  afk_decided: obj({ id: num, question: str, risk: str, unit: opt(str), plan: opt(str) }),
  afk_verdict: obj({ id: num, question: str, verdict: str, by: str }),
  // small-plans-start-themselves: a plan started by itself on the operator's answer `direction` (afk_decisions row
  // `id`, kind self-start), and what became of it: ok, stop, or approved again (which ends a stop).
  plan_self_started: obj({ id: num, question: str, plan: str, direction: str }),
  plan_self_start_verdict: obj({ id: num, question: str, verdict: str, by: str }),
  // side-loop-host U1 (bin/link/host-keys.ts): a side host's join request, its expiry, the operator's answer.
  host_join_requested: obj({ name: str, fingerprint: str }),
  host_join_expired: obj({ name: str, fingerprint: opt(str) }),
  host_accepted: obj({ name: str, fingerprint: str, seats: num, by: str }),
  host_rejected: obj({ name: str, fingerprint: str, was: str, by: str }),
  host_removed: obj({ name: str, fingerprint: str, was: str, by: str }),
  // hermes-dev-studio-mcp U2 (bin/mcp/clients.ts): an MCP client put on the list, its token rotated, removed.
  mcp_client_added: obj({ name: str, read_only: num, by: str }),
  mcp_client_rotated: obj({ name: str, by: str }),
  mcp_client_removed: obj({ name: str, by: str }),
  // side-loop-host U2 (bin/link/server.ts): a side host's link came up, went silent, was closed (host removed)
  // or was refused (a second live link for the same host).
  host_link_up: obj({ name: str, addr: opt(str), link_version: opt(str), code_rev: opt(str) }),
  host_link_down: obj({ name: str, why: opt(str) }),
  host_link_closed: obj({ name: str, why: opt(str) }),
  host_link_refused: obj({ name: str, addr: opt(str), why: opt(str) }),
  // side-loop-host U14 (core/side-actuator.ts), written on a side host: a Builder branch that was ahead of its remote
  // was pushed, or its push failed; the side fenced itself once its link had been down for the grace.
  side_pushed: obj({ branch: str, sha: str }),
  side_push_failed: obj({ branch: opt(str), error: str }),
  // side-loop-host U21: a side host's install of the role skills its own logins lacked.
  side_skills_installed: obj({ dirs: arr(str) }),
  side_skills_failed: obj({ dirs: arr(str), error: str }),
  side_fenced: obj({ down_since: num, pushed: arr(str), push_failed: arr(str), closed: num, close_failed: arr(str) }),
  // side-loop-host U15 (fulfil/host-fence.ts), on main: a lost host fenced (its members requeued, each unit as
  // `<slug>#<attempt> <old branch>@<sha>`), one member ended there, the host back with its stale terminals closed;
  // `fenced` (link/server.ts): the host said on reconnect when it fenced itself.
  host_fenced: obj({ name: str, since: num, members: arr(str), units: arr(str) }),
  member_host_fenced: obj({ id: num, host: str, role: str, suffix: str, unit: opt(str) }),
  member_moved: obj({ id: num, host: str, role: str, suffix: str, unit: opt(str) }),
  host_drain_set: obj({ name: str, drain: num, by: str }),
  host_returned: obj({ name: str, fenced_at: num }),
  host_reported_fence: obj({ name: str, fenced_at: num }),
  host_fence_report_ignored: obj({ name: str, fenced_at: num, cleared_at: num }),
  limit_cleared: ep,
  limit_expired: ep,
  limit_wait: ep,
  limited: ep,
  message_delivered: obj({ ids: arr(num) }),
  message_read: obj({ ids: arr(num), by: str }),
  // permission-prompt-needs-you: one per permission prompt a role waits on; via "hook" or "screen"; agent = a helper agent raised it.
  permission_asked: obj({ role: str, tool: opt(str), via: str, agent: opt(bool), text: str }),
  // ds-feedback-triage-plan U4 (commands/retest.ts): a Lead's or Thinker's word on a due retest, for the PR set `key` names.
  retest_decided: obj({ key: str, decision: str, why: str, units: arr(str), by: opt(str) }),
  // review-thread-gate-routing U2 (squad/thread-rulings.ts): a Thinker's ruling on an answered review thread.
  thread_ruled: obj({ id: num, repo: str, pr: num, thread: str, round: num, ruling: str, recommend: opt(str), why: str, head: str, replaced: opt(str) }),
  // builder-spend-pausing U1 (squad/spend-rulings.ts): a Thinker's ruling on a unit's spend, `raised` the figure it was asked at.
  spend_ruled: obj({ ruling: str, recommend: opt(str), why: str, spent: num, raised: num, replaced: opt(str) }),
  // review-thread-gate-routing U3 (squad/thread-route.ts): the loop routed a batch of answered threads to the Thinker, and
  // sent a rejected answer back to the Builder (`to`: the member poked). A round whose thread changed is voided with U4's
  // thread_void (error changed).
  thread_routed: obj({ repo: str, pr: num, threads: arr(str), rounds: arr(num), key: str }),
  thread_returned: obj({ id: num, repo: str, pr: num, thread: str, round: num, to: str }),
  // review-thread-gate-routing U4 (fulfil/thread-resolve.ts): the loop settled an agreed round on GitHub, found its
  // binding gone (or a person in the thread: error human), or a try failed (final: the round turned failed).
  thread_resolved: obj({ id: num, repo: str, pr: num, thread: str, round: num, reply: opt(str), already: opt(bool), resumed: opt(bool) }),
  thread_void: obj({ id: num, repo: str, pr: num, thread: str, round: num, error: str }),
  thread_resolve_failed: obj({ id: num, repo: str, pr: num, thread: str, round: num, error: str, tries: num, final: bool }),
  message_replied: obj({ id: num, reply: opt(num), request: opt(num) }),
  ticket_routed: obj({ source: str, id: str, ticket: str, kind: str, to: arr(str) }),
  message_sent: obj({ key: str, to: str, from: str, kind: str, subject: str, via: opt(str) }),
  // agent-question-inbox U1: the operator saw the answers to these questions (asked.ts markSeen).
  answers_seen: obj({ questions: arr(num), answers: arr(num) }),
  // questions-pane-content-leak U2: the operator cleared these question cards / brought them back (asked.ts clearAsked, restoreAsked).
  asked_cleared: obj({ questions: arr(num) }),
  asked_restored: obj({ questions: arr(num) }),
  finish_recorded: obj({ key: str, member: str, unit: opt(str), outcome: str, gen: opt(str) }),
  worktree_created: obj({ path: str, provider: str, branch: str, adopted: bool, parent: opt(str), host: opt(str) }),
  worktree_removed: obj({ path: str, provider: str, branch: str, already: bool, why: opt(str), host: opt(str) }),
  worktree_gone: obj({ path: str, provider: str, why: str }),
  // U10 (squad/shadow.ts): the shadow signals.
  // chat-multiline-send-fails U1 (core/code-watch.ts): the checkout's HEAD moved loop code; the loop exits 75.
  loop_code_changed: obj({ from_rev: str, to_rev: str, files: arr(str), count: num }),
  shadow_started: obj({}),
  shadow_disagree: obj({ point: str, old: str, new: str, member: str, id: opt(num), gen: opt(str), wt: opt(str), transient: bool, ticks: num, first_at: num }),
  shadow_explained: obj({ event: num, why: str, by: opt(str) }),
  shadow_crash: obj({ member: str, id: num, gen: str, next: str }),
  builder_wish_settled: obj({ id: num, unit: str, was: opt(str) }),
  builder_wish_withdrawn: obj({ id: num, unit: str, why: str, by: str, reason: opt(str) }),
  member_drift_cleared: obj({ id: opt(num), path: opt(str), status: opt(str) }),
  member_placed: obj({}),
  member_requested: obj({ by: opt(str), id: opt(num), role: opt(str), suffix: opt(str), tier: opt(str), unit: opt(str), hold: opt(bool) }),
  tester_held: obj({ id: num, suffix: str, by: str }),   // ds-feedback-triage-plan U20 (squad/held-tester.ts)
  member_start_failed: anyOf,
  member_started: anyOf,
  member_suspended: obj({ id: opt(num), result: opt(str), rescued: opt(str) }),
  member_wt_released: obj({ old_member: opt(num), new_member: opt(num), wt: opt(str) }),
  member_told: anyOf,
  member_waiting: obj({}),
  orca_call_settled: obj({ dispatch: opt(str), retry: opt(any), state: opt(str) }),
  request_done: obj({ id: num, kind: opt(str), result: opt(any) }),
  service_failed: obj({ ...svc, error: opt(str), superseded: opt(bool) }),
  service_restarted: obj({ ...svc, counted: opt(bool), why: opt(str) }),
  service_started: obj({ ...svc, pid: opt(num), adopted: opt(bool) }),
  service_starting: obj({ ...svc, pid: opt(num) }),
  service_stopped: obj({ ...svc, gone: opt(bool) }),
  account_credits_held: obj({ agent: str, account: str, until: opt(num), from: opt(str), notice: opt(str), link: opt(str) }),
  reset_auto_use: obj({ agent: str, account: str, grant: str, use_by: opt(num) }),
  account_login_ended: obj({ agent: str, account: str, from: opt(str), notice: opt(str) }),
  spend: obj({ squads: opt(num) }),
  squad_run: obj({ id: num, run_id: str }),
  squad_state: obj({ cmd: opt(str), args: opt(arr(any)) }),
  squad_suspended: obj({ id: opt(num), subject: opt(str), want: opt(str) }),
  squad_task: obj({ id: num, task_id: str }),
  studio_adopted: obj({ agent: opt(str), handle: opt(str), previous: opt(any) }),
  studio_move_approved: obj({ alert: opt(any) }),
  studio_moved: anyOf,
  studio_released: obj({ candidates: opt(arr(any)), previous: opt(any) }),
  studio_restart_cancelled: obj({ handle: opt(any), episode: opt(str) }),
  studio_restart_upgraded: obj({ handle: opt(any), source: opt(str) }),
  studio_start_refused: obj({ episode: opt(str), why: str, path: opt(any) }),
  studio_start_wanted: obj({ alert: opt(any), episode: opt(str), wt: opt(str) }),
  unit_builder_moved: anyOf,
  unit_cancelled_builder_started: anyOf,
  unit_dispatched: anyOf,
  main_wait_met: obj({ unit: str, refs: arr(str) }),
  unit_hold_released: obj({ unit: str, pr: opt(str), why: str, reason: opt(str) }),
  units_held_for_revalidation: obj({ units: arr(str), why: str }),
  "unit-status": anyOf,
  wish_done: wishDone,
  wish_given_up: obj({ error: opt(any), id: opt(num), subject: opt(str), want: opt(str) }),
  wish_seeded: obj({ field: opt(str), id: opt(num), new: opt(any), old: opt(any), who: opt(str) }),
} as const satisfies Record<string, Shape<any>>;
export type FactKind = keyof typeof FACTS;
export type FactPayload<K extends FactKind> = Val<(typeof FACTS)[K]>;
export const isFactKind = (k: string): k is FactKind => Object.hasOwn(FACTS, k);

// A problem with a value for a kind's shape, or null. `what` is "request", "fact" or "wish".
export function problem(what: string, kind: string, table: Record<string, Shape<any>>, payload: unknown): string | null {
  const shape = Object.hasOwn(table, kind) ? table[kind] : null;
  if (!shape) return `store: unknown ${what} kind '${kind}' (known: ${Object.keys(table).join(", ")})`;
  const m = typeof payload === "string" ? null : shape.check(payload, "payload");
  return m ? `store: ${what} kind '${kind}': ${m}` : null;
}
export { lit };
