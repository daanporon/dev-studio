// board-server.ts — the web board server the loop runs (`board.sh --serve` wishes for it; U16) (Bun).
//
//   bun board-server.ts <binds> <port> <page.html> <board-cmd...>
//
// Answers only requests whose Host names this machine (DS_BOARD_HOSTS, space-separated names/IPs,
// set by board.sh); any other Host gets 403, so a web page can't read the board via DNS rebinding.
// The server only talks to loop.db: it never runs a command and never reads a state or conf file
// (the page file and its three app icons are the only files read, besides the TLS certificate and key the loop names when board_https is on; the one folder it writes and serves is a project's chat images,
// `<state root>/<label>/chat-files/<topic>/`; review pages are read through saved-pages.ts; the web terminal's page files and its session holder are terminal.ts's). Reads open loop.db read-only per request; a write is one
// wish or `requests` row the loop fulfils on its next tick, answered 202 with the row's id — the
// page then learns the outcome from the event log (GET /api/stream).
//
// Reads:
//   GET /                      the page file, its Home Screen app title filled with the project's name
//   GET /manifest.webmanifest  the web-app manifest (Add to Home Screen), named after the board's project
//   GET /icon-180.png, /icon-192.png, /icon-512.png   the app icons beside the page file, cached a day; no other file there
//   GET /api/closed-squad      one closed squad's debrief, plans and Try it page (?project=&file=)
//   GET /api/prerequisites     every unit and PR a dependency wait can name
//   GET /board.json            bin/board/board-data.ts's board, reused ~2s after its build so several open tabs share one; it and / go out gzipped
//                              render (`?fresh=1`: render now); a failed render is 500 with the error ("stale since ...")
//   GET /api/events?before=<id>|after=<id>|until=<epoch>&limit=50[&project=<label>][&squad=<slug|_studio>[&member=<worktree>]|&nosquad=1]
//                  [&cat=<category>|other][&noise=hide][&hide=<kind>,…][&sev=bad|wait|ok][&kind=<kind>][&lists=0][&q=<text>]
//                              one page of the event log (event-cats.ts has the categories and the
//                              noise kinds; `member` needs `squad`; `lists=0` leaves the old pickers out;
//                              `q` searches kind, squad, unit, member and payload in one slice of ids back
//                              from `before`/`until` and says how far in `searched`, never with `after`;
//                              `messages` holds the message rows the page's message events name)
//   GET /api/events/lists[?project=<label>][&squad=<slug|_studio>]   the event log's pickers: squads
//                              (live/closed), the squad's crew, categories, kinds, noise kinds
//   GET /api/stream[?after=<id>]   the event log as server-sent events, from `after` (or now) on
//   GET /api/questions?squad=<slug>&status=answered[&before=<seq>]&limit=50   past answers, each with its choices [{label, does}],
//                              suggestion, why and doc_path, for the window a click opens
//   GET /api/briefing?project=<label>&date=<YYYY-MM-DD>   one morning brief's markdown (404 when none)
//   GET /api/limits?project=<label>, /api/roles?project=<label>, /api/skills?project=<label>   from the config rows
//   GET /api/chat?project=<label>&topic=<slug|_studio>&wt=<worktree>   one live member's turns from
//                              observed_chat (a start brief marked `start`, a machine line `label`: chat-view.ts) and its
//                              last 10 chats with their state (404: no such member)
//   GET /api/asked?project=&squad=&state=&before=<activity>:<id>&limit=50   the operator's questions with their answers, latest activity first; a read
//   /api/ask      {project, squad, role?, text}  one question to a running member, kept as a message row; 202 {ok, id}
//   /api/asked-seen {project?, ids}  the answers to these questions are seen; 200 {seen, new_answers}
//   /api/asked-clear {project?, squad?, ids?|answered?, keep?, restore?}  clear (or restore) question cards; 200 {cleared|restored, new_answers}
//   GET /api/team?project=<label>&topic=<slug>   the squad's newest 100 mails between agents, for the chat's Team tab; a read, never an ack
//   GET /api/messages?project=<label>&topic=<slug>[&wt=<worktree>]   that member's (or the squad's) message rows, newest first; a read, never an ack
//   GET /api/chat-file?project=<label>&topic=<slug|_studio|_start>&name=<sha16>.<ext>   one stored chat image (and HEAD),
//                              nosniff, a no-script CSP, cached a day (the name is a content hash); no member check
//   GET /healthz               {ok, pid, port}: the loop's ping (the loop runs this server, U16)
//   GET /terminal, /terminal.js, /terminal.css, /terminal-handoff.js, /api/terminal/status, /api/terminal/ws   the web terminal (terminal.ts;
//                              web_terminal, a [host] key the board may turn off and only a shell turns on)
//   GET /api/unit-pictures?project=&topic=&unit=   the pictures a unit's Builder attached
//   GET /page/<label>/pages/<topic>/<path>   one saved copy of a review page (sandboxed, read-only; saved-pages.ts)
//   GET /review/<key>          one Lavish session's page in a plain view: its name and "review running" or
//                              "review ended" over an iframe of GET /review/<key>/file/<path>, which serves the
//                              page and the files beside it (the session's folder and below; saved-pages.ts
//                              `serveReview`, sandboxed and read-only); 404 unless a squad in scope lists it and its file is there.
//                              Its "Open in Lavish" button posts /api/lavish-reopen
//   POST /api/lavish-reopen {key}  that button, same scope rule: 200 {url} (an ended session is reopened in
//                              Lavish first), 202 {starting} while the loop starts Lavish, 502 {error} when
//                              Lavish refuses; 404 for a key /review/<key> would not show
//   GET /lavish/<key>          302 to that Lavish review page; when Lavish is down, a `lavish`
//                              request and a page that reloads until it is up
// Writes (POST, JSON, same-origin), each a `requests` row unless said otherwise:
//   /api/request  {project, action, topic?, role?, text?}  close, restart, suspend, resume and reload
//                 write the loop's wishes; update and start file the loop's own requests (nothing goes
//                 to the Studio); a start may add `files`, up to 8 images uploaded to topic `_start`
//                 (a gone one is 409); studio-restart {mode: idle|now, source?: header|chat}, studio-restart-cancel
//                 and studio-reload are the Studio menu's (Studio menu U2, studioAction): no request row
//   /api/answer   {project, topic, id, answer, since?}  the questions row answered via `board` and an
//                 `answer` row: the loop types it into the asker's terminal (the card's worktree,
//                 else the Lead; a picker by keystroke). A Studio alert (topic _studio): `dismiss`,
//                 even with an empty answer (one click); agent questions still need one.
//   /api/restart  {project, topic, wt, role?}  a `restart_at` wish (mode now, by the board; U153)
//   /api/member-reload {project, topic, wt}   a `reload_at` wish on that one member (by the board): it re-reads
//                 its instructions once idle, no restart (409: already pending, paused, a parked or ended squad)
//   /api/member-move {project, topic, wt}   move one side host member to main (a `member-move` request, U16)
//   /api/pause, /api/resume {scope, project, topic?, wt?, role?, suffix?, prerequisites?}
//                 shared activity state, answered 200; the loop owns checkpoint/close/start
//   /api/poke     {project, topic}  `poke`: a wake-up line typed into a quiet Lead's terminal
//   POST /api/self-review {project}  start a self-review round (409 with the reason when blocked)
//   GET /api/feedback, POST /api/feedback {action: post|add-to|edit|dismiss|restore, draft|note, …}  the Feedback panel (U4)
//   /api/keys     {project, topic, wt, keys}  `keys`: 1-8 named keys pressed in the member's terminal, even while it works (409: paused, or a press still open)
//   /api/chat-dismiss  {project, id}  `chat-dismiss` of a failed or cancelled send: it leaves the chat (409: still queued or sent)
//   /api/chat-cancel, /api/chat-now  {project, id}  `chat-cancel`/`chat-now` of an open chat request (409: already typed)
//   /api/chat-live  {project, id}  `chat-live` (Add to turn) of an open chat request and every earlier one (409: already typed)
//   /api/chat     {project, topic, wt, text, files?}  `chat`: a message of at most 2000 characters, line breaks and
//                 tabs allowed (CR LF read as LF; no other control character, U19) the loop types into that live, unpaused member's terminal once it is ready;
//                 `files` names up to 4 stored chat images (text may then be empty; a gone one is 409)
//   /api/chat-file?project=&topic=&wt=  the raw bytes of one PNG/JPEG/WebP/GIF (Content-Type the image's, at
//                 most 5 MiB, magic bytes checked) for a live member (topic `_start` and no wt: for a squad
//                 start, in a project the loop knows), stored once as
//                 `<state root>/<label>/chat-files/<topic>/<sha256[:16]>.<ext>` (0600), answered 200 {id, url, bytes};
//                 each upload first prunes the project's images older than chat_files_keep_d days (500 MiB cap: 507).
//                 The only route a body over 128 KiB may reach.
//   /api/limits   {project, key, value|null}  `limits`: the loop sets or drops the limit; {project, key, undo: <history id>} files `config-undo` (U258)
//   GET /api/settings-export?project=<label> the export text (a transfer file, header line first); GET /api/settings-import?project= the other projects an import can read
//   /api/settings-import/preview {project, text|from}  the plan (one row per setting; reads only)
//   /api/settings-import  {project, text|from, picks: [{file, key, expect}]}  `settings-import`: the loop writes the picked rows as `board`
//   /api/skills   {project, role, set: {<skill|hook:name|mcp:server|*>: level}} | {project, role, reset: true}  `skills` (U230)
//   /api/roles    {project, role, agent, model, effort, spawn, fallbacks | reset:true}  `roles`
//   /api/unit    {project, topic, slug, action: release|cancel, why?}  `unit-action`: a Work units ⋯ menu choice
//   /api/plan    {project, topic, plan, why, keep_started?}  `plan-revoke`: take back an approved plan (Plans list ⋯ menu)
//   /api/squad-name {project, topic, name}  `squad-rename`: a squad's display name ("" clears it); 400 a bad name or `_studio`, 409 a squad that is not live or is closing, or a rename still waiting
//   /api/proposal {project, topic, id, why?}  `proposal-dismiss`: dismiss a squad's proposal (Proposed squads box, Needs you card); topic "" the project's own (U10)
//   /api/account {project, agent, account, enabled}  `account`: switch one account off/on for every pick
//   /api/account-reset {project, agent, account, grant}  `account-reset`: use one free reset grant (usable now, none
//                 open for that account: else 400/409); the server adds the idempotency key every try reuses
//   /api/account-reset-cancel {project, agent, account}  `account-reset-cancel`: stop the account's open press (409 when none)
//   /api/account-reset-skip {project, agent, account, grant, skip}  `account-reset-skip`: skip one grant's auto-use, or undo it
//   /api/account-add {project, name, agent?, dir?, relogin?}  `account-add` (issue #125, U6, U9): a new login of a kind that
//                 keeps several (claude when no agent), its terminal beside the project's Studio
//                 (fulfil/account-add.ts); `dir` adds a logged-in folder as it is; 400 for a bad or taken name, a
//                 one-login agent or a folder with no login, 409 with one open for it; `relogin` logs the existing account `name`
//                 in again (way-relogin-board U2): 400 unless it is not removed and its kind has a login command, no host/dir
//   /api/account-move {agent, account, force?}  `account-move` (issue #125, U9): `ds account move`'s request, host-wide;
//                 409 with moveProblem's reason or with one open for it
//   /api/mcp-client-remove {name}   (U5: take an MCP client off the list)
//   /api/host-move-all {host}                files one `member-move` per member holding a seat on that side host (U46)
//   /api/host    {action: doctor} (Check now) | {host, action: drain|undrain} (setDrain, by "board": no request) | {host, action: accept|reject, fingerprint} | {host, action: remove} | {host, action: set, key, value}
//                 | {host, action: reset, key}  `host-member` and `host-key` (side-loop-host U17), host-wide; 400 for
//                 a key that is not a host key or a bad shape, 409 for no such host, a file-only key set from the web
//                 or the same action already open
//   /api/account-login-code {request, code}  the pasted login code of an open paste-flow add in waiting_login, to
//                 <state root>/account-login/<request> (0600; bin/lib/account-login-code.ts) for the add to type;
//                 202 with no row, event or delivery, and no answer, log line or refusal ever carries the code
//   /api/leftover-remove {project, topic, wt, fingerprint?}  `leftover-remove`: a Leftovers box's Remove (404 for no such
//                 leftover, 409 with one open for it); the loop removes a safe tree, a look-first one only saved and
//                 with the fingerprint the operator saw (archive-leftovers U4)
//   /api/override {project, topic, wt, scope?(member|squad|role|project), role?, model?, effort?, plan?, account? | clear:true}  `override`: this member's
//                 model/account "until done", or back to auto
//   GET /api/remove-project?project=  what blocks removing the project (removalBlockers), where the archive
//                 goes and the other running boards; POST /api/remove-project {project, confirm}  `remove-project`
//                 (project NULL, by board) when `confirm` is the label (409: it is not, a removal is already
//                 open, or something blocks it). A board of one project takes only its own, a topic board none (403)
// Everything else is 404, so no state file is ever reachable.
import { automaticRestart, crashCapped } from "../loop/squad/member-state.ts";
import { openMove, unmovable } from "../loop/squad/move.ts";
import { seatMemberIds } from "../loop/capacity/place.ts";
import { setDrain } from "../link/host-keys.ts";
import { addHostProblem, hostUnreachable } from "../loop/squad/host-reach.ts";
import { createHash } from "node:crypto";
import { compressed, reuse } from "./http-reply.ts";
import { closeSync, constants as fsc, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { nameProblem as clientNameProblem, removeClient } from "../mcp/clients.ts";
import { briefingJson, buildBoard, loginOffer, chatJson, teamJson, closedSquadJson, prerequisitesJson, feedbackJson, chatMember, messagesJson, askedJson, dsLabel, eventsAfter, eventsLists, eventsPage, lavishUrl, reviewTarget, doctorCutoff, FILE_ONLY_LIMITS, hostsJson, mcpClientsJson, limitsJson, questionsPage, rolesJson } from "./board-data.ts";
import { isHostKey } from "../lib/host-settings.ts";
import { knownHost } from "../loop/settings/host-settings.ts";
import { isTestProject } from "../loop/settings/projects.ts";
import { LOCAL_HOST } from "../backend/registry.ts";
import { CHAT_FILE_MAX_ANY, CHAT_FILE_NAME, KIND_EXTS, KIND_MAX, START_TOPIC, chatFileDir, chatFileExt,
  chatFileKind, chatFileShown, storedChatName, type ChatFileKind } from "../loop/chat/files.ts";
import { isCat } from "./event-cats.ts";
import { ticketUrlProblem } from "../loop/squad/plan-lines.ts";
import { ticketWatchEventsProblem, ticketWatchProblem } from "../loop/squad/ticket-watch-config.ts";
import { watchFoldersProblem } from "../loop/squad/watch-folders-config.ts";
import { KEYS, KEYS_MAX, keyOk } from "../loop/chat/keys.ts";
import { openProposal } from "./needs-rules.ts";
import { startingProposal } from "../loop/squad/proposals.ts";
import { projectProposal } from "../loop/squad/project-proposals.ts";
import { approvedPlans } from "../loop/squad/plan-approved.ts";
import { newestPerRole, reloadTargets } from "../loop/squad/reload-targets.ts";
import { squadDoc } from "../loop/db/export-json.ts";
import { archiveWarnings } from "../loop/squad/archive-warns.ts";
import { skillsJson } from "./skills-data.ts";
import { chatView } from "./chat-view.ts";
import { ALL, AfkError, afkUntil, decisionOf, knownProject } from "../loop/squad/afk.ts";
import { findKind } from "../lib/account-kinds/index.ts";
import { accountLabel, moveProblem, reloginTarget } from "../loop/capacity/accounts.ts";
import { reportedGrants } from "../loop/capacity/reset-expiry.ts";
import { nameProblem } from "../lib/account-folder.ts";
import { dropLoginCode, loginCodeProblem } from "../lib/account-login-code.ts";
import { lavishUp } from "../loop/io/lavish-up.ts";
import { servePage, serveReview } from "./saved-pages.ts";
import { listPictures } from "../lib/unit-pictures.ts";
import { openRename, renameRefusal, squadName } from "../loop/squad/display-name.ts";
import { MAX_BODY, NAME, isAskSquad, OperatorRefusal, answerCore, answerFields, askCore, askFields, seenCore, seenFields, clearCore, clearFields, chatCore, chatFields, chatTarget as coreChatTarget, noMember, oneLine, reviewCore, reviewFields, startCore, startFields, type ChatTarget } from "./operator-writes.ts";
import { dbPath, now, open, openReadOnly, stateRoot, type Row, type Store } from "../loop/core/store.ts";
import { checkExportText, exportTransfer, IMPORT_FILES, planImport, readGet, SettingsError, type ImportSource } from "../loop/settings/settings.ts";
import { canRestartRole } from "../loop/pause/restart-roles.ts";
import { paused, type PauseTarget, type Prerequisite } from "../loop/pause/pause.ts";
import { terminal, type TerminalEvent } from "./terminal.ts";
import { terminalAccess } from "./terminal-access.ts";
import type { Server } from "bun";
import { boardRestart, boardStart, cancelRestart, studioLive } from "../loop/squad/studio.ts";
import { archiveHint, blockedText, invalidLabel, openRemoval, otherBoards, removalBlockers, removalRecordCmd, validLabel } from "../loop/squad/project-removal.ts";

const CACHE_MS = 2000;
const SQUAD = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/; // a squad a read may name: NAME, or the loop's own `_studio` (any `_` name)

const [bindArg, portArg, page, ...cmd] = process.argv.slice(2);
// The board's scope from the board-data.ts command line board.sh passes: [<project>] [--topic <slug>].
const scope = { project: "", topic: "" };
{
  const a = cmd.slice(cmd.findIndex((x) => x.endsWith("board-data.ts")) + 1);
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--topic") scope.topic = a[++i] ?? "";
    else if (!a[i].startsWith("--")) scope.project = dsLabel(a[i]); // a selector or a label -> the label
  }
}
const port = Number(portArg);
const hosts = new Set((process.env.DS_BOARD_HOSTS || "localhost 127.0.0.1 ::1").toLowerCase().split(/\s+/).filter(Boolean));

// 'name:port' / '[v6]:port' / bare name -> the name, lowercased.
function hostName(h: string | null): string {
  h = (h || "").trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(1).split("]")[0];
  return h.split(":").length === 2 ? h.split(":")[0] : h;
}

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
const JSON_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const json = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: JSON_HEADERS });
const NO_DB = { error: "no loop.db yet — start the loop: bin/loop/loop.sh --ensure" };
// A whole-number query parameter, or undefined.
const intParam = (q: URLSearchParams, k: string) => (/^\d+$/.test(q.get(k) ?? "") ? Number(q.get(k)) : undefined);

// sameOrigin: the request's Origin names this board's own Host (a missing or bad Origin is not).
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("Origin");
  let oh = "";
  try { oh = origin ? new URL(origin).host.toLowerCase() : ""; } catch { /* bad Origin: refused */ }
  return !!oh && oh === (req.headers.get("Host") || "").toLowerCase();
}
// readPost: the CSRF checks every POST shares — only this board's own page may post: same-origin,
// and JSON (a plain form can't send that). Returns the parsed body, or the refusal to send back.
async function readPost(req: Request): Promise<{ b: any } | { r: Response }> {
  if (!sameOrigin(req)) return { r: text(403, "forbidden origin\n") };
  if (!(req.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json")) return { r: text(415, "want application/json\n") };
  if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY) return { r: text(413, "too large\n") };
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return { r: text(413, "too large\n") };
    return { b: JSON.parse(raw) ?? {} };
  } catch { return { r: json(400, { error: "body is not JSON" }) }; }
}

// write: run `fn` over one writable loop.db connection (never created here: no loop.db is 503). `fn`
// returns the response, an error response, or the new requests row (-> 202 {ok, id}).
const no = (status: number, error: string) => { throw new OperatorRefusal(status, error); };
function write(fn: (s: Store) => Row | Response): Response {
  if (!existsSync(dbPath())) return json(503, NO_DB);
  let s: Store;
  try { s = open(); } catch (e) { return json(503, { error: `loop.db: ${e}` }); }
  try {
    const r = s.tx(() => fn(s));
    return r instanceof Response ? r : json(202, { ok: true, id: Number(r.id) });
  } catch (e) {
    return e instanceof OperatorRefusal ? json(e.status, { error: e.message }) : json(500, { error: String(e).slice(-500) });
  } finally { s.close(); }
}
// refused: an operator-writes check that needs no loop.db, as the error response it throws (null when it passed).
function refused(check: () => unknown): Response | null {
  try { check(); return null; } catch (e) { if (e instanceof OperatorRefusal) return json(e.status, { error: e.message }); throw e; }
}
// The board's own uploads (chat-files/<topic>/): files ride only on a board chat or start.
const FILES = { fileAt: (project: string, topic: string, name: string) => !!chatFileAt(project, topic, name) };
const one = (s: Store, sql: string, ...a: (string | number | null)[]) => (s.db.query(sql).get(...a) as Row | null) ?? null;
const squadRow = (s: Store, project: string, topic: string) =>
  one(s, "SELECT * FROM squads WHERE project = ? AND topic = ?", project, topic) ?? no(409, `no squad ${project}/${topic}`);
const board = (s: Store, kind: string, payload: unknown, o: { project: string; squad?: string | null; member?: string | null }) =>
  s.requestAny(kind, payload, { ...o, by: "board" }).row;

// The board's actions that are loop requests of their own, not wishes: update is the loop's `update`
// request (board-actions-as-wishes U2), start its `squad-start` request (U6). The server types no Studio line.
const ACTIONS: Record<string, { topic: boolean }> = { update: { topic: false }, start: { topic: false } };

// close, restart, suspend, resume and reload are the loop's own wishes: the board writes them in the request's
// transaction (`by: "board"`, as the per-member Restart does), nothing goes through the Studio.
const WISH_ACTIONS: Record<string, { topic: boolean }> = { close: { topic: true }, restart: { topic: true }, suspend: { topic: true }, resume: { topic: true }, reload: { topic: false } };
const LOOP_WAIT = "already requested — waiting for the loop";
// A pending automatic restart is no reason to refuse a person's: it may wait on an ended login, theirs does not (pick.ts).
const pendingMember = (m: Row, kind: "restart" | "reload") => kind === "restart"
  ? Number(m.restart_at ?? 0) > Number(m.placed_at ?? 0) && !automaticRestart(m)
  : m.reload_at != null && Number(m.reload_at) > Number(m.reloaded_at ?? 0);
// Newest row per (squad, role, suffix), as a Restart / Reload of the squad picks it.
function wishAction(s: Store, project: string, action: string, topic: string, role: string): Response {
  const why = `board ${action}`;
  const ok = (wishes: number) => json(202, { ok: true, action, wishes });
  const live = "COALESCE(want,'') != 'gone' AND COALESCE(status,'') != 'gone'";
  if (action === "reload") {
    const studio = one(s, `SELECT * FROM members WHERE project = ? AND squad = '_studio' AND role = 'studio' AND suffix = '' AND ${live} ORDER BY id DESC LIMIT 1`, project);
    const targets = [...reloadTargets(s, project).flatMap((q) => q.members), ...(studio ? [studio] : [])];
    if (!targets.length) no(409, "nothing to reload");
    const todo = targets.filter((m) => !pendingMember(m, "reload"));
    if (!todo.length) no(409, LOOP_WAIT);
    for (const m of todo) s.wishOnce(String(m.id), "reload", { by: "board", why });
    return ok(todo.length);
  }
  const q = squadRow(s, project, topic);
  const st = String(q.status ?? "running");
  if (action === "close") {
    if (["closed", "gone"].includes(st)) no(409, `this squad is ${st}`);
    if (q.want === "gone" && !/^(failed|dropped)/.test(String(q.want_result ?? ""))) no(409, "already closing"); // a given-up close may be pressed again
    s.want("squad", `${project}/${topic}`, "gone", { by: "board", why });
    return ok(1);
  }
  if (action === "restart") {
    if (["suspended", "on-hold", "closed", "gone"].includes(st)) no(409, `this squad is ${st}`);
    const all = s.db.query(`SELECT * FROM members WHERE project = ? AND squad = ? AND ${live}`).all(project, topic) as Row[];
    if (paused(s, { project, squad: topic }) || all.some((m) => (!role || role === m.role || role === `${m.role}${m.suffix ? "-" + m.suffix : ""}`) && paused(s, m as { project: string })))
      no(409, "work is paused or resuming; use Resume before restarting");
    const targets = newestPerRole(all).filter((m) => canRestartRole(String(m.role))
      && (!role || role === m.role || role === `${m.role}${m.suffix ? "-" + m.suffix : ""}`));
    if (!targets.length) no(409, "no member of this squad can be restarted here");
    const todo = targets.filter((m) => !pendingMember(m, "restart"));
    if (!todo.length) no(409, LOOP_WAIT);
    for (const m of todo) s.wishOnce(String(m.id), "restart", { by: "board", mode: "now", why });
    return ok(todo.length);
  }
  if (action === "suspend") {
    if (["closed", "gone"].includes(st)) no(409, `this squad is ${st}`);
    if (st === "suspended") no(409, "this squad is already suspended");
    if (q.want === "suspended") no(409, "already suspending");
    s.want("squad", `${project}/${topic}`, "suspended", { by: "board", why });
    return ok(1);
  }
  if (st !== "suspended") no(409, "this squad is not suspended");
  if (q.want === "running") no(409, "already resuming");
  s.want("squad", `${project}/${topic}`, "running", { by: "board", why });
  return ok(1);
}

// Start Studio (the header, the full-screen chat, Settings › Doctor): the start the "Studio not running" card files, with
// no request row of its own. Any project on the host, even on a one-project board, because Doctor covers the whole
// host (as Check now does); a board limited to one topic refuses it.
function studioStart(b: any): Response {
  const project = b.project, source = b.source === "doctor" ? "doctor" as const : "header" as const;
  if (scope.topic) return json(403, { error: "target is outside this board's scope" });
  if (typeof project !== "string" || !NAME.test(project)) return json(400, { error: "need a project" });
  return write((s) => {
    if (!s.get("projects", { label: project })) no(404, `no project ${project} on this host`);
    const live = studioLive(s, project).state;
    const got = boardStart(s, project, Math.floor(Date.now() / 1000), { source });
    if (got === "wanted") { cache.at = 0; return json(202, { ok: true }); }
    const error = got === "removing" ? `${project} is being removed`
      : got === "already" ? (live === "starting" ? "this Studio is already starting" : live === "unclear" ? "several terminals could be this Studio — close the extra one" : "this Studio is already running")
      : `the Studio's worktree is not there — run \`ds up ${project}\` on the host`;
    // Returned, not thrown: a missing worktree's studio_start_refused event has to commit.
    return json(409, { error });
  });
}

// Studio menu U2: the Studio menu's Restart Studio (mode idle | now), Cancel restart and Reload instructions. A restart
// is the wish the "Studio not responding" card files (squad/studio.ts boardRestart), on the adopted handle; a reload
// is the reload wish on the Studio's member alone (the plain `reload` action reloads every squad too).
const RESTART_REFUSED: Record<string, string> = {
  waiting: "a restart is already waiting for the Studio to be idle", restarting: "the Studio is already restarting",
  "not running": "the Studio is not running", busy: "the Studio is starting or moving — try again once it is up",
};
function studioAction(b: any, action: string): Response {
  const project = b.project, mode = b.mode, source = b.source === "chat" ? "chat" : "header";
  if (scope.topic || (scope.project && scope.project !== project)) return json(403, { error: "target is outside this board's scope" });
  if (typeof project !== "string" || !NAME.test(project)) return json(400, { error: "need a project" });
  if (action === "studio-restart" && mode !== "idle" && mode !== "now") return json(400, { error: "need mode idle or now" });
  return write((s) => {
    if (!s.get("projects", { label: project })) no(404, `no project ${project} on this host`);
    const at = Math.floor(Date.now() / 1000);
    if (action === "studio-restart") {
      const got = boardRestart(s, project, at, mode, source);
      if (got === "removing") no(409, `${project} is being removed`);
      if (got !== "wanted" && got !== "upgraded") no(409, RESTART_REFUSED[got]!);
      cache.at = 0;
      return json(202, { ok: true, restart: got, mode });
    }
    if (action === "studio-restart-cancel") {
      const got = cancelRestart(s, project, at);
      if (got === "none") no(409, "no restart is waiting");
      if (got === "claimed") no(409, "the restart is already under way");
      cache.at = 0;
      return json(202, { ok: true });
    }
    if (studioLive(s, project).state !== "running") no(409, "the Studio is not running");
    const m = one(s, "SELECT * FROM members WHERE project = ? AND squad = '_studio' AND role = 'studio' AND suffix = '' AND COALESCE(want,'') != 'gone' AND COALESCE(status,'') != 'gone' ORDER BY id DESC LIMIT 1", project);
    if (!m) no(409, "the Studio is not running");
    if (pendingMember(m!, "reload")) no(409, LOOP_WAIT);
    s.wishOnce(String(m!.id), "reload", { by: "board", why: "board studio-reload" });
    cache.at = 0;
    return json(202, { ok: true, wishes: 1 });
  });
}

async function request(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, action, topic = "", role = "" } = pr.b;
  if (action === "studio-start") return studioStart(pr.b);
  if (action === "studio-restart" || action === "studio-restart-cancel" || action === "studio-reload") return studioAction(pr.b, action);
  const a = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : Object.hasOwn(WISH_ACTIONS, action) ? WISH_ACTIONS[action] : undefined; // not "constructor" etc.
  if (!a) return json(400, { error: `unknown action ${action}` });
  if (a.topic ? !NAME.test(topic) : topic !== "") return json(400, { error: a.topic ? "need a topic" : "no topic for this action" });
  if (role !== "" && (action !== "restart" || !NAME.test(role))) return json(400, { error: "bad role" });
  // hermes-dev-studio-mcp U1: a Start's rules live in operator-writes.ts (startFields, startCore), shared with MCP.
  if (action === "start") {
    const pre = refused(() => startFields(pr.b, "board", FILES));
    if (pre) return pre;
    return write((s) => startCore(s, pr.b, "board", FILES));
  }
  if (Object.hasOwn(WISH_ACTIONS, action)) return write((s) => wishAction(s, project, action, topic, role));
  // update: bin/loop/fulfil/update.ts runs it.
  return write((s) => {
    if (one(s, "SELECT id FROM requests WHERE kind = 'update' AND project = ? AND done_at IS NULL", project)) no(409, "already requested — an update is running");
    return board(s, "update", { by: "board" }, { project });
  });
}

async function restart(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, wt, role } = pr.b;
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || typeof wt !== "string" || !wt || wt.length > 1000
    || (role != null && !canRestartRole(role)))
    return json(400, { error: "need project, topic and a member worktree with a supported role" });
  return write((s) => {
    // A done or failed squad is still in use until archived (Restart squad restarts it too), so only a
    // parked or ended one is refused; the page's RestartMember keeps the same list.
    const st = String(squadRow(s, project, topic).status ?? "running");
    if (["suspended", "on-hold", "closed", "gone"].includes(st)) no(409, `this squad is ${st}`);
    const m = one(s, "SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC", project, topic, wt);
    if (!m || !canRestartRole(m.role) || (role != null && role !== m.role)) no(409, "this member cannot be restarted here");
    if (paused(s, m as { project: string })) no(409, "this member is paused or resuming; use Resume before restarting");
    // U153: the Restart button writes restart_at (mode now, by the board); a pending one reads back.
    // A start the loop gave up on, or a crash-capped member, is retried only by a new start wish: restart_at alone
    // does nothing there, and one left over from the failed try would refuse every later press.
    const failed = String(m!.want_result ?? "").startsWith("failed");
    const stuck = m!.want === "running" && (failed || crashCapped(s, m!));
    if (!stuck && pendingMember(m!, "restart")) no(409, LOOP_WAIT);
    if (stuck) s.want("member", String(m!.id), "running", { by: "board", why: "board restart", rearm: true, ...(failed ? {} : { payload: { why: "start" } }) });   // a capped wish was acted on: not its old prompt
    const w = s.wishOnce(String(m.id), "restart", { by: "board", mode: "now", why: "board restart" });
    return { id: w.row.id } as Row;
  });
}

// Reload of one member: the wish the loop delivers once it is idle. Refused where restart() is.
async function memberReload(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, wt } = pr.b;
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || typeof wt !== "string" || !wt || wt.length > 1000)
    return json(400, { error: "need project, topic and a member worktree" });
  return write((s) => {
    const st = String(squadRow(s, project, topic).status ?? "running");
    if (["suspended", "on-hold", "closed", "gone"].includes(st)) no(409, `this squad is ${st}`);
    const m = one(s, "SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC", project, topic, wt);
    if (!m || !canRestartRole(m.role)) return no(409, "this member cannot be reloaded here");
    if (paused(s, m as { project: string })) no(409, "this member is paused or resuming; use Resume before reloading");
    if (pendingMember(m, "reload")) no(409, LOOP_WAIT);
    const w = s.wishOnce(String(m.id), "reload", { by: "board", why: "board reload" });
    return { id: w.row.id } as Row;
  });
}

// side-loop-host U16: "Move to main" on one member of a side host files one `member-move` request; the loop asks the
// member's journal checkpoint once it is idle, pushes its branch, closes it there and starts it again on main.
async function memberMove(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, wt } = pr.b;
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || typeof wt !== "string" || !wt || wt.length > 1000)
    return json(400, { error: "need project, topic and a member worktree" });
  return write((s) => {
    const st = String(squadRow(s, project, topic).status ?? "running");
    if (["suspended", "on-hold", "closed", "gone"].includes(st)) no(409, `this squad is ${st}`);
    const m = one(s, "SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC", project, topic, wt) ?? no(409, "no such member");
    const why = moveRefusal(s, m);
    if (why) no(409, why);
    return board(s, "member-move", { id: Number(m.id) }, { project, squad: topic, member: wt });
  });
}
// Why member row `m` cannot be moved now; null = a `member-move` can be filed (shared by Move to main and Move all).
function moveRefusal(s: Store, m: Row): string | null {
  return unmovable(s, m)
    ?? (paused(s, m as { project: string }) ? "this member is paused or resuming; use Resume before moving it" : null)
    ?? (hostUnreachable(s, m.host) ? `host ${m.host} is unreachable: its fence moves its members` : null)
    ?? (openMove(s, Number(m.id)) != null ? "already requested — waiting for the loop" : null);
}

// side-loop-host U46: "Move all to main" on a draining side host: one `member-move` per member holding a seat there,
// the same request Move to main files. A member that cannot move now is named with its reason; the rest are filed.
async function hostMoveAll(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { host } = pr.b;
  if (!NAME.test(host ?? "")) return json(400, { error: "need host" });
  return write((s) => {
    const h = one(s, "SELECT status FROM hosts WHERE name = ?", host);
    if (!h || h.status !== "accepted") no(409, `no accepted host '${host}'`);
    const filed: string[] = [], refused: { member: string; why: string }[] = [];
    for (const id of [...seatMemberIds(s, host)].sort((a, b) => a - b)) {
      const m = one(s, "SELECT * FROM members WHERE id = ?", id);
      if (!m) continue;
      const label = `${m.squad}/${m.role}${m.suffix ? "-" + m.suffix : ""}`, why = m.wt ? moveRefusal(s, m) : "no worktree yet";
      if (why) { refused.push({ member: label, why }); continue; }
      board(s, "member-move", { id }, { project: String(m.project), squad: String(m.squad), member: String(m.wt) });
      filed.push(label);
    }
    cache.at = 0;
    return json(202, { ok: true, filed, refused });
  });
}

// poke: wake a squad's quiet Lead by typing into its terminal (an inbox message would sit unread).
async function poke(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic } = pr.b;
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "")) return json(400, { error: "need project and topic" });
  return write((s) => {
    const wt = String(squadRow(s, project, topic).lead_wt ?? "") || no(409, "this squad has no Lead yet");
    if (paused(s, { project, squad: topic, role: "lead", member: wt })) no(409, "the Lead is paused or resuming; use Resume before poking");
    return board(s, "poke", { text: "dev-studio board: the operator pinged you — you went quiet. Check your inbox now and carry on with your work." },
      { project, squad: topic, member: wt });
  });
}

// chat (crew-terminal-access U3): the member a chat names. topic is a squad, or `_studio` for the
// project's Studio; wt is the member's worktree. A string error when the names are malformed or
// outside this board's scope.
function chatTarget(project: unknown, topic: unknown, wt: unknown): ChatTarget | { status: number; error: string } {
  let t: ChatTarget;
  try { t = coreChatTarget(project, topic, wt); } catch (e) { if (e instanceof OperatorRefusal) return { status: e.status, error: e.message }; throw e; }
  if ((scope.project && scope.project !== t.project) || (scope.topic && scope.topic !== t.topic))
    return { status: 403, error: "target is outside this board's scope" };
  return t;
}

// GET /api/chat?project=&topic=&wt=: the member's recent turns (observed_chat) and its last 10 chats. The turns go
// through chatView (board-chat U8): a start brief is marked `start`, a machine line gets its row's `label`.
function chatGet(url: URL) {
  const q = url.searchParams, t = chatTarget(q.get("project"), q.get("topic"), q.get("wt"));
  if ("error" in t) return json(t.status, { error: t.error });
  const r = chatJson(t);
  if (!r) return json(503, NO_DB);
  return "missing" in r ? json(404, { error: noMember(t) }) : json(200, { ...r, turns: chatView(r.turns) });
}

// POST /api/chat {project, topic, wt, text, files?, live?}: one `chat` request (`live: true`: Add to turn); the loop types
// `dev-studio board, the operator says: <text>` into the member's own agent terminal once it is ready
// (fulfil/chat.ts). U19: the text may span lines (CR LF and CR become LF, tabs kept; the backend pastes
// it as one message); any other control character is refused, never flattened.
async function chatPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const t = chatTarget(pr.b.project, pr.b.topic, pr.b.wt);
  if ("error" in t) return json(t.status, { error: t.error });
  // hermes-dev-studio-mcp U1: the chat rules live in operator-writes.ts (chatFields, chatCore), shared with MCP.
  const pre = refused(() => chatFields(t, pr.b, "board", FILES));
  if (pre) return pre;
  return write((s) => chatCore(s, pr.b, "board", FILES));
}

// GET /api/feedback: the Feedback panel's drafts, notes and filed issues (board-data.ts feedbackJson).
function feedbackGet() {
  const r = feedbackJson(undefined, scope.project);
  return r ? json(200, r) : json(503, NO_DB);
}

// POST /api/feedback {action, draft|note, target?, title?, body?, why?} (ds-feedback-github-issues U4): one
// request of U3's kinds (fulfil/feedback.ts) per press. Drafts act only while in review (409 once posted,
// dismissed or posting), a note is dismissed only while not filed, and a second press on the same open
// request is 409.
const FB_ACTIONS: Record<string, string> = { post: "feedback-post", "add-to": "feedback-add-to", edit: "feedback-edit", dismiss: "feedback-dismiss", restore: "feedback-restore" };
async function feedbackPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const b = pr.b, action = String(b.action ?? ""), kind = FB_ACTIONS[action];
  if (!Object.hasOwn(FB_ACTIONS, action)) return json(400, { error: "action is one of post, add-to, edit, dismiss, restore" });
  const id = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
  const draft = id(b.draft), note = id(b.note);
  const opt = (k: string, max: number) => (b[k] == null ? undefined : typeof b[k] === "string" && b[k].length <= max ? (b[k] as string) : null);
  if (b.draft != null && draft == null || b.note != null && note == null) return json(400, { error: "draft and note are whole numbers" });
  const needDraft = action !== "restore" && !(action === "dismiss" && note != null);
  if (needDraft && draft == null) return json(400, { error: "name the draft" });
  if (!needDraft && note == null) return json(400, { error: "name the note" });
  if (action === "dismiss" && draft != null && note != null) return json(400, { error: "name a draft or a note, not both" });
  const why = opt("why", 500), title = opt("title", 300), body = opt("body", 60000);
  if (why === null || title === null || body === null) return json(400, { error: "why, title or body is too long or not text" });
  const target = id(b.target);
  if (action === "add-to" && target == null) return json(400, { error: "name the issue number to add to" });
  if (action === "edit" && title === undefined && body === undefined) return json(400, { error: "send a new title or body" });
  const project = typeof b.project === "string" && NAME.test(b.project) ? b.project : "";
  return write((s) => {
    const d = draft != null ? one(s, "SELECT id, state FROM feedback_drafts WHERE id = ?", draft) ?? no(404, `no feedback draft ${draft}`) : null;
    if (d && d.state !== "review") no(409, `draft ${draft} is ${d.state}, not in review`);
    if (note != null) {
      const n = one(s, "SELECT id, state FROM feedback_notes WHERE id = ?", note) ?? no(404, `no feedback note ${note}`);
      if (action === "restore" && n.state !== "dismissed") no(409, `note ${note} is ${n.state}, not dismissed`);
      if (action === "dismiss" && ["filed", "fixed", "closed", "dismissed"].includes(String(n.state))) no(409, `note ${note} is ${n.state}`);
    }
    const field = draft != null ? "draft" : "note", val = String(draft ?? note);
    if (one(s, `SELECT id FROM requests WHERE kind LIKE 'feedback-%' AND done_at IS NULL AND json_extract(payload, '$.' || ?) = ?`, field, Number(val))) no(409, `a request for ${field} ${val} is already open`);
    const payload: Record<string, unknown> = draft != null ? { draft } : { note };
    if (action === "add-to") payload.target = target;
    if (action === "edit") { if (title !== undefined) payload.title = title; if (body !== undefined) payload.body = body; }
    if (action === "dismiss" && why?.trim()) payload.why = why.trim();
    return board(s, kind, payload, { project });
  });
}

// POST /api/keys {project, topic, wt, keys} (U19): one `keys` request pressing 1 to KEYS_MAX named keys
// (contract.ts KEYS, or one digit or lowercase letter) in the member's terminal with no Enter added; the
// loop presses them even while the member works (fulfil/keys.ts), so Escape stops a turn and Up/Down/Enter
// or a digit picks in a menu. 409 for a paused member and while an earlier press for it is still open.
// With `draft` (the chat's Clear button, one C-c) the loop presses only while that text is still at the prompt.
async function keysPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const t = chatTarget(pr.b.project, pr.b.topic, pr.b.wt);
  if ("error" in t) return json(t.status, { error: t.error });
  const keys = pr.b.keys;
  if (!Array.isArray(keys) || !keys.length || keys.length > KEYS_MAX || !keys.every(keyOk))
    return json(400, { error: `keys: 1 to ${KEYS_MAX} of ${KEYS.join(", ")}, or one digit or lowercase letter` });
  const draft = pr.b.draft;
  if (draft !== undefined && (typeof draft !== "string" || !draft || draft.length > 500 || keys.join() !== "C-c"))
    return json(400, { error: "draft: the text at the prompt, with keys [\"C-c\"] only" });
  return write((s) => {
    const m = chatMember(s, t.project, t.topic, t.wt) ?? no(404, noMember(t));
    if (t.topic !== "_studio" && paused(s, m as { project: string })) no(409, "this member is paused or resuming");
    if (one(s, "SELECT id FROM requests WHERE kind = 'keys' AND project = ? AND member = ? AND done_at IS NULL", t.project, t.wt)) no(409, "an earlier key press is still on its way");
    return board(s, "keys", { keys, via: "board", ...(draft === undefined ? {} : { draft }) }, { project: t.project, squad: t.topic, member: t.wt });
  });
}

// POST /api/chat-cancel and /api/chat-now {project, id} (studio-chat-queued-busy U4): one `chat-cancel` or
// `chat-now` request naming a chat request that is still open; 409 once it is done or typed (or never was a chat).
// POST /api/chat-live {project, id} (Add to turn with no new text): the same for a `chat-live` request.
async function chatControl(req: Request, kind: "chat-cancel" | "chat-now" | "chat-live" | "chat-dismiss") {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const project = pr.b.project, id = pr.b.id;
  if (typeof project !== "string" || !project || typeof id !== "number" || !Number.isInteger(id) || id < 1) return json(400, { error: "project and a chat request id" });
  return write((s) => {
    const r = s.db.query("SELECT kind, project, squad, member, done_at, result FROM requests WHERE id = ?").get(id) as { kind: string; project: string; squad: string | null; member: string | null; done_at: number | null; result: string | null } | null;
    if (!r || r.kind !== "chat" || r.project !== project) no(404, "no such chat");
    if (kind === "chat-dismiss") {   // chat-multiline-send-fails U2: only a send that failed or was cancelled; a queued one has Cancel
      if (r!.done_at == null) no(409, "still queued; use Cancel");
      let res: { ok?: unknown; state?: unknown } = {};
      try { res = JSON.parse(r!.result ?? "{}") ?? {}; } catch { /* no result */ }
      if (res.ok !== false && res.state !== "cancelled") no(409, "only a failed or cancelled send can be dismissed");
      return board(s, kind, { chat: id }, { project, squad: r!.squad, member: r!.member });
    }
    if (r!.done_at != null) no(409, "already typed");
    return board(s, kind, { chat: id }, { project, squad: r!.squad, member: r!.member });
  });
}

// ---- chat files (chat-image-upload U1; text files and PDFs: markdown-file-upload-support U1) ---------------
// The shared contract with the loop (bin/loop/chat/files.ts, chat-image-upload U2): a project's files
// live in `<state root>/<label>/chat-files/<topic>/`, each named by the first 16 hex characters of its
// sha256 (a text file or PDF also by its own cleaned name) plus its extension; a `chat` row names files
// only, never a path. The folder, the name rule, the kinds and their caps are that module's, imported here.
const chatFilesRoot = (project: string) => dirname(chatFileDir(stateRoot(), project, "x")); // `<state root>/<label>/chat-files`
const CHAT_FILES_CAP = 500 * 1024 * 1024; // per project's chat-files/
const CHAT_FILES_KEEP_D = 14; // chat_files_keep_d's default
const CHAT_TMP = /^\..*\.tmp$/;
const CHAT_TYPES: Record<string, "png" | "jpg" | "webp" | "gif"> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const CHAT_EXT_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
// The Content-Type the board sends for a text file or a PDF; the file's own name (`&name=`) must then carry an
// extension of that kind.
const CHAT_NAMED_TYPES: Record<string, ChatFileKind> = { "text/plain": "text", "application/pdf": "pdf", "application/octet-stream": "archive" };
const KIND_WORD: Record<ChatFileKind, string> = { image: "an image", text: "a text file", pdf: "a PDF", archive: "an archive" };

// Why the bytes are not a text file (UTF-8, no NUL), a PDF (`%PDF-` first) or an archive (gzip, zip or tar header), or null when they are one.
function checkNamed(kind: ChatFileKind, b: Uint8Array, ext = ""): string | null {
  if (kind === "archive") {
    const at = (i: number, s: number[]) => s.every((v, k) => b[i + k] === v);
    if (ext === "zip") return at(0, [0x50, 0x4b, 0x03, 0x04]) || at(0, [0x50, 0x4b, 0x05, 0x06]) ? null : "not an archive (no zip header)";
    if (ext === "tar") return at(257, [0x75, 0x73, 0x74, 0x61, 0x72]) ? null : "not an archive (no tar header)";
    return at(0, [0x1f, 0x8b]) ? null : "not an archive (no gzip header)";
  }
  if (kind === "pdf") return [0x25, 0x50, 0x44, 0x46, 0x2d].every((v, i) => b[i] === v) ? null : "not a PDF (no %PDF- at the start)";
  if (b.includes(0)) return "not a text file (it holds a NUL byte)";
  try { new TextDecoder("utf-8", { fatal: true }).decode(b); return null; } catch { return "not a text file (not UTF-8)"; }
}

// The image type the first bytes say, or null: PNG, JPEG, GIF87a/89a, RIFF????WEBP. SVG is never one.
function sniffImage(b: Uint8Array): "png" | "jpg" | "webp" | "gif" | null {
  const at = (i: number, s: number[]) => s.every((v, k) => b[i + k] === v);
  const ascii = (i: number, s: string) => at(i, [...s].map((c) => c.charCodeAt(0)));
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (at(0, [0xff, 0xd8, 0xff])) return "jpg";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "gif";
  if (b.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  return null;
}

// A plain folder (never a symlink) at `p`, made 0700 when missing; throws ChatFolder otherwise.
class ChatFolder extends Error {}
function plainDir(p: string, make: boolean): boolean {
  let st = lstatSync(p, { throwIfNoEntry: false });
  if (!st && make) { try { mkdirSync(p, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } st = lstatSync(p, { throwIfNoEntry: false }); }
  if (!st) return false;
  if (!st.isDirectory()) throw new ChatFolder("chat-files is not a plain folder");
  return true;
}
// The topic's folder, every level under `<label>/chat-files/` checked plain; null when it is not there.
function chatDir(project: string, topic: string, make: boolean): string | null {
  const top = chatFilesRoot(project), dir = join(top, topic);
  if (make && !existsSync(join(stateRoot(), project))) mkdirSync(join(stateRoot(), project), { recursive: true, mode: 0o700 });
  return plainDir(top, make) && plainDir(dir, make) ? dir : null;
}
// The stored file's path when it is a plain file in the topic's plain folder, else null.
function chatFileAt(project: string, topic: string, name: string): string | null {
  if (!CHAT_FILE_NAME.test(name)) return null;
  try {
    const dir = chatDir(project, topic, false);
    const p = dir && join(dir, name);
    return p && lstatSync(p, { throwIfNoEntry: false })?.isFile() ? p : null;
  } catch { return null; }
}

// chat_files_keep_d through the settings read API; a bad or missing value is 14.
function chatKeepDays(project: string): number {
  try {
    const v = readGet(project, "limits.conf", "chat_files_keep_d").value ?? "";
    const n = /^\d+$/.test(v) ? Number(v) : NaN;
    return n >= 1 && n <= 365 ? n : CHAT_FILES_KEEP_D;
  } catch { return CHAT_FILES_KEEP_D; }
}

// The prune every upload runs first: over `<label>/chat-files/*/`, plain files only, a stored file older than
// chat_files_keep_d days and a temp file older than an hour go; any other file stays. Returns the bytes
// left. An error never fails the upload: it is one stderr line, and the walk goes on.
function chatPrune(project: string): number {
  const now = Date.now(), keepMs = chatKeepDays(project) * 86400_000;
  let left = 0, err = "";
  const top = chatFilesRoot(project);
  try {
    if (!plainDir(top, false)) return 0;
    for (const topic of readdirSync(top)) {
      const dir = join(top, topic);
      try {
        if (!lstatSync(dir).isDirectory()) continue;
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          try {
            const st = lstatSync(p);
            if (!st.isFile()) continue;
            const age = now - st.mtimeMs;
            if ((CHAT_FILE_NAME.test(name) && age > keepMs) || (CHAT_TMP.test(name) && age > 3600_000)) unlinkSync(p);
            else left += st.size;
          } catch (e) { err ||= `${p}: ${e}`; }
        }
      } catch (e) { err ||= `${dir}: ${e}`; }
    }
  } catch (e) { err ||= `${top}: ${e}`; }
  if (err) console.error(`board (serve): chat-files prune: ${err}`);
  return left;
}

// chat-image-upload U4: an image for the Start squad dialog names topic `_start` and no member (no squad
// exists yet): the project must be a name in this board's scope; a `wt` with it is refused.
function startTarget(project: unknown, wt: boolean): { project: string; topic: string } | { status: number; error: string } {
  if (typeof project !== "string" || !NAME.test(project) || wt) return { status: 400, error: `need a project and no member's worktree for topic ${START_TOPIC}` };
  if (scope.project && scope.project !== project) return { status: 403, error: "target is outside this board's scope" };
  return { project, topic: START_TOPIC };
}

// POST /api/chat-file?project=&topic=&wt=[&name=], body = the file's bytes. An image/* Content-Type is an
// image (any name ignored); text/plain or application/pdf needs the file's own name, whose extension must be
// of that kind. The checks run in this order and the body is read only after the header ones pass; a refused
// upload writes no file.
async function chatFilePost(req: Request, url: URL) {
  if (!sameOrigin(req)) return text(403, "forbidden origin\n");
  const q = url.searchParams, ctype = (req.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  const kind: ChatFileKind | undefined = CHAT_TYPES[ctype] ? "image" : CHAT_NAMED_TYPES[ctype];
  if (!kind) return json(415, { error: "want image/png, image/jpeg, image/webp or image/gif, text/plain, application/pdf or application/octet-stream" });
  let ext: string = CHAT_TYPES[ctype] ?? "", original = "", shown = "";
  if (kind !== "image") {
    original = q.get("name") ?? "";
    if (!original || original.length > 255) return json(400, { error: `name: ${KIND_WORD[kind]} needs its own file name (at most 255 characters)` });
    shown = original;
    const dot = original.lastIndexOf(".");
    ext = dot >= 0 ? original.slice(dot + 1).toLowerCase() : "";
    // A text file may carry any name: one without a listed text extension is stored as `<name>.txt`, so it is served as
    // text only (an SVG sent as text is `x.svg.txt` and never runs). `checkNamed` still decides whether it is text.
    if (kind === "text" && !KIND_EXTS.text.includes(ext)) { original += ".txt"; ext = "txt"; }
    if (!KIND_EXTS[kind].includes(ext)) return json(415, { error: `${shown} is not ${KIND_WORD[kind]}: want .${KIND_EXTS[kind].join(", .")}` });
  }
  const start = q.get("topic") === START_TOPIC;
  const st = start ? startTarget(q.get("project"), q.has("wt")) : null;
  const ct = start ? null : chatTarget(q.get("project"), q.get("topic"), q.get("wt"));
  if (st && "error" in st) return json(st.status, { error: st.error });
  if (ct && "error" in ct) return json(ct.status, { error: ct.error });
  const chat = ct && !("error" in ct) ? ct : null, t = (chat ?? st) as { project: string; topic: string };
  const max = KIND_MAX[kind], tooBig = { error: `${KIND_WORD[kind]} is at most ${max / 1024 / 1024} MiB` };
  if (Number(req.headers.get("Content-Length") || 0) > max) return json(413, tooBig);
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await req.arrayBuffer()); } catch { return json(413, tooBig); }
  if (bytes.length > max) return json(413, tooBig);
  if (!bytes.length) return json(400, { error: `empty body: send the ${kind === "image" ? "image" : "file"}'s bytes` });
  if (kind === "image" && sniffImage(bytes) !== ext) return json(415, { error: "not a png/jpeg/webp/gif" });
  const bad = kind === "image" ? null : checkNamed(kind, bytes, ext);
  if (bad) return json(415, { error: `${shown}: ${bad}` });
  if (!existsSync(dbPath())) return json(503, NO_DB);
  // A chat's image needs its live member; a start's (no squad yet) a project the loop knows, as the start itself.
  let live = false;
  try {
    const s = openReadOnly();
    try { live = chat ? !!chatMember(s, chat.project, chat.topic, chat.wt) : !!one(s, "SELECT 1 AS x FROM projects WHERE label = ?", t.project); }
    finally { s.close(); }
  } catch (e) { return json(503, { error: `loop.db: ${e}` }); }
  if (!live) return chat ? json(404, { error: noMember(chat) }) : json(409, { error: `no project ${t.project} on this board` });
  const name = storedChatName(createHash("sha256").update(bytes).digest("hex").slice(0, 16), ext, original);
  try {
    const left = chatPrune(t.project);
    const dir = chatDir(t.project, t.topic, true)!, p = join(dir, name);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st?.isFile()) { const now = new Date(); utimesSync(p, now, now); }
    else {
      if (left + bytes.length > CHAT_FILES_CAP) return json(507, { error: `this project's chat files are over ${CHAT_FILES_CAP / 1024 / 1024} MiB; wait for old ones to be pruned` });
      const tmp = join(dir, `.${name}.${process.pid}.tmp`);
      try { writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx" }); renameSync(tmp, p); }
      catch (e) { try { unlinkSync(tmp); } catch { /* not written */ } throw e; }
    }
  } catch (e) {
    return json(500, { error: e instanceof ChatFolder ? e.message : `storing the file: ${String(e).slice(-300)}` });
  }
  const u = new URLSearchParams({ project: t.project, topic: t.topic, name });
  return json(200, { id: name, url: `api/chat-file?${u}`, bytes: bytes.length });
}

// GET /api/chat-file?project=&topic=&name=: one stored file, never a symlink or anything outside its folder.
// No member check, so an ended member's old bubbles still show.
function chatFileGet(url: URL) {
  const q = url.searchParams, project = q.get("project"), topic = q.get("topic"), name = q.get("name") ?? "";
  if (typeof project !== "string" || !NAME.test(project) || typeof topic !== "string" || !SQUAD.test(topic))
    return json(400, { error: "need project and topic" });
  // A start's images (`_start`) belong to the project, as the start does.
  if ((scope.project && scope.project !== project) || (scope.topic && topic !== START_TOPIC && scope.topic !== topic)) return json(403, { error: "target is outside this board's scope" });
  const kind = chatFileKind(name), ext = chatFileExt(name);
  if (!kind || !ext) return json(400, { error: "bad file name" });
  const gone = kind === "image" ? "image removed\n" : "file removed\n";
  const p = chatFileAt(project, topic, name);
  if (!p) return text(404, gone);
  // The type comes from the kind tables, never a MIME lookup, so an uploaded .html is plain text. A text file
  // or PDF is sandboxed and never rendered as a page; a PDF downloads (Chrome's viewer does not run sandboxed).
  const headers: Record<string, string> = kind === "image"
    ? { "Content-Type": CHAT_EXT_TYPE[ext], "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; img-src 'self'" }
    : kind === "text"
      ? { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox" }
      : { "Content-Type": kind === "archive" ? "application/octet-stream" : "application/pdf", "Content-Disposition": `attachment; filename="${chatFileShown(name)}"`,
        "Content-Security-Policy": "default-src 'none'; sandbox" };
  let fd = -1;
  try {
    fd = openSync(p, fsc.O_RDONLY | fsc.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > KIND_MAX[kind]) return text(404, gone);
    return new Response(readFileSync(fd), { status: 200, headers: {
      ...headers, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400" } });
  } catch { return text(404, gone); }
  finally { if (fd >= 0) closeSync(fd); }
}

// GET /api/messages?project=&topic=[&wt=]: U278's read-only View of a member's (or the squad's) message rows.
// A select only: it never marks a message read, delivered or acked.
function messagesGet(url: URL) {
  const q = url.searchParams, project = q.get("project"), topic = q.get("topic"), wt = q.get("wt");
  if (typeof project !== "string" || !NAME.test(project) || typeof topic !== "string" || !SQUAD.test(topic) || (wt != null && (!wt || wt.length > 1000)))
    return json(400, { error: "need project, topic and optionally the member's worktree" });
  if ((scope.project && scope.project !== project) || (scope.topic && scope.topic !== topic)) return json(403, { error: "target is outside this board's scope" });
  const r = messagesJson({ project, topic, ...(wt ? { wt } : {}), ...(q.get("open") === "1" ? { open: true } : {}) });
  if (!r) return json(503, NO_DB);
  return "missing" in r ? json(404, { error: `no live member ${wt} in ${project}/${topic}` }) : json(200, r);
}

// GET /api/team?project=&topic=: the squad's mail for the chat's Team tab. A select only, as messagesGet is.
function teamGet(url: URL) {
  const q = url.searchParams, project = q.get("project"), topic = q.get("topic");
  if (typeof project !== "string" || !NAME.test(project) || typeof topic !== "string" || !SQUAD.test(topic))
    return json(400, { error: "need project and topic" });
  if ((scope.project && scope.project !== project) || (scope.topic && scope.topic !== topic)) return json(403, { error: "target is outside this board's scope" });
  const r = teamJson({ project, topic });
  return r ? json(200, r) : json(503, NO_DB);
}
// Both interfaces use the lifecycle store: no Studio turn, picker or imperative restart here.
async function activity(req: Request, resume: boolean) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { scope: level, project, topic, wt, role, suffix, prerequisites } = pr.b;
  if (!["project", "squad", "member"].includes(level) || typeof project !== "string" || !NAME.test(project))
    return json(400, { error: "need pause scope and project" });
  const hasMember = wt != null || role != null || suffix != null;
  if ((level === "project" && (topic != null || hasMember)) || (level !== "project" && (typeof topic !== "string" || !NAME.test(topic)))
    || (level === "squad" && hasMember) || (level === "member" && (wt != null ? typeof wt !== "string" || !wt || wt.length > 1000
      : typeof role !== "string" || !NAME.test(role) || (suffix != null && (typeof suffix !== "string" || (suffix !== "" && !NAME.test(suffix)))))))
    return json(400, { error: "identity must match the requested pause scope" });
  const validPrerequisite = (p: any) => {
    if (!p || typeof p.project !== "string" || !NAME.test(p.project)) return false;
    if (p.kind === "unit") return typeof p.squad === "string" && NAME.test(p.squad) && typeof p.slug === "string" && NAME.test(p.slug);
    return p.kind === "pr" && typeof p.ref === "string" && !!p.ref && p.ref.length <= 1000;
  };
  if (prerequisites != null && (resume || level !== "member" || !Array.isArray(prerequisites) || !prerequisites.length || !prerequisites.every(validPrerequisite)))
    return json(400, { error: "dependency wait needs tracked unit or PR references for a member" });
  if ((scope.project && scope.project !== project) || (scope.topic && (level === "project" || scope.topic !== topic)))
    return json(403, { error: "target is outside this board's scope" });
  return write((s) => {
    const target: PauseTarget = { scope: level, project, ...(level !== "project" ? { squad: topic } : {}) };
    if (level === "member") {
      const m = wt != null ? one(s, "SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC", project, topic, wt)
        : one(s, "SELECT * FROM members WHERE project = ? AND squad = ? AND role = ? AND suffix = ? ORDER BY id DESC", project, topic, role, suffix ?? "");
      if (!m || (role != null && role !== m.role) || (suffix != null && suffix !== String(m.suffix ?? ""))) no(409, "no registered member at that identity");
      const latest = one(s, "SELECT id FROM members WHERE project = ? AND squad = ? AND role = ? AND suffix = ? ORDER BY id DESC", project, topic, String(m.role), String(m.suffix ?? ""));
      if (latest?.id !== m.id) no(409, "member identity changed; refresh the board");
      target.role = String(m.role); target.suffix = String(m.suffix ?? "");
    }
    try {
      const pause = resume ? s.resume(target) : s.pause(target, { source: prerequisites ? "dependency" : "manual", prerequisites: prerequisites as Prerequisite[] | undefined, by: "board" });
      cache.at = 0;
      return json(200, { ok: true, target, pause });
    } catch (e) { no(409, e instanceof Error ? e.message : String(e)); }
  });
}

// POST /api/self-review {project}: start a self-review round (operator-writes.ts reviewCore).
async function selfReviewPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  return refused(() => reviewFields(pr.b, "board")) ?? write((s) => reviewCore(s, pr.b, "board"));
}

// POST /api/afk-review {project, squad, id, row, verdict: keep|change, text?} or {project, row, verdict: seen}: Change
// (or the whole list's Seen) in the "While you were away" list. The loop's `afk-review` request records it
// (fulfil/afk-review.ts), as `ds afk keep|change` do.
async function afkReviewPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, squad, id, row, verdict, text } = pr.b;
  // Seen is the whole list's: no squad or question, only the newest decision row it showed.
  if (verdict === "seen") {
    if (typeof project !== "string" || !NAME.test(project) || !Number.isInteger(row)) return json(400, { error: "need project and the newest row you saw" });
    return write((s) => board(s, "afk-review", { squad: "", id: "", row, verdict, by: "board" }, { project }));
  }
  if (![project, squad, id].every((v) => typeof v === "string" && NAME.test(v)) || (verdict !== "keep" && verdict !== "change"))
    return json(400, { error: "need project, squad, id and verdict keep or change" });
  if (!Number.isInteger(row)) return json(400, { error: "need the row of the decision you saw: reload the board" });
  if (text !== undefined && typeof text !== "string") return json(400, { error: "text is text" });
  if (verdict === "change" && !text?.trim()) return json(400, { error: "a change needs a line of text: what to do instead" });
  if ((text?.length ?? 0) > 2000) return json(400, { error: "the text is at most 2000 characters" });
  return write((s) => {
    const d = decisionOf(s, project, squad, id);
    if (!d) no(404, `no AFK decision '${id}' in ${project}/${squad}`);
    if (d!.id !== row) no(409, `'${id}' was decided again, look again: nothing was recorded`);
    return board(s, "afk-review", { squad, id, row, verdict, ...(verdict === "change" ? { text } : {}), by: "board" }, { project, squad });
  });
}
// POST /api/afk {project, on, for?, until?, note?, scope?}: the header's AFK switch; scope `all` switches every project
// (afk-all-projects). A time `ds afk` would refuse is a 400 here and files nothing; the loop's `afk` request does the
// switching (fulfil/afk.ts).
async function afkPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, on, for: span, until, note, scope } = pr.b;
  if (!NAME.test(project ?? "") || typeof on !== "boolean") return json(400, { error: "need project and on" });
  if ([span, until, note].some((v) => v !== undefined && typeof v !== "string")) return json(400, { error: "for, until and note are text" });
  if (scope !== undefined && scope !== "project" && scope !== "all") return json(400, { error: "scope is project or all" });
  if ((note?.length ?? 0) > 500) return json(400, { error: "the note is at most 500 characters" });
  const all = scope === "all";
  return write((s) => {
    try {
      knownProject(s, project);
      if (on) afkUntil(s, all ? ALL : project, { for: span, until }, now());
    } catch (e) { if (e instanceof AfkError) no(400, e.message); throw e; }
    return board(s, "afk", { on, ...(on ? { for: span, until, note } : {}), ...(all ? { scope } : {}), by: "board" }, { project });
  });
}

async function limitsPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, key, value, undo } = pr.b;
  if (!NAME.test(project ?? "")) return json(400, { error: "need project" });
  const shown = limitsJson(project);
  if (!shown) return json(503, NO_DB);
  const row = shown.limits.find((l) => l.key === key);
  if (typeof key !== "string" || !row) return json(400, { error: `unknown limit ${String(key).slice(0, 60)}` });
  if (row.source === "env") return json(409, { error: `${key} is set by env var ${row.env}; unset it there` });
  if (row.host) return json(400, { error: `${key} is set per host, not per project: \`ds host set <host> ${key} <value>\` (main is local)` });   // U25
  // U258: Undo puts the key back to what its last change replaced; `undo` is that change's history id.
  if (undo !== undefined) {
    if (!row.changed?.undo || row.changed.id !== undo) return json(409, { error: `${key} changed since this page loaded, or has nothing to undo; reload` });
    return write((s) => board(s, "config-undo", { file: "limits.conf", key, history: row.changed!.id }, { project }));
  }
  let v: string | null = null;
  if (value === null || value === undefined) {
    if (row.source !== "override") return json(409, { error: `${key} has no override to reset` });
  } else {
    v = String(value).trim();
    if (row.fileOnly && key === "feedback_repo") return json(400, { error: `${key} is an override: set it with \`ds config set --project ${project} limits.conf ${key} owner/name\` or the env, not here` });
    if (row.fileOnly) return json(400, { error: `${key} is set with \`ds config export --project ${project}\`, an edit and \`ds config import --project ${project} <file>\`, not here` });
    if (key === "review_risk_paths") {
      if (!v || /\s/.test(v) || v.startsWith(",") || v.endsWith(",") || v.includes(",,"))
        return json(400, { error: `${key} must be comma-separated shell globs, or -` });
    } else if (key === "review_skip_lenses") {
      // Same rule as skipLensesProblem (bin/lib/operator.ts): lowercase lens names, never correctness.
      const lenses = v === "-" ? [] : v.split(",");
      if (lenses.some((l) => !/^[a-z][a-z0-9_-]*$/.test(l)))
        return json(400, { error: `${key} must be comma-separated lowercase lens names, or -` });
      if (lenses.some((l) => l.replace(/-reviewer$/, "").replace(/-researcher$/, "") === "correctness"))
        return json(400, { error: `${key} cannot drop correctness: every review runs it` });
    } else if (key === "focus_squad") {
      // squad-priority U2: the squad menu's Make focus sends a squad name; the loop's settings write checks it is a live feature squad.
      if (!/^[A-Za-z0-9._-]{1,100}$/.test(v)) return json(400, { error: `${key} must be a squad name, or - for none` });
    } else if (key === "ticket_url") {
      const why = ticketUrlProblem(v);
      if (why) return json(400, { error: why });
    } else if (key === "watch_folders") {
      const why = watchFoldersProblem(v);
      if (why) return json(400, { error: why });
    } else if (key === "ticket_watch" || key === "ticket_watch_events") {
      const why = key === "ticket_watch" ? ticketWatchProblem(v) : ticketWatchEventsProblem(v);
      if (why) return json(400, { error: why });
    } else if (key === "briefing_time" || key === "review_time") {
      if (!/^(off|([01][0-9]|2[0-3]):[0-5][0-9])$/.test(v)) return json(400, { error: `${key} must be off or HH:MM, 24h (00:00-23:59)` });
    } else if (key === "briefing_days" || key === "review_days") {
      const DAY = "(mon|tue|wed|thu|fri|sat|sun)";
      if (!(v === "daily" || new RegExp(`^${DAY}(-${DAY})?(,${DAY}(-${DAY})?)*$`).test(v)))
        return json(400, { error: `${key} must be daily, or comma-separated mon..sun days and ranges like mon-fri, mon,wed,fri` });
    } else if (row.list ? !/^[A-Za-z0-9._,-]{1,200}$/.test(v) : row.allowed ? !row.allowed.includes(v) : !/^\d{1,15}$/.test(v))
      return json(400, { error: row.list ? `${key} must be comma-separated check names, no spaces` : row.allowed ? `${key} must be one of ${row.allowed.join(", ")}` : `${key} must be a whole number, 0 or more` });
  }
  return write((s) => board(s, "limits", { key, value: v }, { project }));
}

// Settings transfer (Import / Export in Settings): the export text, the plan, the apply.
const IMPORT_PICKS_MAX = 2000;
function importSource(b: any, project: string): { src: ImportSource } | { r: Response } {
  const hasText = typeof b.text === "string" && b.text !== "", hasFrom = typeof b.from === "string" && b.from !== "";
  if (hasText === hasFrom) return { r: json(400, { error: "give either text (an export) or from (another project)" }) };
  if (hasFrom) {
    if (!NAME.test(b.from)) return { r: json(400, { error: "bad source project" }) };
    if (b.from === project) return { r: json(400, { error: `'${project}' can't import from itself` }) };
    return { src: { project: b.from } };
  }
  return { src: { text: b.text, name: typeof b.name === "string" ? b.name.slice(0, 60) : undefined } };
}
// A board scoped to one project writes only that one; its reads cover the host.
const importTarget = (b: any): { project: string } | { r: Response } => {
  if (!NAME.test(b.project ?? "")) return { r: json(400, { error: "need project" }) };
  if (scope.project && scope.project !== b.project) return { r: json(403, { error: "project is outside this board's scope" }) };
  return { project: b.project };
};
function settingsExportGet(url: URL) {
  const project = url.searchParams.get("project") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  if (!existsSync(dbPath())) return json(503, NO_DB);
  const s = openReadOnly();
  try {
    return new Response(exportTransfer(s, project), { headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${project}-settings.txt"`, "Cache-Control": "no-store" } });
  } catch (e) { return json(e instanceof SettingsError ? 400 : 500, { error: e instanceof Error ? e.message : String(e) }); } finally { s.close(); }
}
function settingsImportGet(url: URL) {
  const project = url.searchParams.get("project") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  if (!existsSync(dbPath())) return json(503, NO_DB);
  const s = openReadOnly();
  try {
    const rows = s.db.query("SELECT label FROM projects UNION SELECT project FROM config WHERE project <> '' ORDER BY 1").all() as { label: string }[];
    return json(200, { project, projects: rows.map((r) => r.label).filter((l) => l !== project && NAME.test(l) && !isTestProject(l)) });
  } finally { s.close(); }
}
async function settingsImportPreview(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const t = importTarget(pr.b); if ("r" in t) return t.r;
  const so = importSource(pr.b, t.project); if ("r" in so) return so.r;
  if (!existsSync(dbPath())) return json(503, NO_DB);
  const s = openReadOnly();
  try { return json(200, { project: t.project, rows: planImport(s, t.project, so.src, { board: true, replace: pr.b.replace === true }) }); }
  catch (e) { return e instanceof SettingsError ? json(400, { error: e.message }) : json(500, { error: String(e).slice(-500) }); } finally { s.close(); }
}
async function settingsImportPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const t = importTarget(pr.b); if ("r" in t) return t.r;
  const so = importSource(pr.b, t.project); if ("r" in so) return so.r;
  if ("text" in so.src) try { checkExportText(so.src.text); } catch (e) { if (e instanceof SettingsError) return json(400, { error: e.message }); throw e; }
  const { picks } = pr.b;
  if (!Array.isArray(picks) || !picks.length || picks.length > IMPORT_PICKS_MAX) return json(400, { error: `picks needs 1 to ${IMPORT_PICKS_MAX} rows` });
  for (const p of picks)
    if (!p || typeof p.file !== "string" || !(IMPORT_FILES as readonly string[]).includes(p.file) || typeof p.key !== "string" || !p.key || p.key.length > 200
      || (p.expect !== undefined && p.expect !== null && typeof p.expect !== "string")) return json(400, { error: "each pick needs a file, a key and the expected current value" });
  const payload = "project" in so.src ? { from: so.src.project, picks } : { text: so.src.text, ...(so.src.name ? { name: so.src.name } : {}), picks };
  return write((s) => board(s, "settings-import", payload, { project: t.project }));
}

const WORD = /^[A-Za-z0-9._-]{1,64}$/;
const EFFORTS = ["", "minimal", "low", "medium", "high", "xhigh", "max"];
const FALLBACKS = /^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+)?)?(,[A-Za-z0-9._-]+:[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+)?)?)*$/;

async function rolesPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, role, agent, model, effort, spawn, fallbacks, plan, reset } = pr.b;
  const ret = pr.b.return;
  if (!NAME.test(project ?? "")) return json(400, { error: "need project" });
  const shown = rolesJson(project);
  if (!shown) return json(503, NO_DB);
  const row = shown.roles.find((x) => x.role === role);
  if (typeof role !== "string" || !row?.default) return json(400, { error: `unknown role ${String(role).slice(0, 60)}` });
  if (pr.b.undo !== undefined) {
    if (!row.changed?.undo || row.changed.id !== pr.b.undo) return json(409, { error: `${role} changed since this page loaded, or has nothing to undo; reload` });
    return write((s) => board(s, "config-undo", { file: "roles.conf", key: role, history: row.changed!.id }, { project }));
  }
  if (reset === true) {
    if (row.source !== "project") return json(409, { error: `${role} has no project row to reset` });
    return write((s) => board(s, "roles", { role, reset: true }, { project }));
  }
  const bad = (m: string) => json(400, { error: m });
  if (typeof agent !== "string" || !WORD.test(agent)) return bad("agent must be letters, digits, . _ -");
  if (typeof model !== "string" || !WORD.test(model)) return bad("model must be letters, digits, . _ -");
  const eff = effort === undefined || effort === null || effort === "default" ? "" : effort;
  if (typeof eff !== "string" || !EFFORTS.includes(eff)) return bad(`effort must be one of default, ${EFFORTS.slice(1).join(", ")}`);
  if (!["always", "ondemand", "elevate"].includes(spawn)) return bad("spawn must be always, ondemand or elevate");
  const fb = typeof fallbacks === "string" ? fallbacks.replace(/\s+/g, "") : fallbacks ?? "";
  if (typeof fb !== "string" || (fb !== "" && !FALLBACKS.test(fb))) return bad("fallbacks must be agent:model[:effort[:plan]][,agent:model[:effort[:plan]]...]");
  const chosenPlan = plan === undefined ? row.plan : plan === null || plan === "-" ? "" : plan;
  if (typeof chosenPlan !== "string" || (chosenPlan !== "" && !WORD.test(chosenPlan))) return bad("plan must be letters, digits, . _ - or empty for Any");
  // configurable-role-elevation U2: `return` is up, stay or "" (inherit); up never goes on an elevate row. U3: on
  // studio it moves the Studio back up through studio-move, following studio_move.
  if (ret !== undefined && ret !== null && ret !== "up" && ret !== "stay" && ret !== "") return bad("return must be up, stay or empty (inherit)");
  if (ret === "up" && spawn === "elevate") return bad(`'up' (move back up) can't go on '${role}': it is an elevate row, which never runs a terminal`);
  const extra = ret === undefined || ret === null ? {} : { return: ret };
  return write((s) => board(s, "roles", { role, agent, model, spawn, effort: eff, fallbacks: fb, plan: chosenPlan, ...extra }, { project }));
}

// skills (U230): a role's skill levels. {set: {<name>: level}} edits, {reset: true} drops the role's
// project rows. A name a shipped `required` rule pins can't change; the fulfiller checks it again.
const SKILL_LEVELS = ["on", "name-only", "user-invocable-only", "off"];
async function skillsPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, role, set, reset } = pr.b;
  if (!NAME.test(project ?? "")) return json(400, { error: "need project" });
  const shown = skillsJson(project);
  if (!shown) return json(503, NO_DB);
  const row = shown.roles.find((x) => x.role === role);
  if (typeof role !== "string" || !row) return json(400, { error: `unknown role ${String(role).slice(0, 60)}` });
  if (reset === true) {
    if (!row.override) return json(409, { error: `${role} has no project edits to reset` });
    return write((s) => board(s, "skills", { role, reset: true }, { project }));
  }
  if (!set || typeof set !== "object" || Array.isArray(set) || !Object.keys(set).length) return json(400, { error: "set needs at least one skill: level" });
  const known = new Map<string, { required: boolean; level: string; reason: string | null }>([["*", { required: false, level: row.other.level, reason: null }],
    ...[...row.skills, ...row.hooks, ...row.mcp].map((x) => [x.name, x] as [string, { required: boolean; level: string; reason: string | null }])]);
  for (const [name, level] of Object.entries(set as Record<string, unknown>)) {
    const k = known.get(name);
    if (!k) return json(400, { error: `unknown skill ${name.slice(0, 80)}` });
    if (typeof level !== "string" || !SKILL_LEVELS.includes(level) || ((name.startsWith("hook:") || name.startsWith("mcp:")) && level !== "on" && level !== "off")) return json(400, { error: `${name}: level must be ${name.startsWith("hook:") || name.startsWith("mcp:") ? "on or off" : SKILL_LEVELS.join(", ")}` });
    if (k.required && level !== k.level) return json(400, { error: `${name} is required for ${role} (${k.reason}); it can't be lowered` });
  }
  return write((s) => board(s, "skills", { role, set }, { project }));
}
// override: one member's model/account "until done" (pick.ts honours it on the next pick and the
// loop clears it once the work is done), or {clear: true} — back to auto.
async function overridePost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, wt, model, account, clear, effort, plan, scope: sc, role: rl } = pr.b;
  // U24: `scope` is member (default, needs the member's worktree), squad, role (`role` names it; default the member's) or project.
  const scope = sc == null || sc === "" ? "member" : sc;
  if (!["member", "squad", "role", "project"].includes(scope)) return json(400, { error: `unknown scope '${String(scope).slice(0, 40)}' (member, squad, role, project)` });
  if (!NAME.test(project ?? "") || (scope === "member" || scope === "squad" ? !NAME.test(topic ?? "") : topic != null && topic !== "" && !NAME.test(topic)) || (scope === "member" || scope === "role" ? typeof wt !== "string" || !wt || wt.length > 1000 : wt != null && (typeof wt !== "string" || wt.length > 1000)))
    return json(400, { error: "need project, topic and the member's worktree" });
  if (rl != null && rl !== "" && (typeof rl !== "string" || !WORD.test(rl))) return json(400, { error: "role must be letters, digits, . _ -" });
  const m = model == null || model === "" ? null : model, ac = account == null || account === "" ? null : account;
  if (clear !== true) {
    if (m === null && ac === null) return json(400, { error: "pick a model or an account (or back to auto)" });
    if ((m !== null && (typeof m !== "string" || !WORD.test(m))) || (ac !== null && (typeof ac !== "string" || ac.length > 200 || /[\x00-\x1f]/.test(ac))))
      return json(400, { error: "model must be letters, digits, . _ -; account one line" });
    for (const v of [effort, plan]) if (v != null && v !== "" && (typeof v !== "string" || !WORD.test(v))) return json(400, { error: "effort and plan must be letters, digits, . _ -" });
    if (ac !== null && plan) return json(400, { error: "a pin names an account or a plan, not both" });
  }
  return write((s) => {
    if (wt && !one(s, "SELECT 1 FROM members WHERE project = ? AND squad = ? AND wt = ?", project, topic, wt)) no(409, `no member ${wt} in ${project}/${topic}`);
    if (clear === true) {
      const target = scope === "squad" ? `${project}/${topic}` : scope === "project" ? project : scope === "role" ? `${project}/${rl || (one(s, "SELECT role FROM members WHERE wt = ?", wt) as { role?: string } | null)?.role || ""}` : wt;
      if (!one(s, "SELECT 1 FROM overrides WHERE member = ? AND COALESCE(scope, 'member') = ? AND cleared_at IS NULL", target, scope)) no(409, scope === "member" ? "this member has no override (already on auto)" : `no ${scope} override to clear`);
    }
    const sp = scope === "member" ? {} : { scope, ...(rl ? { role: rl } : {}) };
    return board(s, "override", clear === true ? { clear: true, ...sp } : { model: m, account: ac, effort: effort || null, plan: plan || null, ...sp }, { project, squad: topic || null, member: wt || null });
  });
}

// account: the operator's on/off switch for one account, host-wide (an `account` request; the loop's
// fulfiller calls accounts.ts setAccountEnabled, as `ds account` does).
async function accountPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, agent, account, enabled } = pr.b;
  const line = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\x00-\x1f]/.test(v);
  if (!NAME.test(project ?? "") || !WORD.test(agent ?? "") || !line(account) || account === "-" || typeof enabled !== "boolean")
    return json(400, { error: "need project, agent, account and enabled (true or false)" });
  return write((s) => {
    if (!one(s, "SELECT 1 FROM observed_accounts WHERE agent = ? AND account = ? UNION SELECT 1 FROM accounts WHERE agent = ? AND account = ?", agent, account, agent, account))
      no(409, `no account ${agent}:${account}`);
    return board(s, "account", { agent, account, enabled }, { project });
  });
}

// An account or grant id as the two reset routes take it: one short line.
const resetId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\x00-\x1f]/.test(v);

// account-reset (account-free-resets U4): the Use button on one free reset grant. Only a grant the
// account's stored resets (observed_accounts.resets) list as usable now, and only while no press of that
// account is still open: a double click or a second tab files nothing. The server makes the press's
// idempotency key; the loop's fulfiller passes it on every try, so a retry is the same claim.
async function accountResetPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, agent, account, grant } = pr.b;
  if (!NAME.test(project ?? "") || !WORD.test(agent ?? "") || !resetId(account) || account === "-" || !resetId(grant))
    return json(400, { error: "need project, agent, account and grant" });
  return write((s) => {
    const row = one(s, "SELECT resets FROM observed_accounts WHERE agent = ? AND account = ?", agent, account) ?? no(400, `no account ${agent}:${account}`);
    let doc: any = null;
    try { doc = JSON.parse(String(row!.resets ?? "")); } catch { /* no resets read: no grant */ }
    const g = doc?.state === "reported" && Array.isArray(doc.grants) ? doc.grants.find((x: any) => x && x.id === grant) : undefined;
    if (!g) no(400, `${agent}:${account} has no grant ${grant}`);
    if (g.usable_now !== true) no(400, `grant ${grant} of ${agent}:${account} is not usable now`);
    const open = one(s, "SELECT id FROM requests WHERE kind = 'account-reset' AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ?", agent, account);
    if (open) no(409, `a reset of ${agent}:${account} is already in progress (request #${open.id})`);
    const row2 = board(s, "account-reset", { agent, account, grant, key: crypto.randomUUID() }, { project });
    // U7: a paused or pausing project holds the request until Resume; say so in the answer.
    return paused(s, { project }) ? json(202, { ok: true, id: Number(row2.id), queued: true }) : row2;
  });
}

// account-reset-cancel: the Cancel button on an account's open press. 409 when none is open; the loop's
// fulfiller ends a waiting press and leaves a running try's outcome. No pause holds it, so a queued press can be cancelled.
async function accountResetCancelPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, agent, account } = pr.b;
  if (!NAME.test(project ?? "") || !WORD.test(agent ?? "") || !resetId(account) || account === "-")
    return json(400, { error: "need project, agent and account" });
  return write((s) => {
    if (!one(s, "SELECT id FROM requests WHERE kind = 'account-reset' AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ?", agent, account))
      no(409, `no reset of ${agent}:${account} is in progress`);
    return board(s, "account-reset-cancel", { agent, account }, { project });
  });
}

// account-reset-skip (expiring-reset-auto-use): the Skip / Auto-use again toggle on one grant. Only a grant the
// account reports; the loop's fulfiller writes the skip. No pause holds it, as none holds the auto-use.
async function accountResetSkipPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, agent, account, grant, skip } = pr.b;
  if (!NAME.test(project ?? "") || !WORD.test(agent ?? "") || !resetId(account) || account === "-" || !resetId(grant) || typeof skip !== "boolean")
    return json(400, { error: "need project, agent, account, grant and skip (true or false)" });
  return write((s) => {
    if (!reportedGrants(s).some((g) => g.agent === agent && g.account === account && g.grant.id === grant))
      no(400, `${agent}:${account} has no grant ${grant}`);
    return board(s, "account-reset-skip", { agent, account, grant, skip }, { project });
  });
}

// account-add (issue #125, U6, U9): the board's Add account files the request `ds account add` files, for the board's
// project (its Studio's worktree takes the login terminal). `dir` is checked as the CLI checks it (`~/` is $HOME).
// `host` (side-loop-host U20) logs in on that accepted side host, whose link must be up; not with `dir`.
async function accountAddPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, account } = pr.b, relogin = pr.b.relogin === true;
  let name = pr.b.name;
  const agent = pr.b.agent ?? "claude", kind = typeof agent === "string" ? findKind(agent) : null;
  if (account != null && typeof account !== "string") return json(400, { error: "account must be an account id" });
  if (!NAME.test(project ?? "") || (account == null && typeof name !== "string")) return json(400, { error: "need project and name" });
  if (!kind) return json(400, { error: "no such agent" });
  if (!kind.multi) return json(400, { error: kind.why ?? `${agent} keeps one login` });
  const host = pr.b.host == null || pr.b.host === LOCAL_HOST ? null : pr.b.host;
  if (host !== null && (typeof host !== "string" || !NAME.test(host))) return json(400, { error: "host must be a host name" });
  if (account != null && (!host || relogin || pr.b.dir)) return json(400, { error: "an account is named only for a login on a side host: give host, and leave out relogin and dir" });
  if (host && pr.b.dir) return json(400, { error: `the folder is a folder on main: leave it out to log in on ${host}` });
  let dir = pr.b.dir ?? "";
  if (relogin && (host || dir)) return json(400, { error: "a login again is made on main, in a scratch folder: leave out host and dir" });
  if (typeof dir !== "string" || dir.length > 1024 || /[\x00-\x1f]/.test(dir)) return json(400, { error: "dir must be one folder path" });
  dir = dir.trim().replace(/^~(?=\/|$)/, process.env.HOME ?? "~");
  if (dir) {
    if (!isAbsolute(dir)) return json(400, { error: `give the folder's full path, not ${dir}` });
    dir = resolve(dir);
    let isDir = false;
    try { isDir = statSync(dir).isDirectory(); } catch { /* not there */ }
    if (!isDir) return json(400, { error: `${dir} is not a folder` });
    if (kind.hasLogin(dir, process.env) === false) return json(400, { error: `${dir} has no ${kind.credentialsFile}: it is not logged in (log in there first, or add without a folder)` });
  } else if (!kind.login) return json(400, { error: `${agent} has no login command` });
  return write((s) => {
    if (!one(s, "SELECT 1 FROM projects WHERE label = ?", project)) no(409, `no project ${project}`);
    if (account != null) {
      // A login from an account's row: only what that row offers, one at a time per host, under a name made here.
      // The name is new on every press: an abandoned login leaves its folder on the side host.
      const off = addHostProblem(s, host!);
      if (off) no(409, off);
      if (!loginOffer(agent, account).some((h) => h.name === host)) no(409, `${agent}:${account} cannot be logged in on ${host}: it has a login there already, or its row does not offer it`);
      const running = one(s, "SELECT id FROM requests WHERE kind = 'account-add' AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ? AND json_extract(payload, '$.host') = ?", agent, account, host);
      if (running) no(409, `a login of ${agent}:${account} on ${host} is already in progress (request #${running.id})`);
      const stem = accountLabel(s, agent, account).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 22).replace(/-+$/, "") || "login";
      name = `${stem}-${crypto.randomUUID().slice(0, 8)}`;
    }
    // A relogin names an account that is there already (reloginTarget says why it cannot), so no taken-name test.
    const target = relogin ? reloginTarget(s, agent, name) : null;
    const bad = target ? ("error" in target ? target.error : null)
      : nameProblem(name, (s.db.query("SELECT account FROM accounts WHERE agent = ?").all(agent) as Row[]).map((r) => String(r.account)));
    if (bad) no(400, bad);
    const open = one(s, "SELECT id FROM requests WHERE kind = 'account-add' AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.name') = ?", agent, name);
    if (open) no(409, `an add or login of ${agent}:${name} is already in progress (request #${open.id})`);
    const off = host ? addHostProblem(s, host) : null;
    if (off) no(409, off);
    const row = board(s, "account-add", { agent, name, project, ...(dir ? { dir } : {}), ...(host ? { host } : {}), ...(account != null ? { account } : {}), ...(relogin ? { relogin: true } : {}), by: "board" }, { project });
    cache.at = 0; // the open add shows on the next board read, not ~2s later
    return paused(s, { project }) ? json(202, { ok: true, id: Number(row.id), queued: true }) : row;
  });
}

// account-move (issue #125, U9): the board's Move files the request `ds account move` files, with no project: the
// list is the host's. The checks are the CLI's (moveProblem); the loop checks again, and the live agent processes.
async function accountMovePost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { agent, account } = pr.b, force = pr.b.force === true;
  if (!WORD.test(agent ?? "") || typeof account !== "string" || !account || account.length > 200) return json(400, { error: "need agent and account" });
  return write((s) => {
    const bad = moveProblem(s, agent, account, force);
    if (bad) no(409, bad);
    const open = one(s, "SELECT id FROM requests WHERE kind = 'account-move' AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ?", agent, account);
    if (open) no(409, `a move of ${agent}:${account} is already in progress (request #${open.id})`);
    const row = s.requestAny("account-move", { agent, account, ...(force ? { force: true } : {}), by: "board" }, { by: "board", project: null }).row;
    cache.at = 0;
    return row;
  });
}

// side-loop-host U17: Settings → Hosts and the pending-join card. The loop runs `ds host`'s own code (fulfil/host.ts),
// which checks the host, the value and the fingerprint again.
async function hostPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { host, action, key, value, fingerprint } = pr.b;
  if (action === "doctor") return doctorPost();
  if (!NAME.test(host ?? "")) return json(400, { error: "need host" });
  if (action === "drain" || action === "undrain") {
    // U46: no request: setDrain is what `ds host drain` calls, written here with by "board" (an accepted side host only).
    return write((s) => {
      const r = setDrain(s, host, action === "drain", { by: "board" });
      if (!r.ok) return no(409, r.why);
      cache.at = 0;
      return json(200, { ok: true, host, drain: !!Number(r.host.drain ?? 0) });
    });
  }
  let kind: string, payload: Record<string, string>;
  if (action === "update") {
    kind = "host-update"; payload = { host, action };
  } else if (action === "accept" || action === "reject" || action === "remove") {
    if (action !== "remove" && (typeof fingerprint !== "string" || !fingerprint || fingerprint.length > 200)) return json(400, { error: `${action} needs the fingerprint shown` });
    kind = "host-member"; payload = { host, action, ...(action === "remove" ? {} : { fingerprint }) };
  } else if (action === "set" || action === "reset") {
    if (typeof key !== "string" || !isHostKey(key)) return json(400, { error: `unknown host key ${String(key).slice(0, 60)}` });
    if (action === "set" && FILE_ONLY_LIMITS.has(key)) return json(409, { error: `${key} is set with: ds host set ${host} ${key} <value>` });
    // The web terminal (KTD4): a browser may turn it off, never on; switching it on is a shell command on the machine.
    if (action === "set" && key === "web_terminal" && String(value ?? "").trim() !== "off") return json(409, { error: `${key} is turned on from a shell on that machine: ds host set ${host} ${key} tailscale` });
    if (action === "set" && (typeof value !== "string" || !value.trim() || value.length > 500)) return json(400, { error: "need value" });
    kind = "host-key"; payload = { host, key, ...(action === "set" ? { value: value.trim() } : {}) };
  } else return json(400, { error: "action is accept, reject, remove, set, reset, update, drain or undrain" });
  return write((s) => {
    if (!knownHost(s, host)) no(409, `no host ${host}`);
    const field = kind === "host-key" ? "key" : "action";
    const open = one(s, "SELECT id FROM requests WHERE kind = ? AND done_at IS NULL AND json_extract(payload, '$.host') = ? AND json_extract(payload, '$.' || ?) = ?", kind, host, field, payload[field]);
    if (open) no(409, `that change of ${host} is already in progress (request #${open.id})`);
    const row = s.requestAny(kind, { ...payload, by: "board" }, { by: "board", project: null }).row;
    cache.at = 0;
    return row;
  });
}

// Check now (ds-doctor U13): file one all-hosts `doctor` request, or join an unanswered one filed within the last 120 s, the
// way `askDoctor` joins. The board never runs a check; the loop's fulfiller does and writes the result the Doctor section reads.
function doctorPost() {
  return write((s) => {
    const open = one(s, "SELECT id FROM requests WHERE project IS NULL AND squad IS NULL AND kind = 'doctor' AND done_at IS NULL AND created_at > ? AND json_extract(payload, '$.host') IS NULL ORDER BY id DESC LIMIT 1", doctorCutoff());
    if (open) return open;
    const row = s.requestAny("doctor", { by: "board" }, { by: "board", project: null }).row;
    cache.at = 0;
    return row;
  });
}

// account-login-code (issue #125, U6, KTD10): the pasted code goes to a 0600 drop file the add's fulfiller reads,
// removes and types. Nothing here writes loop.db or logs, and no answer echoes the code.
async function accountLoginCodePost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { request: id, code } = pr.b;
  if (!Number.isInteger(id) || id <= 0) return json(400, { error: "need request (the add's id) and code" });
  const bad = loginCodeProblem(code);
  if (bad) return json(400, { error: bad });
  if (!existsSync(dbPath())) return json(503, NO_DB);
  const s = openReadOnly();
  let refusal: string | null = null;
  try {
    const row = one(s, "SELECT payload, result, done_at FROM requests WHERE id = ? AND kind = 'account-add'", id);
    let p: any = {}, r: any = {};
    try { p = JSON.parse(String(row?.payload ?? "{}")) ?? {}; r = JSON.parse(String(row?.result ?? "{}")) ?? {}; } catch { /* unreadable: refused below */ }
    if (!row) refusal = `no account add #${id}`;
    else if (row.done_at != null) refusal = `account add #${id} has ended`;
    else if (findKind(String(p.agent))?.login?.flow !== "paste") refusal = `account add #${id} takes no pasted code: its login is approved in the browser`;
    else if (r.state !== "waiting_login") refusal = `account add #${id} is not waiting for a code (${r.state ?? "starting"})`;
  } finally { s.close(); }
  if (refusal) return json(409, { error: refusal });
  try { dropLoginCode(stateRoot(), id, code); } catch { return json(500, { error: "could not hand the code over" }); }
  return json(202, { ok: true });
}

// leftover: a Leftovers box's Remove (archive-leftovers U4). One `leftover-remove` request; the loop checks the
// tree again and removes it when it is safe, or saved first when `fingerprint` is still the tree's (else refused).
async function leftoverRemovePost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, wt, fingerprint } = pr.b;
  const ok = typeof wt === "string" && wt.length > 0 && wt.length <= 400 && !/[\x00-\x1f]/.test(wt);
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || !ok || (fingerprint != null && !(typeof fingerprint === "string" && /^[0-9a-f]{8,64}$/.test(fingerprint))))
    return json(400, { error: "need project, topic, wt and an optional fingerprint" });
  return write((s) => {
    const row = one(s, "SELECT doc FROM squads WHERE project = ? AND topic = ?", project, topic) ?? no(404, `no squad ${project}/${topic}`);
    let list: any[] = [];
    try { list = JSON.parse(String(row!.doc ?? "{}")).leftovers ?? []; } catch { /* unreadable: no leftovers */ }
    if (!Array.isArray(list) || !list.some((l) => l && l.wt === wt)) no(404, `${project}/${topic} has no leftover ${wt}`);
    const open = one(s, "SELECT id FROM requests WHERE kind = 'leftover-remove' AND done_at IS NULL AND project = ? AND json_extract(payload, '$.wt') = ?", project, wt);
    if (open) no(409, `a removal of ${wt} is already open (request #${open.id})`);
    const r = board(s, "leftover-remove", { wt, ...(fingerprint ? { fingerprint } : {}) }, { project, squad: topic });
    // A paused squad holds the request until Resume (pause.ts actionBlock); say so in the answer.
    return paused(s, { project, squad: topic }) ? json(202, { ok: true, id: Number(r.id), queued: true }) : r;
  });
}

// unit: the ⋯ menu on a Work units row (squad-done-definition U5). One `unit-action` request; the loop's
// fulfiller (fulfil/unit-action.ts) runs cancel-unit for the unit and its open dependents, or resumes
// the squad and tells the Lead to release the unit. Cancel needs a reason; a done or cancelled unit
// cannot be cancelled; only a held unit can be released.
async function unitPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, slug, action } = pr.b;
  const why = oneLine(pr.b.why);
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || !NAME.test(slug ?? "")) return json(400, { error: "need project, topic and slug" });
  if (action !== "release" && action !== "cancel") return json(400, { error: "action is release or cancel" });
  if (why.length > 500) return json(400, { error: "reason is longer than 500 characters" });
  if (action === "cancel" && !why) return json(400, { error: "say why the unit is cancelled" });
  return write((s) => {
    squadRow(s, project, topic);
    const u = one(s, "SELECT status, hold FROM units WHERE project = ? AND squad = ? AND slug = ?", project, topic, slug) ?? no(409, `no unit ${slug} in ${project}/${topic}`);
    const st = String(u.status ?? "planned");
    if (st === "done" || st === "cancelled") no(409, `unit ${slug} is ${st}`);
    if (action === "release" && !u.hold) no(409, `unit ${slug} is not held`);
    if (one(s, "SELECT id FROM requests WHERE kind = 'unit-action' AND project = ? AND squad IS ? AND done_at IS NULL AND json_extract(payload, '$.slug') = ?", project, topic, slug))
      no(409, "already requested — waiting for the loop");
    return board(s, "unit-action", { action, slug, ...(why ? { why } : {}) }, { project, squad: topic });
  });
}

// squad-name: the board's Rename… (rename-squads-option U1). One `squad-rename` request; the loop's fulfiller
// (fulfil/squad-rename.ts) runs squad-state set-name. A live squad (not `_studio`, no close in flight), one rename
// waiting at a time, the name rule of squad/display-name.ts (the CLI's too). "" takes the name back.
async function squadNamePost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic } = pr.b;
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || typeof pr.b.name !== "string") return json(400, { error: "need project, topic and a name (empty to clear)" });
  const n = squadName(pr.b.name);
  if (!n.ok) return json(400, { error: n.error });
  return write((s) => {
    const why = renameRefusal(s, project, topic);
    if (why) no(409, why);
    if (openRename(s, project, topic)) no(409, LOOP_WAIT);
    return board(s, "squad-rename", { name: n.name }, { project, squad: topic });
  });
}

// plan: "Take back approval" on the squad's Plans list (hold-cancels-queue-undo-approval U3). One `plan-revoke`
// request; the loop's fulfiller (fulfil/plan-revoke.ts) runs squad-state revoke-plan. The plan must be one of
// this squad's plan files and still approved; one request may wait per plan; a reason is required.
async function planPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, plan } = pr.b;
  const why = oneLine(pr.b.why);
  if (!NAME.test(project ?? "") || !NAME.test(topic ?? "") || typeof plan !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*-plan\.md$/.test(plan) || plan.length > 200)
    return json(400, { error: "need project, topic and a plan file name" });
  if (!why) return json(400, { error: "say why the approval is taken back" });
  if (why.length > 500) return json(400, { error: "reason is longer than 500 characters" });
  if (pr.b.keep_started !== undefined && typeof pr.b.keep_started !== "boolean") return json(400, { error: "keep_started is true or false" });
  return write((s) => {
    squadRow(s, project, topic);
    if (!plan.startsWith(topic + "-")) no(409, `${plan} is not a plan of ${project}/${topic}`);
    let doc: any = {};
    try { doc = squadDoc(s, project, topic) ?? {}; } catch { /* a doc that won't parse reads as no approvals */ }
    if (!approvedPlans(s.root, doc.approved_plans, join(s.root, project, "squads", plan))) no(409, `${plan} is not approved`);
    if (one(s, "SELECT id FROM requests WHERE kind = 'plan-revoke' AND project = ? AND squad IS ? AND done_at IS NULL AND json_extract(payload, '$.plan') = ?", project, topic, plan))
      no(409, "already requested — waiting for the loop");
    return board(s, "plan-revoke", { plan, why, ...(pr.b.keep_started ? { keep_started: true } : {}) }, { project, squad: topic });
  });
}

// proposal: "Dismiss" on a squad's proposed fix (dismiss-proposed-fixes U2). One `proposal-dismiss` request; the
// loop's fulfiller (fulfil/proposal-dismiss.ts) runs dismiss-fix.sh. The proposal must be open (not spawned or
// dismissed); one request may wait per proposal; the reason is optional (the command says "not now"). Topic "" is the
// project's own proposal (squad-proposal-handoff U10): the request's squad is "" too, so the pending checks match it.
async function proposalPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const { project, topic, id } = pr.b;
  const why = oneLine(pr.b.why);
  if (!NAME.test(project ?? "") || typeof topic !== "string" || (topic !== "" && !NAME.test(topic)) || typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.length > 100)
    return json(400, { error: "need project, topic (\"\" for the project's own proposal) and a proposal id" });
  if (why.length > 500) return json(400, { error: "reason is longer than 500 characters" });
  return write((s) => {
    let p: any;
    if (topic === "") {
      if (!one(s, "SELECT 1 AS x FROM projects WHERE label = ?", project)) no(409, `no project ${project} on this board`);
      p = projectProposal(s.db, project, id);
      if (!p) no(400, `no project proposal ${id} on ${project}`);
    } else {
      squadRow(s, project, topic);
      let doc: any = {};
      try { doc = squadDoc(s, project, topic) ?? {}; } catch { /* a doc that won't parse has no proposals */ }
      p = (Array.isArray(doc.proposed_squads) ? doc.proposed_squads : []).find((x: any) => x?.id === id);
      if (!p) no(400, `no proposal ${id} on ${project}/${topic}`);
    }
    if (!openProposal(p)) no(409, `proposal ${id} is already ${p.status}`);
    if (one(s, "SELECT id FROM requests WHERE kind = 'proposal-dismiss' AND project = ? AND squad IS ? AND done_at IS NULL AND json_extract(payload, '$.id') = ?", project, topic, id))
      no(409, "already requested — waiting for the loop");
    if (startingProposal(s, project, { topic, id })) no(409, `already starting proposal ${id}`);
    return board(s, "proposal-dismiss", { id, why }, { project, squad: topic });
  });
}

// POST /api/answer {project, topic, id, answer, since?}: the rules live in operator-writes.ts (answerFields,
// answerCore; hermes-dev-studio-mcp U1), shared with MCP.
async function answer(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const pre = refused(() => answerFields(pr.b, "board"));
  if (pre) return pre;
  return write((s) => answerCore(s, pr.b, "board"));
}

// --- read routes (GET) ---------------------------------------------------------------------------
// loop.db only (bin/board/board-data.ts, read-only per request): no command, no state file. The one file
// read is the page itself and the app icons beside it; GET /lavish/<key> may file a `lavish` request (a write, through write()).

// The page's fingerprint (U7): a hash of web/board.html, read per call (the file is small; a `git pull` that changes it
// changes the fingerprint at once). It rides in the served page (<meta name="page-version">) and in /board.json
// (`page_version`), so an open tab sees that the server's page code moved and offers a reload.
const readPage = () => readFileSync(page).toString();
function pageVersion(): string {
  try { return createHash("sha1").update(readPage()).digest("hex").slice(0, 12); } catch { return ""; }
}
function withPageVersion(html: string): string {
  const meta = `<meta name="page-version" content="${pageVersion()}">`;
  return html.includes("</head>") ? html.replace("</head>", `${meta}</head>`) : meta + html;
}
function withVersionField(body: string): string { return body.endsWith("}") ? `${body.slice(0, -1)},"page_version":"${pageVersion()}"}` : body; }

// The board as a Home Screen app: each board port is its own origin, so each project's board is its own app.
// The colours are the page's --bg and --panel.
const APP_NAME = scope.project || "dev-studio";
const ICON_SIZES = [180, 192, 512];
const MANIFEST = JSON.stringify({
  name: scope.project ? `dev-studio · ${scope.project}` : "dev-studio", short_name: APP_NAME,
  start_url: "/", scope: "/", display: "standalone", background_color: "#0f1115", theme_color: "#151920",
  icons: ICON_SIZES.map((n) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: n === 180 ? "any" : "any maskable" })),
});
// Safari offers this as the app's name; without it, the tab title with its counts.
function withAppTitle(html: string): string {
  const name = APP_NAME.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return html.replace('<meta name="apple-mobile-web-app-title" content="dev-studio">', () => `<meta name="apple-mobile-web-app-title" content="${name}">`);
}
function iconGet(size: string): Response {
  try {
    return new Response(readFileSync(join(dirname(page), `icon-${size}.png`)),
      { headers: { "Content-Type": "image/png", "Cache-Control": "max-age=86400" } });
  } catch { return text(404, "not found\n"); }
}

const { cache, render } = reuse(CACHE_MS, () => {
  try { return { status: 200, body: JSON.stringify(buildBoard(scope.project, scope.topic)) }; }
  catch (e) { return { status: 500, body: JSON.stringify({ error: String(e).slice(-2000) }) }; }
});

function limitsGet(url: URL) {
  const project = url.searchParams.get("project") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  const r = limitsJson(project);
  return r ? json(200, r) : json(503, NO_DB);
}

function hostsGet(url: URL) {
  const project = url.searchParams.get("project") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  const r = hostsJson(project);
  return r ? json(200, r) : json(503, NO_DB);
}

function mcpClientsGet() {
  const r = mcpClientsJson();
  return r ? json(200, r) : json(503, NO_DB);
}

// POST /api/mcp-client-remove {name}: take a client off the list (hermes-dev-studio-mcp U5). Its token fails on its next
// call. There is no add: a token is shown once, in a terminal (`ds mcp client add`).
async function mcpClientRemovePost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const name = pr.b?.name;
  if (clientNameProblem(name)) return json(400, { error: "need a client name" });
  return write((s) => {
    const r = removeClient(s, name, { by: "board" });
    return r.ok ? json(200, { ok: true, name }) : json(404, { error: r.why });
  });
}

function briefingGet(url: URL) {
  const project = url.searchParams.get("project") ?? "", date = url.searchParams.get("date") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(400, { error: "date must be YYYY-MM-DD" });
  const b = briefingJson(project, date);
  if (b === null) return json(404, { error: `no brief for ${date}` });
  return json(200, { project, date, markdown: b.markdown, prs: b.prs });
}

function closedSquadGet(req: Request, url: URL) {
  const project = url.searchParams.get("project") ?? "", file = url.searchParams.get("file") ?? "";
  if (!NAME.test(project) || !file) return json(400, { error: "need project and file" });
  if (scope.project && scope.project !== project) return json(403, { error: "project is outside this board's scope" });
  const r = closedSquadJson(project, file);
  return r ? compressed(req, "closed", JSON.stringify(r), 200, JSON_HEADERS) : json(404, { error: "no such closed squad" });
}
function prerequisitesGet(req: Request) {
  const r = prerequisitesJson(scope.project);
  return r ? compressed(req, "prerequisites", JSON.stringify(r), 200, JSON_HEADERS) : json(503, NO_DB);
}

function skillsGet(url: URL) {
  const project = url.searchParams.get("project") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  const r = skillsJson(project);
  return r ? json(200, r) : json(503, NO_DB);
}
function rolesGet(url: URL) {
  const project = url.searchParams.get("project") ?? "";
  if (!NAME.test(project)) return json(400, { error: "need project" });
  const r = rolesJson(project);
  return r ? json(200, r) : json(503, NO_DB);
}

// GET /api/events: one page of the event log (the parameters are in the header). `sev` keeps one
// colour, `kind` one kind, `cat` one category; `squad` takes `_studio`, `member` needs `squad`; `q` is
// search text (an empty one is no search).
const KIND = /^[a-z0-9_-]{1,40}$/;
// The project a request names: the board's own, or any on a host-wide board; 403 outside the scope.
function eventsProject(q: URLSearchParams): { project: string } | { r: Response } {
  const project = q.get("project");
  if (project == null || project === "") return { project: scope.project };
  if (!NAME.test(project)) return { r: json(400, { error: "bad project" }) };
  if (scope.project && scope.project !== project) return { r: json(403, { error: "project is outside this board's scope" }) };
  return { project };
}
function eventsGet(url: URL) {
  const q = url.searchParams;
  const squad = q.get("squad") ?? "", hide = (q.get("hide") ?? "").split(",").filter(Boolean);
  const sev = q.get("sev") ?? "", kind = q.get("kind") ?? "", cat = q.get("cat") ?? "", member = q.get("member");
  const flag = (k: string, v: string) => q.get(k) == null || q.get(k) === v;
  if (squad && !SQUAD.test(squad)) return json(400, { error: "bad squad" });
  if (!flag("nosquad", "1")) return json(400, { error: "bad nosquad: 1 only" });
  if (squad && q.get("nosquad")) return json(400, { error: "squad and nosquad exclude each other" });
  if (member != null && (!member || member.length > 1000 || /[\x00-\x1f\x7f-\x9f]/.test(member))) return json(400, { error: "bad member" });
  if (member != null && !squad) return json(400, { error: "member needs squad" });
  if (hide.some((k) => !KIND.test(k))) return json(400, { error: "bad hide" });
  if (sev && !["bad", "wait", "ok"].includes(sev)) return json(400, { error: "bad sev" });
  if (kind && !KIND.test(kind)) return json(400, { error: "bad kind" });
  if (cat && !isCat(cat)) return json(400, { error: "bad cat" });
  if (!flag("noise", "hide")) return json(400, { error: "bad noise: hide only" });
  if (!flag("lists", "0")) return json(400, { error: "bad lists: 0 only" });
  for (const k of ["before", "after", "until", "limit"]) if (q.get(k) != null && intParam(q, k) == null) return json(400, { error: `bad ${k}` });
  if (q.get("until") != null && q.get("after") != null) return json(400, { error: "until and after exclude each other" });
  const text = q.get("q") ?? "";
  if (text.length > 100 || /[\x00-\x1f\x7f-\x9f]/.test(text)) return json(400, { error: "bad q: 1-100 characters, no control characters" });
  if (text && q.get("after") != null) return json(400, { error: "q and after exclude each other: a search pages back with before" });
  const p = eventsProject(q);
  if ("r" in p) return p.r;
  const r = eventsPage({
    project: p.project, squad, nosquad: q.get("nosquad") === "1", ...(member != null ? { member } : {}), cat, noise: q.get("noise") === "hide",
    before: intParam(q, "before"), after: intParam(q, "after"), until: intParam(q, "until"), limit: intParam(q, "limit") ?? 50,
    hide, sev, kind, lists: q.get("lists") !== "0", ...(text ? { q: text } : {}),
  });
  return r ? json(200, r) : json(503, NO_DB);
}

// GET /api/events/lists[?project=<label>][&squad=<slug>]: the pickers' squads (live/closed), the
// picked squad's crew, the categories, the kinds and the noise kinds.
function eventsListsGet(url: URL) {
  const q = url.searchParams, squad = q.get("squad") ?? "";
  if (squad && !SQUAD.test(squad)) return json(400, { error: "bad squad" });
  const p = eventsProject(q);
  if ("r" in p) return p.r;
  const r = eventsLists({ project: p.project, ...(squad ? { squad } : {}) });
  return r ? json(200, r) : json(503, NO_DB);
}

// GET /api/questions?squad=<slug>&status=answered&before=<seq>&limit=<n>: a squad's past answers, with choices, suggestion, why and doc_path.
function questionsGet(url: URL) {
  const q = url.searchParams;
  const squad = q.get("squad") ?? "", project = q.get("project") || scope.project;
  if (!NAME.test(squad) || !NAME.test(project)) return json(400, { error: "need squad (and project on a host-wide board)" });
  if ((q.get("status") ?? "answered") !== "answered") return json(400, { error: "status: answered only" });
  const r = questionsPage({ project, squad, before: intParam(q, "before"), limit: intParam(q, "limit") ?? 50 });
  return r ? json(200, r) : json(503, NO_DB);
}

// GET /api/asked?project=&squad=&state=all|waiting|new|answered&before=<activity>:<id>&limit=<n>: the operator's
// questions with their answers (agent-question-inbox U1); a read, it never marks anything seen.
function askedGet(url: URL) {
  const q = url.searchParams, project = q.get("project") || scope.project, squad = q.get("squad") ?? "";
  if ((project && !NAME.test(project)) || (squad && !isAskSquad(squad))) return json(400, { error: "bad project or squad" });
  if (scope.project && scope.project !== project) return json(403, { error: "project is outside this board's scope" });
  if (q.get("limit") != null && intParam(q, "limit") == null) return json(400, { error: "bad limit" });
  const r = askedJson({ ...(project ? { project } : {}), ...(squad ? { squad } : {}), state: q.get("state") || undefined, before: q.get("before") || undefined, limit: intParam(q, "limit") ?? 50 });
  if (!r) return json(503, NO_DB);
  return "error" in r ? json(400, { error: r.error }) : json(200, r);
}
// POST /api/ask {project, squad, role?, text}: one question to a running member (operator-writes.ts askCore), 202 {ok, id: message id}.
// {follow_up: <answer id>, text, project?, squad?, role?}: a follow-up to that answer's member; a scoped board fills in
// its own project and squad, so a thread outside the scope is refused by askCore's thread check.
async function askPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  const b = pr.b && pr.b.follow_up != null ? { ...pr.b, project: pr.b.project ?? (scope.project || null), squad: pr.b.squad ?? pr.b.topic ?? (scope.topic || null) } : pr.b;
  if ((scope.project && scope.project !== b.project) || (scope.topic && scope.topic !== (b.squad ?? b.topic))) return json(403, { error: "target is outside this board's scope" });
  const pre = refused(() => askFields(b, "board"));
  if (pre) return pre;
  return write((s) => askCore(s, b, "board"));
}
// POST /api/asked-seen {project?, ids}: the operator saw the answers to these questions; 200 {seen, new_answers}.
async function askedSeenPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  if (scope.project && pr.b.project != null && scope.project !== pr.b.project) return json(403, { error: "project is outside this board's scope" });
  const pre = refused(() => seenFields(pr.b, "board"));
  if (pre) return pre;
  return write((s) => json(200, seenCore(s, scope.project ? { ...pr.b, project: scope.project } : pr.b, "board")));
}
// POST /api/asked-clear {project?, squad?, ids?, restore?, answered?, keep?}: the operator clears question cards (or brings
// them back); 200 {cleared|restored, new_answers}. A squad board clears only its own squad's cards.
async function askedClearPost(req: Request) {
  const pr = await readPost(req);
  if ("r" in pr) return pr.r;
  if (scope.project && pr.b.project != null && scope.project !== pr.b.project) return json(403, { error: "project is outside this board's scope" });
  if (scope.topic && pr.b.squad != null && scope.topic !== pr.b.squad) return json(403, { error: "squad is outside this board's scope" });
  const pre = refused(() => clearFields(pr.b, "board"));
  if (pre) return pre;
  const b = { ...pr.b, ...(scope.project ? { project: scope.project } : {}), ...(scope.topic ? { squad: scope.topic } : {}) };
  return write((s) => json(200, clearCore(s, b, "board")));
}

// GET /api/stream?after=<id>: the event log as server-sent events (one `data:` per events row, its id
// the event id, so a reconnecting EventSource resumes after Last-Event-ID). Polls loop.db each second;
// a comment line every 5 s keeps the connection (and Bun's idle timer) alive.
function stream(req: Request, url: URL) {
  const from = req.headers.get("Last-Event-ID") ?? url.searchParams.get("after") ?? "";
  let after = /^\d+$/.test(from) ? Number(from) : eventsAfter(scope.project, null, 0)?.last ?? 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const enc = new TextEncoder();
  return new Response(new ReadableStream({
    start(c) {
      let ticks = 0;
      const send = (s: string) => { try { c.enqueue(enc.encode(s)); } catch { clearInterval(timer); } };
      const poll = () => {
        for (let more = true; more;) {
          const evs = eventsAfter(scope.project, after, 200)?.events ?? [];
          for (const e of evs) { send(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`); after = Number(e.id); }
          more = evs.length === 200;
        }
        if (++ticks % 5 === 0) send(": keepalive\n\n");
      };
      send("retry: 3000\n\n");
      poll();
      timer = setInterval(poll, 1000);
    },
    cancel() { clearInterval(timer); },
  }), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" } });
}

// A page that reloads itself until Lavish answers (the loop starts it on its next tick).
const waitPage = (why: string) => new Response(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3">
<title>Starting Lavish</title><body style="font:15px system-ui;margin:2em">Lavish is starting (${why}); this page reloads until it is up.</body>`,
  { status: 202, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });

// GET /api/unit-pictures?project=&topic=&unit= -> {pictures: [{name, url}]}: what the unit's Builder attached
// (bin/lib/unit-pictures.ts); each url is a `/page/` path, so its path rules hold for the bytes.
function unitPicturesGet(url: URL) {
  const q = url.searchParams, project = q.get("project") ?? "", topic = q.get("topic") ?? "", unit = q.get("unit") ?? "";
  if (!NAME.test(project) || !SQUAD.test(topic) || !NAME.test(unit)) return json(400, { error: "need project, topic and unit" });
  if ((scope.project && scope.project !== project) || (scope.topic && scope.topic !== topic)) return json(403, { error: "target is outside this board's scope" });
  const base = ["page", project, "pages", topic, "pictures", unit].map(encodeURIComponent).join("/");
  return json(200, { pictures: listPictures(stateRoot(), project, topic, unit).map((name) => ({ name, url: `${base}/${encodeURIComponent(name)}` })) });
}

// GET /page/<label>/pages/<topic>/<path> -> one saved copy of a review page (or a css, js, image or font file it
// links, by extension) from `<state root>/<label>/pages/<topic>/`, read-only (bin/board/saved-pages.ts). Served
// under that path so a page's relative links resolve; its scripts run in an opaque origin (CSP sandbox), so they
// cannot call this board's API.
function pageGet(url: URL) {
  let seg: string[];
  try { seg = url.pathname.slice("/page/".length).split("/").map(decodeURIComponent); } catch { return text(404, "not found\n"); }
  const [project, pages, topic, ...rest] = seg;
  if (pages !== "pages" || !NAME.test(project ?? "") || !SQUAD.test(topic ?? "")) return text(404, "not found\n");
  if ((scope.project && scope.project !== project) || (scope.topic && scope.topic !== topic)) return json(403, { error: "target is outside this board's scope" });
  const f = servePage(stateRoot(), project, topic, rest);
  if (!f) return text(404, "not found\n");
  return new Response(f.bytes, { status: 200, headers: { "Content-Type": f.type, "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox allow-scripts", "Cache-Control": "no-store" } });
}

// HTML-escape one value printed into a page the server writes.
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// The session `key` as /review/<key> may show it, with the file at `path` under its folder (default: the page
// itself, which must be servable: of an allowed type, no symlinked folder), or null.
function reviewable(key: string, path?: string[]) {
  const t = reviewTarget(key, scope);
  const f = t ? serveReview(t.file, t.root, t.worktree, path ?? [t.name]) : null;
  return t && f ? { t, f } : null;
}

// The wrapper's "Open in Lavish" button. It writes only text (textContent), and retries while Lavish starts.
const OPEN_SCRIPT = `
const b = document.getElementById("open"), m = document.getElementById("msg");
let tries = 0, timer, loop = 0;
// Ends any retry loop: its pending timer, and the answer to a request still in flight.
const stop = () => { clearTimeout(timer); tries = 0; loop++; };
const say = (t) => { m.textContent = t; m.hidden = !t; };
const reset = () => { b.disabled = false; b.textContent = "Open in Lavish"; };
async function go() {
  const mine = loop;
  try {
    const r = await fetch("/api/lavish-reopen", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: b.dataset.key }) });
    const t = await r.text();
    if (mine !== loop) return;
    let j = {};
    try { j = JSON.parse(t); } catch { /* a plain-text refusal */ }
    if (r.status === 200 && j.url) { location.assign(j.url); return; }
    if (j.starting && ++tries < 40) { say("Starting Lavish…"); timer = setTimeout(go, 3000); return; }
    say(j.starting ? "Lavish did not start; try again." : j.error || t || "failed: " + r.status);
  } catch (e) { if (mine !== loop) return; say("not sent: " + (e.message || e)); }
  reset();
}
b.addEventListener("click", () => { stop(); b.disabled = true; b.textContent = "Opening…"; say(""); go(); });
// Back from the editor: a page the browser kept still shows "Opening…".
addEventListener("pageshow", (e) => { if (e.persisted) { stop(); reset(); say(""); } });
`;

// GET /review/<key> -> the page of one Lavish session in a plain view (lavish-legacy-document-opening U1): a one-line
// top bar (the page name, "review running" or "review ended") over an iframe of
// GET /review/<key>/file/<name>, which serves the page and the files beside it (saved-pages.ts `serveReview`:
// the session's folder and below, allowed types, no symlink, sandboxed like /page/). The session must belong to
// a squad in this board's scope (board-data.ts `reviewTarget`) and its file must be there; anything else is 404.
function reviewGet(url: URL) {
  let seg: string[];
  try { seg = url.pathname.slice("/review/".length).split("/").map(decodeURIComponent); } catch { return text(404, "not found\n"); }
  const [key, sub, ...rest] = seg;
  const shown = reviewable(key ?? "", sub === "file" ? rest : undefined);
  if (!shown) return text(404, "not found\n");
  const { t, f } = shown;
  if (sub === "file") {
    return new Response(f.bytes, { status: 200, headers: { "Content-Type": f.type, "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox allow-scripts", "Cache-Control": "no-store" } });
  }
  if (sub !== undefined) return text(404, "not found\n");
  const name = esc(t.name), state = t.status === "ended" ? "review ended" : "review running";
  const src = esc(`/review/${encodeURIComponent(key)}/file/${encodeURIComponent(t.name)}`);
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title>
<style>
html, body { margin: 0; height: 100%; }
body { display: flex; flex-direction: column; font: 15px system-ui, sans-serif; background: #fff; color: #111; }
header { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 0 12px; border-bottom: 1px solid #ddd; box-sizing: border-box; }
.name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.state { flex: none; color: #555; font-size: 13px; }
button { flex: none; min-height: 44px; padding: 0 12px; font: inherit; color: inherit; background: none; border: 1px solid #bbb; border-radius: 6px; cursor: pointer; }
button:disabled { opacity: .6; cursor: default; }
.msg { margin: 0; padding: 8px 12px; font-size: 13px; border-bottom: 1px solid #ddd; overflow-wrap: anywhere; }
iframe { flex: 1; min-height: 0; width: 100%; border: 0; display: block; }
@media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } header, .msg { border-color: #333; } button { border-color: #555; } .state { color: #aaa; } }
</style></head><body>
<header><span class="name" title="${name}">${name}</span><span class="state">${esc(state)}</span><button id="open" type="button" data-key="${esc(key)}">Open in Lavish</button></header>
<p class="msg" id="msg" role="status" hidden></p>
<iframe src="${src}" title="${name}" sandbox="allow-scripts"></iframe>
<script nonce="${nonce}">${OPEN_SCRIPT}</script>
</body></html>
`, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; script-src 'nonce-${nonce}'; connect-src 'self'`, "Cache-Control": "no-store" } });
}

// GET /lavish/<key> -> 302 to that Lavish review page; when Lavish is down, one `lavish` request.
async function lavish(key: string) {
  if (!/^[0-9a-f]{16}$/.test(key)) return text(404, "not found\n");
  const url = lavishUrl(key) ?? "";
  if (!/^https?:\/\//.test(url)) return text(404, "no such Lavish session\n");
  const port = new URL(url).port || "80";
  if (await lavishUp(port)) return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
  const { r, id } = askLavishStart(port);
  return r.status === 202 ? waitPage(`request ${id}`) : r;
}

// One open `lavish` request asks the loop to start Lavish (202 and its id), or why it could not be filed.
function askLavishStart(port: string) {
  let id = 0;
  const r = write((s) => {
    const open = one(s, "SELECT * FROM requests WHERE kind = 'lavish' AND done_at IS NULL ORDER BY id LIMIT 1");
    const row = open ?? board(s, "lavish", { port: Number(port) }, { project: scope.project || "" });
    id = Number(row.id);
    return row;
  });
  return { r, id };
}

// POST /api/lavish-reopen {key} (lavish-legacy-document-opening U2): the editor URL of a session /review/<key>
// shows. Lavish never shows an ended session, so the board reopens it first: server-side with no Origin
// header, which Lavish accepts.
async function lavishReopen(req: Request): Promise<Response> {
  const p = await readPost(req);
  if ("r" in p) return p.r;
  const t = typeof p.b.key === "string" ? reviewable(p.b.key)?.t : undefined;
  const url = t?.url ?? "";
  if (!t || !/^https?:\/\//.test(url)) return json(404, { error: "no such review page" });
  const port = new URL(url).port || "80";
  if (!(await lavishUp(port))) {
    const { r, id } = askLavishStart(port);
    return r.status === 202 ? json(202, { starting: true, id }) : r;
  }
  if (t.status !== "ended") return json(200, { url });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: t.file, reopen: true }), redirect: "error", signal: AbortSignal.timeout(10_000) });
    const b: any = await res.json().catch(() => null);
    const opened = String(b?.url ?? "");
    if (res.ok && b?.status !== "user-ended" && /^https?:\/\//.test(opened)) return json(200, { url: opened });
    return json(502, { error: `Lavish would not reopen it: ${b?.error ?? b?.status ?? `HTTP ${res.status}`}` });
  } catch (e) { return json(502, { error: `Lavish did not answer: ${(e as Error).message || e}` }); }
}

// remove-project U4: the board's half of `ds remove-project`. The refusal for a label this board may not
// remove, or null.
function removalRefusal(project: unknown): Response | null {
  if (typeof project !== "string" || !validLabel(project)) return json(400, { error: invalidLabel(String(project ?? "")).text });
  return scope.topic || (scope.project && scope.project !== project) ? json(403, { error: "target is outside this board's scope" }) : null;
}
function removalGet(url: URL): Response {
  const project = url.searchParams.get("project") ?? "";
  const refused = removalRefusal(project);
  if (refused) return refused;
  if (!existsSync(dbPath())) return json(503, NO_DB);
  let s: Store | null = null;
  try {
    s = openReadOnly();
    return json(200, { project, blockers: removalBlockers(s, project), removing: openRemoval(s, project),
      archive_hint: archiveHint(s.root, project), record_cmd: removalRecordCmd(s.root, project), boards: otherBoards(s, project) });
  } catch (e) { return json(503, { error: `loop.db: ${e}` }); }
  finally { s?.close(); }
}
// What the Archive confirm warns about (squad/archive-warns.ts). Read-only.
async function closeCheckGet(url: URL): Promise<Response> {
  const project = url.searchParams.get("project") ?? "", topic = url.searchParams.get("topic") ?? "";
  if (!NAME.test(project) || !NAME.test(topic)) return json(400, { error: "bad project or topic" });
  if (!existsSync(dbPath())) return json(503, NO_DB);
  let s: Store | null = null;
  try {
    s = openReadOnly();
    return json(200, { warnings: await archiveWarnings(s, project, topic) });
  } catch (e) { return json(503, { error: `loop.db: ${e}` }); }
  finally { s?.close(); }
}
async function removalPost(req: Request): Promise<Response> {
  const p = await readPost(req);
  if ("r" in p) return p.r;
  const { project, confirm } = p.b;
  const refused = removalRefusal(project);
  if (refused) return refused;
  if (confirm !== project) return json(409, { error: `type the project's name, ${project}, to confirm` });
  return write((s) => {
    const open = openRemoval(s, project);
    if (open !== null) no(409, `already removing ${project} (request ${open})`);
    const blocked = blockedText(s, project);
    if (blocked) no(409, blocked);
    return s.requestAny("remove-project", { label: project, by: "board" }, { by: "board" }).row;
  });
}

async function get(req: Request, url: URL, server: Server<any>) {
  if (url.pathname === "/api/stream") return stream(req, url);
  const path = url.pathname;
  if (path === "/terminal" || path.startsWith("/terminal.") || path === "/terminal-handoff.js" || path.startsWith("/api/terminal/")) {
    const t = await term.get(req, url, server);   // undefined: upgraded to the terminal's socket
    return t === null ? text(404, "not found\n") : t;
  }
  if (path === "/api/limits") return limitsGet(url);
  if (path === "/api/hosts") return hostsGet(url);
  if (path === "/api/mcp-clients") return mcpClientsGet();
  if (path === "/api/roles") return rolesGet(url);
  if (path === "/api/skills") return skillsGet(url);
  if (path === "/api/settings-export") return settingsExportGet(url);
  if (path === "/api/settings-import") return settingsImportGet(url);
  if (path === "/api/briefing") return briefingGet(url);
  if (path === "/api/closed-squad") return closedSquadGet(req, url);
  if (path === "/api/prerequisites") return prerequisitesGet(req);
  if (path === "/api/remove-project") return removalGet(url);
  if (path === "/api/close-check") return closeCheckGet(url);
  if (path === "/api/events") return eventsGet(url);
  if (path === "/api/events/lists") return eventsListsGet(url);
  if (path === "/api/chat") return chatGet(url);
  if (path === "/api/feedback") return feedbackGet();
  if (path === "/api/chat-file") return chatFileGet(url);
  if (path === "/api/unit-pictures") return unitPicturesGet(url);
  if (path === "/api/messages") return messagesGet(url);
  if (path === "/api/team") return teamGet(url);
  if (path === "/api/questions") return questionsGet(url);
  if (path === "/api/asked") return askedGet(url);
  if (path === "/") {
    // Read per request: a `git pull` that changes the page applies on the next reload.
    try { return compressed(req, "page", withAppTitle(withPageVersion(readPage())), 200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); }
    catch (e) { return text(500, `board page unreadable: ${e}\n`); }
  }
  if (path === "/manifest.webmanifest") return new Response(MANIFEST, { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-store" } });
  const icon = /^\/icon-(\d+)\.png$/.exec(path)?.[1];
  if (icon && ICON_SIZES.map(String).includes(icon)) return iconGet(icon);
  if (path === "/board.json") { if (url.searchParams.has("fresh")) cache.at = 0; const r = render();
    return compressed(req, "board", r.status === 200 ? withVersionField(r.body) : r.body, r.status, JSON_HEADERS); }
  // The loop's liveness ping (U16): cheap, no db read, so a slow render is never a dead board.
  if (path === "/healthz") return json(200, { ok: true, pid: process.pid, port });
  if (path.startsWith("/lavish/")) return lavish(path.slice(8));
  if (path.startsWith("/page/")) return pageGet(url);
  if (path.startsWith("/review/")) return reviewGet(url);
  return text(404, "not found\n");
}
// --- end of read routes ---------------------------------------------------------------------------

const POSTS: Record<string, (req: Request) => Promise<Response>> = {
  "/api/pause": (r) => activity(r, false), "/api/resume": (r) => activity(r, true),
  "/api/restart": restart, "/api/member-reload": memberReload, "/api/member-move": memberMove, "/api/host-move-all": hostMoveAll, "/api/proposal": proposalPost, "/api/account-reset-cancel": accountResetCancelPost, "/api/account-reset-skip": accountResetSkipPost, "/api/answer": answer, "/api/ask": askPost, "/api/asked-seen": askedSeenPost, "/api/asked-clear": askedClearPost, "/api/poke": poke, "/api/request": request, "/api/override": overridePost, "/api/account-move": accountMovePost, "/api/host": hostPost, "/api/mcp-client-remove": mcpClientRemovePost, "/api/account": accountPost, "/api/account-reset": accountResetPost, "/api/account-add": accountAddPost, "/api/account-login-code": accountLoginCodePost, "/api/leftover-remove": leftoverRemovePost, "/api/unit": unitPost, "/api/plan": planPost, "/api/squad-name": squadNamePost, "/api/lavish-reopen": lavishReopen,
  "/api/settings-import/preview": settingsImportPreview,
};

async function handle(req: Request, server: Server<any>) {
  if (!hosts.has(hostName(req.headers.get("Host")))) return text(403, "forbidden host\n");
  const url = new URL(req.url), path = url.pathname;
  // Bun takes bodies up to the largest chat file's size (maxRequestBodySize) for the upload alone: any other request
  // that says it is bigger than a JSON post may be is refused before routing.
  if (path === "/api/chat-file" && req.method === "POST") return chatFilePost(req, url);
  if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY) return text(413, "too large\n");
  if (Object.hasOwn(POSTS, path)) return req.method === "POST" ? POSTS[path](req) : text(405, "POST only\n");
  // These paths are GET routes too (the read block), so they are not in POSTS.
  if (path === "/api/limits" && req.method === "POST") return limitsPost(req);
  if (path === "/api/self-review" && req.method === "POST") return selfReviewPost(req);
  if (path === "/api/afk" && req.method === "POST") return afkPost(req);
  if (path === "/api/afk-review" && req.method === "POST") return afkReviewPost(req);
  if (path === "/api/roles" && req.method === "POST") return rolesPost(req);
  if (path === "/api/skills" && req.method === "POST") return skillsPost(req);
  if (path === "/api/settings-import" && req.method === "POST") return settingsImportPost(req);
  if (path === "/api/chat" && req.method === "POST") return chatPost(req);
  if (path === "/api/remove-project" && req.method === "POST") return removalPost(req);
  if (path === "/api/feedback" && req.method === "POST") return feedbackPost(req);
  if (path === "/api/keys" && req.method === "POST") return keysPost(req);
  if (path === "/api/chat-cancel" && req.method === "POST") return chatControl(req, "chat-cancel");
  if (path === "/api/chat-now" && req.method === "POST") return chatControl(req, "chat-now");
  if (path === "/api/chat-live" && req.method === "POST") return chatControl(req, "chat-live");
  if (path === "/api/chat-dismiss" && req.method === "POST") return chatControl(req, "chat-dismiss");
  if (req.method !== "GET" && req.method !== "HEAD") return text(405, "GET only\n");
  return get(req, url, server);
}

// board_https (browser-action-notifications U2): the loop passes the certificate's and key's paths
// (DS_BOARD_TLS_CERT, DS_BOARD_TLS_KEY, fulfil/board-tls.ts) and the addresses that serve TLS (DS_BOARD_TLS_BINDS, the
// tailnet IP); every other address stays plain HTTP (127.0.0.1, where the loop pings /healthz). Bun reads the files.
function tlsFiles(): { cert: ReturnType<typeof Bun.file>; key: ReturnType<typeof Bun.file> } | null {
  const cert = process.env.DS_BOARD_TLS_CERT, key = process.env.DS_BOARD_TLS_KEY;
  return cert && key ? { cert: Bun.file(cert), key: Bun.file(key) } : null;
}
const tls = tlsFiles();
const tlsBinds = new Set(tls ? (process.env.DS_BOARD_TLS_BINDS ?? "").split(/\s+/).filter(Boolean) : []);

// The web terminal (bin/board/terminal.ts): its page, status and socket routes on every listener, with the real access
// check (no switch turns it off); its five events are written here, the relay never reads a frame.
function termEvent(kind: TerminalEvent, payload: Record<string, unknown>) {
  if (!existsSync(dbPath())) return;
  try { const s = open(); try { s.fact(kind, [], { payload }); } finally { s.close(); } }
  catch (e) { console.error(`board (serve): could not write ${kind}: ${e}`); }
}
const term = terminal({ root: stateRoot(), port, web: dirname(page), access: terminalAccess, emit: termEvent, sameOrigin });

// One listener per address (e.g. 127.0.0.1 and the tailnet IP). Retry a few seconds (30 tries,
// DS_BOARD_BIND_TRIES): a just-replaced server may still be releasing the port.
const bindTries = Math.max(1, Number(process.env.DS_BOARD_BIND_TRIES) || 30);
for (const hostname of bindArg.split(/\s+/).filter(Boolean)) {
  for (let i = 0; ; i++) {
    try { Bun.serve({ hostname, port, fetch: handle, websocket: term.websocket, maxRequestBodySize: CHAT_FILE_MAX_ANY + 64 * 1024, idleTimeout: 30, ...(tls && tlsBinds.has(hostname) ? { tls } : {}) }); break; }
    catch (e) {
      if (i >= bindTries - 1) { console.error(`board (serve): could not bind ${hostname}:${port} — ${e}`); process.exit(1); }
      await Bun.sleep(200);
    }
  }
}
// board.sh waits for this before it says "listening".
if (process.env.DS_READY_FILE) writeFileSync(process.env.DS_READY_FILE, "");
// The page (web/board.html) is re-read per request, but every .ts file this server imports loads ONCE
// (static imports): this file's routes, board-data.ts, and the loop modules under bin/loop/. A
// `git pull` that changes any of them would leave the new page talking to old code. So record the mtime
// of each such file at start (bin/board/ and bin/loop/, not *.test.ts, not fakes/) and exit 75 when any
// differs or is gone; the loop (or board.sh --serve-fg) then runs the new code. The new server records
// the new mtimes, so one pull restarts it once.
function codeFiles(dir: string): string[] {
  const out: string[] = [];
  try {
    for (const rel of new Bun.Glob("**/*.ts").scanSync({ cwd: dir, followSymlinks: true })) {
      if (!rel.endsWith(".test.ts") && !/(^|\/)(fakes|node_modules)\//.test(rel)) out.push(join(dir, rel));
    }
  } catch { /* no such dir */ }
  return out;
}
const watched = new Map<string, number>();
for (const f of [import.meta.path, ...codeFiles(dirname(import.meta.path)), ...codeFiles(join(dirname(import.meta.path), "..", "loop"))]) {
  const m = statSync(f, { throwIfNoEntry: false })?.mtimeMs;
  if (m !== undefined) watched.set(f, m);
}
setInterval(() => {
  for (const [f, born] of watched) {
    try {
      if (statSync(f).mtimeMs !== born) { console.error(`board (serve): server code changed (${f}) — restarting`); process.exit(75); }
    } catch { console.error(`board (serve): server code changed (${f}) — restarting`); process.exit(75); }
  }
}, 2000);
