// squad-state.ts — read/write a single squad's state (Bun port of bin/role/squad-state.sh, U13a).
//
//   bun bin/loop/squad/squad-state.ts <file> <command> [args]     (bin/role/squad-state.sh execs this)
//
// Every subcommand, argument, output, error text and exit code of the shell script it replaces (see
// usage below and conventions/state.md). Two backends, chosen per call by a fact of the state root,
// not a setting:
//   json   the squad file read and rewritten through a temp file and a rename, as before (no mark, or
//          a file outside <state root>/<project>/squads/: hermetic tests, a host not switched yet)
//   store  once <state root>/.loop-migrated exists: a write is a fact (store.fact: the squad's rows
//          and an events row in one transaction), then the squad JSON is exported; a read comes from
//          SQLite, so a write is visible to the next call at once
// Questions live in the `questions` table under the store (questions.ts): resolve-question keeps the
// answer; answered-questions lists them.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { derive } from "./derive.ts";
import { settle } from "./squad-finish.ts";
import { depSlot, undash } from "./unit-dash.ts";
import { exportJson, reimportSquad, render, squadDoc, writtenElsewhere } from "../db/export-json.ts";
import { PROPOSAL_STATUSES, dropEntry, setProposal, writeSquadDoc, type Answer } from "./proposals.ts";
import * as questions from "../messages/questions.ts";
import { clearCancellationWish, sharedBuilder } from "./cancel.ts";
import { dbPath, now, open, stateRoot, type Row, type Store } from "../core/store.ts";
import { REVALIDATE_WHY, slotted } from "../reconcilers/ready.ts";
import { unitWishes, withdraw } from "./queued-builder.ts";
import { intents, pause, type Prerequisite } from "../pause/pause.ts";
import { senderAt, sendMessage } from "../messages/messages.ts";
import { rowsMayBeBehind } from "../db/reconcile-mark.ts";
import { approvedCopyPath } from "../../lib/plan-plain.ts";
import { isPlanApproval, openProposal } from "../../board/needs-rules.ts";
import { proposalFieldError, topicOk } from "./start-rules.ts";
import { squadName } from "./display-name.ts";
import { fileProjectProposal, proposalTarget } from "./project-proposals.ts";
import { PlanLineError, UNIT_LINE, leadingTicket, linksProblem, parsePlanLine, slugHasTicket, unitParts, type PlanUnit, type UnitText } from "./plan-lines.ts";
import { limit } from "../settings/limits.ts";
import { holdOf, localTime, prRef, untilOf } from "./running-hold.ts";
import { EXT_REF_FORMS, extStatusDone, NO_REPO, parseExtRef, prRefState, prState, ticketStatus } from "./ext-ref.ts";
import { mainRead, mainRepo, mainState, redWorkflows, stampMainWaits } from "./main-wait.ts";
import { defaultTicketService, ticketService } from "../../tracker/source.ts";
import { approvalOf } from "./approval.ts";
import { type MemberId, parseMember, whoAmI } from "../core/whoami.ts";
import { RISKS, afkSpell, recordDecision } from "./afk.ts";
import { endStop, reapproveProblem, recordSelfStart, selfStartOf, selfStartProblem } from "./self-start.ts";

// Clears a card's "NEEDS YOU" note (set by ask-operator.sh) once no open question still sits on it. Best-effort:
// the board is already right. A worktree off Orca (`local::`, U11b) has no card note: the question was the card.
function clearCardNote(wt: string, left: number, done: "answered" | "decided"): void {
  if (wt === "" || left !== 0 || wt.startsWith("local::")) return;
  const r = spawnSync(process.env.BACKEND || join(dirname(dirname(import.meta.dir)), "backend", "orca.sh"), ["ping", wt, ""], { stdio: "ignore" });
  if (r.status !== 0) warn(`squad-state: ${done}, but could not clear the NEEDS YOU note on ${wt}`);
}

const DEFAULT = '{"task_id":null,"run_id":null,"lead_wt":null,"members":[],"worktrees":[],"units":[],"leftovers":[],"devenv":null,"cleanup":[],"assignments":[],"repo":null,"host":null,"framing":null,"start":null,"type":"feature","autonomy":"checkpoints","status":"running","waiting_on_you":[],"lfg_assumptions":[],"approved_plans":[],"proposed_squads":[]}';

const USAGE = `usage: squad-state.sh <file> <command> [args]
  get
  set-task         <task_id>
  set-run          <run_id>
  set-lead         <lead_worktree_id>
  add-member       <role> <suffix> <wt> [--owns <item>]... [--for <thinker>] [--agent <a>] [--model <m>] [--effort <e>] [--host <h>] [--account <id>] [--fallback]
  remove-member    <wt>
  rekey-member     <old-wt> <new-wt>   (Orca rotated a worktree id; repoint in place)
  add-member-owns  <wt> <item>
  set-member-for   <wt> <thinker-scope>   (fix a Builder's routing in place)
  set-member-model <wt> <model> [effort] [--agent <a>] [--account <id>] [--fallback 0|1]  (record what a member was restarted on; --account "" = the default login)
  mark-member-restarting <wt>   (restart-role.sh, before it stops the member: its stop is no crash)
  set-member-wait <wt> <epoch>   (a stopped member waiting for a restart pick)
  add-worktree     <worktree_id>    (legacy; prefer add-member)
  add-unit         <slug> [builder_worktree_id] [plan|-] [deps] [--hold] [--tier standard|hard] [--about <text>] [--link <url>]... [--ext-dep <squad>/<slug>|<owner>/<repo>#<n>|main]...   (--link = an http(s) page with more on the unit; --about = what the unit does, shown in the board overlay; deps = comma-separated unit slugs it waits on; --hold = minor follow-up, never auto-dispatched; --tier = the Thinker's Builder tier; --ext-dep = another squad's unit, a GitHub PR (as here or its URL), or this squad's red main, it waits on)
  register-plan    <plan>    (takes exactly these two arguments; a relative <plan> that exists from the current directory is read there; register every unit line of an approved plan — \`U<n> — <title> — deps: U<m>… | none — Tier: standard|hard [— ext-deps: <squad>/<slug>|<owner>/<repo>#<n>|main[, …]] [— Lane: light|normal [(rule: <id>)]] [— HELD]\` —
                   with plan, deps as slugs, tier; all-or-nothing (exit 1 names the bad line, writes nothing); idempotent.
                   A unit keeps its slug across re-runs (matched by plan + U<n>); a new one's slug is a backticked \`u<n>-…\` in the
                   title, else u<n>- + the title in kebab case, first 4 words, max 32 chars (-2, -3 on a clash).
                   Prints <slug>\\t<added|updated|unchanged|adopted>\\t<tier>\\t<deps>)
  wait-on          <slug> [<dep-slug>|main] [--ext-dep <squad>/<slug>|<owner>/<repo>#<n>|main]... --why <text>   (a started unit now waits on another unit, a GitHub PR or a red main (main = this squad's repo; main:<owner>/<repo> = another): adds the dep and the reason; the loop pauses its Builder until the dep merges or main is green, and then takes a wait on main off the unit; refused for a done/cancelled/unknown unit, itself or a cycle; idempotent)
  wait-off         <slug> [<dep-slug>|main] [--ext-dep <squad>/<slug>|<owner>/<repo>#<n>|main]...   (remove the wait; the loop clears the pause it made)
  drop-ext-dep     <slug> <squad>/<slug>|<owner>/<repo>#<n>|main    (stop waiting on it, e.g. a missing peer unit or a PR that was closed)
  ext-deps-status  <slug>    (per ext dep: <squad>/<slug>\\t<done|dispatched|planned|closed-done|missing>, or <owner>/<repo>#<n>\\t<merged|open|closed|missing|not read yet>, or main:<owner>/<repo>\\t<red|green|not read yet>)
  unit-tier        <slug>    (prints the unit's Builder tier; untagged or unknown = hard)
  set-unit-tier    <slug> <standard|hard>    (standard -> hard also marks it escalated)
  ready-units         (planned, non-held units whose deps and ext deps are all satisfied and not waiting — dispatchable now; a dep on a cancelled unit counts when its work landed elsewhere, see cancel-unit)
  set-unit-hold    <slug> on|off [--why <text>] [--pr <owner/repo#n>] [--until <ISO time|HH:MM|+Nh|+Nm>]    (on requires a reason, and on a unit already held replaces the reason; a planned unit is frozen, a dispatched one waits on something outside the squad and gets no pokes until off, or until --pr merges or --until passes (the first); off releases only a reasoned hold)
  set-unit-link    <slug> <url>    (add an http(s) link to a unit that exists; "" clears its links; register-plan sets a plan unit's links from the plan again)
  set-unit-about   <slug> <text>    (say what a unit that exists does; "" clears it; register-plan sets a plan unit's text from the plan again)
  set-unit-approval <slug> --why <text>    (its PR merges only once a person approved its head: the operator's Approve on the board, or a GitHub approval from a person with write access; never taken off)
  set-unit-urgent  <slug> on|off [--why <text>]    (on marks a planned or dispatched unit urgent — its Builder starts next, even at max_builders; refused on done or cancelled; off releases it)
  set-unit-wait    <slug> <epoch>    (no account/model free: hold the unit until then; "" clears)
  set-unit-status  <slug> <planned|dispatched|done> [builder_worktree_id] [--no-pr]   (refuses done/dispatched on a cancelled unit — set it planned to revive it, which clears the cancel fields; refuses done without a recorded PR unless --no-pr, and on the loop's store refuses done while the recorded PR is not observed MERGED — the loop marks it done on the merge)
  set-unit-pr      <slug> <pr-number>    (record the unit's PR; "" clears it)
  cancel-unit      <slug> [--into <unit-slug|U<n>|#N|PR#N>] [--why <text>] [--check]   (writes a cancellation wish; the loop closes the Builder, removes its dirty worktree and closes its open PR while preserving branches)
  add-leftover     <wt> <path> <branch> <reason> <waits_on> [--unit <slug>] [--file <f>]... [--n-files <n>] [--unpushed <n>]   (record a worktree that couldn't be removed without losing work; upsert by wt)
  drop-leftover    <wt>
  leftovers           (one line per leftover: wt\\tpath\\tbranch\\tn_files\\tunpushed\\twaits_on)
  set-into-merged  <slug>    (the cancelled unit's into-PR merged — its dependents unblock)
  approve-plan     <plan>    (record operator approval of a plan; durable)
  revoke-plan      <plan> --why <text> [--keep-started]   (take a plan approval back: out of approved_plans, its approved copy moved to <plan>.revoked-<stamp>.md, kept in revoked_plans; queued Builders of its units dropped, started ones paused until approve-plan again — --keep-started leaves them; one line per unit; not approved = a no-op)
  plan-approved    <plan>    (prints yes/no; empty plan = ad-hoc = yes)
  propose-squad    <id> <topic> <repo|-> <framing> [--type feature|testing] [--start plan|brainstorm|ask|investigate|fix] [--autonomy checkpoints|lfg] [--from lead|thinker[-<suffix>]] [--answers <question-id>] [--project <label>]
                   (propose a new squad; the operator starts or dismisses it on the board. '-' = this squad's repo; --answers: the open question that starting it answers; same id replaces an open proposal.
                   Another project's home repo, or --project: the card goes on that project's board; same topic replaces it, an open one of this squad under <id> moves; no --answers or lfg)
  set-proposal-status <id> <proposed|approved|spawned|dismissed> [--why <text>] [--spawned-as <topic>]
  set-devenv       <where-the-dev-env-is-reachable>
  add-cleanup      <shell-command>    (run on close; e.g. stop a stack)
  add-assignment   <builder> <unit> <thinker>    (legacy; derived from members)
  set-repo         <repo-selector>
  set-host         <saved-env-or-empty>
  set-framing      <framing-text>
  set-name         <name>   (the squad's display name, at most 60 characters; "" clears it; a closed squad is refused)
  set-debrief      <text> | --file <path>   (the squad's debrief — six parts, the sixth "Try it" from the approved plan — the Lead writes it when the loop asks at archive; empty is refused; also records debrief_at and debrief_units)
  set-spawn        <repo> <host> <framing>   (all three at once)
  set-type         <feature|testing>
  keep-researchers <on|off>   (on: the loop keeps the squad's finished Researchers and their worktrees until it closes or suspends; off, the default: it retires them)
  set-autonomy     <checkpoints|lfg>
  set-status       <running|blocked|waiting-on-you|suspended|done|failed>   (done refuses while a feature squad has a unit dispatched, planned or held — a unit is done when its PR merges)
  enqueue-question <id> <asker> <blocking:true|false> <question> [card_wt] [suggestion] [why] [options A|B|C] [title] [choices JSON [{label,does}]] [picker JSON {source,tool_use_id,transcript_path,picker_answerable}] [pr number] [doc_path]
  decide-question  <same arguments as enqueue-question> <decision JSON {risk,why,unit,plan}>   (afk-decide: the asking answered at once with its suggestion via afk and an afk_decisions row, in one write; never on the board; a loop root only)
  self-start-plan  <same arguments as enqueue-question> <decision JSON {line,direction,plan}>   (a small plan approved without asking, when the project's plan_self_start is on and every condition holds (squad/self-start.ts): the question answered via self, the decision row and the approval, in one write; else exit 1 with the reason and nothing written; a loop root only)
  question         <id>    (prints the latest asking of <id> as JSON: its entry plus status open|answered and answer; exit 1 if there is none)
  resolve-question <id> [--answer <text>] [--via terminal|picker|board|reality|afk]   (clears card_wt's NEEDS YOU note once no open question uses it; the loop's store keeps the answer)
  answered-questions [--limit N] [--before <seq>]   (answered questions, newest first: seq\\tid\\tanswered_at\\tvia\\ttitle\\tanswer; none before the loop's switch)
  log-assumption   <decision> <rationale>`;

// --- exits and output ------------------------------------------------------------------------------
class Exit extends Error { constructor(readonly code: number, msg = "") { super(msg); } }
function die(code: number, msg = ""): never { throw new Exit(code, msg); }
const usage = (): never => die(2, USAGE);
function write(fd: number, s: string): void {
  try { writeSync(fd, s); } catch (e) { if ((e as { code?: string }).code !== "EPIPE") throw e; }
}
const say = (s: string) => write(1, s + "\n");
const warn = (s: string) => write(2, s + "\n");

// --- jq semantics ----------------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
type Doc = Record<string, J>;
const truthy = (v: J) => v !== undefined && v !== null && v !== false;
const alt = (v: J, d: J) => (truthy(v) ? v : d);                       // `v // d`
const arr = (v: J): J[] => (Array.isArray(v) ? v : []);                 // `(v // [])` over a list
function rank(v: J): number {
  if (v === undefined || v === null) return 0;
  if (v === false) return 1;
  if (v === true) return 2;
  return typeof v === "number" ? 3 : typeof v === "string" ? 4 : Array.isArray(v) ? 5 : 6;
}
// jq's total order: null < false < true < numbers < strings < arrays < objects.
function cmp(a: J, b: J): number {
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 3) return a - b;
  if (ra === 4) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 5) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  }
  if (ra === 6) {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort(), c = cmp(ka, kb);
    if (c) return c;
    for (const k of ka) { const d = cmp(a[k], b[k]); if (d) return d; }
  }
  return 0;
}
const eq = (a: J, b: J) => cmp(a, b) === 0;
function unique(xs: J[]): J[] {
  return [...xs].sort(cmp).filter((x, i, s) => i === 0 || !eq(s[i - 1], x));
}
const has = (xs: J[], x: J) => xs.some((y) => eq(y, x));
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());   // ascii_downcase
const interp = (v: J) => (typeof v === "string" ? v : JSON.stringify(v ?? null));   // "\(v)"
const raw = (v: J) => (typeof v === "string" ? v : JSON.stringify(v ?? null, null, 2));   // jq -r
function tsv(vs: J[]): string {   // @tsv
  return vs.map((v) => (v === undefined || v === null ? "" : typeof v === "string"
    ? v.replace(/[\\\t\n\r]/g, (c) => ({ "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" })[c] as string) : String(v))).join("\t");
}
const todate = (t: number) => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
// Doc timestamps and ready-units read the wall clock, as jq's `now` did (DS_NOW pins only db times).
const nowDate = () => todate(Math.floor(Date.now() / 1000));

// --- paths -----------------------------------------------------------------------------------------
// Plan paths are stored and compared canonical: a relative one is anchored at the dev-studio root
// (the state root's parent, where state/ lives — the same anchor the loop's ready.ts uses, so the
// two agree whatever the caller's cwd), `~/x.md` expands against $HOME, then realpath -m resolves
// symlinks as far as the path exists. So `state/dev-studio/squads/x-plan.md`, its absolute form and
// `~/.dev-studio/state/.../x-plan.md` all compare equal. (Kept in sync with
// bin/loop/squad/plan-approved.ts canonPath by hand; this one anchors at stateRoot().)
const canonCache = new Map<string, string>();
function canonPath(p: string): string {
  const root = stateRoot();
  if (p.startsWith("~/")) p = `${process.env.HOME ?? ""}/${p.slice(2)}`;
  else if (!p.startsWith("/")) {
    let dev = dirname(resolve(root));
    try { dev = realpathSync(dev); } catch { /* not there yet */ }
    p = join(dev, p);
  }
  const key = `${root}\0${p}`;
  let c = canonCache.get(key);
  if (c === undefined) {
    // realpath -m: symlinks resolved as far as the path exists, the rest kept as written.
    let head = resolve(p);
    const tail: string[] = [];
    for (;;) {
      try { c = join(realpathSync(head), ...tail); break; } catch { /* not there yet */ }
      if (head === "/") { c = resolve(p); break; }
      tail.unshift(basename(head));
      head = dirname(head);
    }
    canonCache.set(key, c);
  }
  return c;
}
// R4: approving a plan saves a byte-for-byte copy beside it (temp file, then rename); a plan that is not a file saves none.
function saveApprovedCopy(plan: string): void {
  try {
    if (!statSync(plan).isFile()) return;
    const to = approvedCopyPath(plan);
    const tmp = `${to}.tmp-${process.pid}`;
    writeFileSync(tmp, readFileSync(plan));
    renameSync(tmp, to);
  } catch { /* not a file or not writable: the approval stands */ }
}
// #52: a plan's approved copy (approvedCopyPath) or revoked copy (revoke-plan) is not the plan. Registered,
// its units carry a path approved_plans never holds and sit ready_unapproved; approved, it records the
// wrong path and copies a copy. Refuse it (before anything is read or written) and name the plan;
// register-plan and approve-plan exit 1, add-unit's bad argument exits 2 like its other checks.
function refusePlanCopy(cmd: string, p: string, code = 1): void {
  const m = /^(.*)\.(approved|revoked-[^/]*)\.md$/.exec(p);
  if (!m) return;
  const kind = m[2] === "approved" ? "approved" : "revoked";
  die(code, `squad-state: ${cmd}: ${basename(p)} is the ${kind} copy of a plan — pass the plan: ${m[1]}.md`);
}
const canon = (v: J) => (alt(v, "") === "" ? "" : canonPath(String(v)));
// A plan path typed on the command line: a relative path that exists from the current directory is
// that file; otherwise today's dev-studio-root rule (canonPath) applies. Stored paths use canon().
function cliPlanPath(p: string): string {
  if (!p.startsWith("/") && !p.startsWith("~/") && existsSync(resolve(p))) return canonPath(resolve(p));
  return canonPath(p);
}

// ext_deps are refs to another squad's unit in the same label dir, to a GitHub PR, to a ticket or to a red main
// (ext-ref.ts); returns the ref as it is stored, so a PR's or ticket's URL and its short form are one. A bare ticket id is
// the project's own service's, a bare `main` the squad's own repo's.
function needExtRef(r: string, b: Backend, file: string): string {
  const main = r.trim() === "main", x = main ? parseExtRef("main", "", squadRepo(b, b.load(), file)) : parseExtRef(r, bareTicketService(b, file));
  if (!x && main) die(2, `squad-state: ${NO_REPO}`);
  return x ? x.text : die(2, `squad-state: invalid ext dep '${r}' (want ${EXT_REF_FORMS})`);
}
const NOT_FOUND_BY = { pr: "GitHub does not find", ticket: "its ticket service does not find", unit: "is not a known squad unit", main: "the loop cannot read" };
const EXT_DEP_VALUE = `squad-state: --ext-dep needs a value (${EXT_REF_FORMS})`;

// --- backends --------------------------------------------------------------------------------------
interface Backend {
  raw(): string;                                        // `get`
  load(): Doc;
  update<T>(fn: (doc: Doc) => T, answer?: Answer): T;   // load, change, save — all or nothing
  sibling(squad: string): Doc | null;                   // another squad of the same label dir
  answered(opts: { limit?: number; before?: number }): Doc[];
  asking(id: string): Doc | null;                       // the latest asking of an id: entry + status + answer
  live(): boolean;                                      // the squad has a doc to change (not yet written or closed: no)
}

function fileText(file: string): string | null {   // null: missing or empty -> a first write
  let size: number;
  try { size = statSync(file).size; } catch { return null; }
  if (size === 0) return null;
  let doc: J;
  try { const t = readFileSync(file, "utf8"); doc = JSON.parse(t); if (truthy(doc)) return t; } catch { /* corrupt */ }
  // A file that EXISTS but doesn't parse is corruption: never reset it to DEFAULT (that drops
  // units/assignments/queue and makes the loss invisible). Fail loud so the operator fixes it.
  return die(1, `squad-state: ${file} exists but is not valid JSON — refusing to reset it (would lose units/assignments). Inspect or restore it, then retry.`);
}
const fileDoc = (file: string): Doc => {
  const d = JSON.parse(fileText(file) ?? DEFAULT);
  if (Array.isArray(d?.units)) d.units = d.units.map(undash);
  return d;
};
function siblingDoc(file: string, squad: string): Doc | null {
  try { const d = JSON.parse(readFileSync(join(dirname(file), `${squad}.json`), "utf8")); return truthy(d) ? d : null; } catch { return null; }
}

// An id still in waiting_on_you, for a squad with no question rows.
function openAsking(doc: Doc, id: string): Doc | null {
  const e = arr(doc.waiting_on_you).filter((q) => q?.id === id).pop();
  return e ? { ...e, status: "open", answer: null } : null;
}

class JsonBackend implements Backend {
  constructor(readonly file: string) {}
  raw() { return fileText(this.file) ?? DEFAULT; }
  load() { return fileDoc(this.file); }
  // Atomic write: a temp file in the same directory, renamed over the target, so a crash leaves
  // either the old file or the new one, never a partial.
  update<T>(fn: (doc: Doc) => T): T {
    const doc = this.load(), r = fn(doc), dir = dirname(this.file);
    let tmp = "";
    for (let i = 0; !tmp; i++) {
      const t = join(dir, `.squad-state.${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`);
      try { writeFileSync(t, render(doc), { flag: "wx", mode: 0o600 }); tmp = t; } catch (e) {
        if ((e as { code?: string }).code !== "EEXIST" || i > 100) {
          die(1, `mktemp: failed to create file via template '${dir}/.squad-state.XXXXXX': ${(e as { code?: string }).code === "ENOENT" ? "No such file or directory" : (e as Error).message}`);
        }
      }
    }
    renameSync(tmp, this.file);
    return r;
  }
  sibling(squad: string) { return siblingDoc(this.file, squad); }
  live() { return existsSync(this.file); }
  answered() { return []; }
  asking(id: string) { return openAsking(this.load(), id); }
}

class StoreBackend implements Backend {
  private s: Store | null = null;
  constructor(readonly file: string, readonly project: string, readonly topic: string, readonly cmd: string, readonly args: string[]) {}
  get store(): Store { return (this.s ??= open()); }
  // The squad's rows, unless it has none yet or was closed: then the file it starts from. close-squad.sh
  // archives a squad by removing its file (until U13b makes it a wish), so no file is no live squad:
  // a re-spawn of the topic starts from the default, as it did before the store.
  private row(topic = this.topic): Doc | null {
    if (!existsSync(join(dirname(this.file), `${topic}.json`))) return null;
    const r = this.store.db.query("SELECT 1 FROM squads WHERE project = ? AND topic = ? AND doc IS NOT NULL AND COALESCE(status, '') != 'closed'").get(this.project, topic);
    return r ? squadDoc(this.store, this.project, topic) : null;
  }
  raw() { const d = this.row(); return d ? render(d) : fileText(this.file) ?? DEFAULT; }
  load() { return this.row() ?? fileDoc(this.file); }
  update<T>(fn: (doc: Doc) => T, answer?: Answer): T {
    const { store, project, topic } = this;
    const r = store.tx(() => {
      // The mark survives a rollback, so after the checkout back and before the install, this write
      // would overwrite what the sweep wrote with the rows from before the rollback (U18). Once the
      // host is on the loop the rows are the truth, and a hand edit of the file changes nothing.
      if (this.row() && writtenElsewhere(store, project, topic, this.file) && rowsMayBeBehind(store.root)) reimportSquad(store, store.root, project, topic, warn);
      // squad-proposal-handoff U2: the write itself is proposals.ts's, shared with the squad-start fulfiller.
      return writeSquadDoc(store, project, topic, fn, { cmd: this.cmd, args: this.args, answers: answer ? [answer] : [], load: () => this.load() });
    });
    try { exportJson(store, store.root, { project, topic }); } catch (e) { warn(`squad-state: warning: could not export ${this.file}: ${(e as Error).message}`); }
    return r;
  }
  sibling(squad: string) {
    return this.row(squad) ?? siblingDoc(this.file, squad);
  }
  live() { return this.row() !== null; }
  answered(opts: { limit?: number; before?: number }) { return questions.list(this.store, this.project, this.topic, opts); }
  asking(id: string) {
    const r = questions.latest(this.store, this.project, this.topic, id);
    return r ? { ...(questions.entryOf(r) as Doc), status: r.status, answer: r.answer } : openAsking(this.load(), id);
  }
}

// The store serves <state root>/<project>/squads/<topic>.json once the root carries the migrated mark.
function backend(file: string, cmd: string, args: string[]): Backend {
  const root = stateRoot();
  if (!file.endsWith(".json") || !existsSync(join(root, ".loop-migrated"))) return new JsonBackend(file);
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const dir = real(dirname(resolve(file))), topic = basename(file, ".json");
  if (!topic || basename(dir) !== "squads" || dirname(dirname(dir)) !== real(root)) return new JsonBackend(file);
  return new StoreBackend(file, basename(dirname(dir)), topic, cmd, args);
}

// --- shared rules ----------------------------------------------------------------------------------
// worktrees[]/assignments[] are DERIVED from members (bin/loop/squad/derive.ts, the one shared rule),
// so every existing reader keeps working.
const unitsOf = (doc: Doc): J[] => arr(doc.units);
const firstUnit = (units: J[], slug: J) => units.find((u) => u?.slug === slug) ?? null;

// The `<owner>/<repo>` of the squad's repo as the loop resolved it, or "" when it did not (or there is no loop).
// `paths` name the project of a state file outside the state root, as bareTicketService takes them (approve-handoff's dry run).
function squadRepo(b: Backend, doc: Doc, ...paths: string[]): string {
  const project = b instanceof StoreBackend ? b.project : paths.filter(Boolean).map(projectOf).find((p) => p !== null);
  const store = b instanceof StoreBackend ? b.store : project && existsSync(dbPath()) ? open() : null;
  if (!store || !project) return "";
  const topic = b instanceof StoreBackend ? b.topic : String(doc.topic ?? "");
  const repo = (store.get("squads", { project, topic })?.repo as string | undefined) || (typeof doc.repo === "string" ? doc.repo : "");
  return repo ? (store.get("config", { project, file: "github", key: `repo:${repo}` })?.value as string) || "" : "";
}

// The row the loop last observed for a unit's PR, or null when it has none:
// found the way the lifecycle reconciler's prRow finds it (by `<nwo>#<pr>`, else by `<topic>/<slug>`).
function observedPr(b: StoreBackend, doc: Doc, slug: string, pr: string): Row | null {
  const { store, project, topic } = b, m = pr.match(/(\d+)\/?$/);  // lifecycle.ts num(): '#12', a URL
  if (!m) return null;
  const n = Number(m[1]), nwo = squadRepo(b, doc);
  const row = (nwo && store.get("observed_prs", { project, ref: `${nwo}#${n}` }))
    || (store.db.query("SELECT * FROM observed_prs WHERE project = ? AND ref = ? AND pr = ?").get(project, `${topic}/${slug}`, n) as Row | null);
  return row ?? null;
}

// Its state (OPEN, CLOSED, MERGED), or null.
function observedPrState(b: StoreBackend, doc: Doc, slug: string, pr: string): string | null {
  const state = observedPr(b, doc, slug, pr)?.state;
  return state ? String(state) : null;
}

// debrief-in-needs-you pages U1: a feature squad's manual test steps live in `<squads dir>/<topic>-try-it.md`, which the
// Thinker keeps current. `set-status done` refuses when it is missing, or (on the store) older than the newest landed
// unit: its PR's merge time, or its unit_done event when it has no PR (the loop marks done after the merge).
// Returns the refusal line, or null. A file outside a `squads/` folder (a scratch file) is not checked.
function tryItRefusal(b: Backend, file: string, doc: Doc, units: J[]): string | null {
  if (basename(dirname(file)) !== "squads" || !units.some((u) => u?.status === "done")) return null;
  const page = join(dirname(file), `${basename(file, ".json")}-try-it.md`);
  const fix = `the Thinker writes it (roles/thinker.md, "After the build"): ask it, then run set-status done again`;
  let mt: number;
  try { mt = Math.floor(statSync(page).mtimeMs / 1000); } catch { return `no Try it page — ${page} is missing; ${fix}`; }
  if (!(b instanceof StoreBackend)) return null;
  let last = 0;
  for (const u of units.filter((x) => x?.status === "done")) {
    const merged = alt(u.pr, "") === "" ? null : observedPr(b, doc, String(u.slug), String(u.pr))?.merged_at;
    const at = merged ?? (b.store.db.query("SELECT MAX(at) AS at FROM events WHERE project = ? AND squad = ? AND unit = ? AND kind = 'unit_done'").get(b.project, b.topic, String(u.slug)) as { at: number | null } | null)?.at;
    last = Math.max(last, Number(at ?? 0));
  }
  return mt < last ? `the Try it page is out of date — ${page} is older than the last unit that landed; ${fix}` : null;
}

// What a held unit's hold is: a plan's HELD line, a parked follow-up, or a freeze with a reason. A hold_by marker
// wins over a reason; without either, a plan unit's bare hold is the plan's.
function holdKind(u: J): "plan" | "parked" | "reason" {
  if (u?.hold_by === "plan" || u?.hold_by === "parked") return u.hold_by;
  if (alt(u?.hold_reason, "") !== "") return "reason";
  return alt(u?.plan_unit, "") !== "" ? "plan" : "parked";
}

// satisfied(s, self): dep slug s counts for dependent self. A dep on a CANCELLED unit counts when its
// work landed elsewhere: folded into this unit itself, into a unit that is done (cancelled->cancelled
// chains followed, 10 hops), or into a PR that merged (into_merged). The board (U3) mirrors this.
function satisfied(units: J[], s: J, self: J): boolean {
  const chase = (t: J, n: number): boolean => {
    const hit = firstUnit(units, t);
    if (n > 10 || hit === null) return false;
    if (hit.status === "done") return true;
    if (hit.status !== "cancelled") return false;
    const into = alt(hit.superseded_by, "");
    if (into === "") return false;
    if (into === self) return true;
    if (String(into).startsWith("PR#")) return hit.into_merged === true;
    return chase(into, n + 1);
  };
  return chase(s, 0);
}
const dropped = (t: J) => t?.status === "cancelled" && alt(t.superseded_by, "") === "";
const DROPPED = "(cancelled, work dropped — drop the dep or replan)";

// --- wait-on ---------------------------------------------------------------------------------------
// A started unit that must wait for another unit (a fix-first ruling): the dep joins `deps` (or `ext_deps`)
// and the reason is kept in `wait_on` (dep -> why), so a register-plan re-run keeps the wait. The loop's
// dependency-waits reconciler pauses the Builder from it. Returns the new units, or null when nothing changes.
function waitOn(us: J[], slug: string, dep: string, why: string, fail: (msg: string) => never): J[] | null {
  const u = firstUnit(us, slug);
  if (!u) return fail(`no unit '${interp(slug)}'`);
  if (u.status === "done" || u.status === "cancelled") return fail(`unit '${interp(slug)}' is ${u.status}; nothing to wait for`);
  if (arr(u.deps).includes(dep) || arr(u.ext_deps).includes(dep)) return null;
  if (dep === slug) return fail(`unit '${interp(slug)}' cannot wait on itself`);
  const outside = !!parseExtRef(dep);
  if (!outside) {
    if (!firstUnit(us, dep)) return fail(`no unit '${dep}' to wait on`);
    const seen = new Set<string>(), walk = (s: string): boolean => {
      if (s === slug) return true;
      if (seen.has(s)) return false;
      seen.add(s);
      return arr(firstUnit(us, s)?.deps).some((x) => walk(raw(x)));
    };
    if (walk(dep)) return fail(`'${interp(slug)}' waiting on '${dep}' would make a dependency cycle`);
  }
  const key = outside ? "ext_deps" : "deps";
  return us.map((x) => (x?.slug === slug ? { ...x, [key]: [...arr(x[key]), dep], wait_on: { ...(x.wait_on ?? {}), [dep]: why } } : x));
}
const waitOff = (us: J[], slug: string, dep: string): J[] => us.map((x) => {
  if (x?.slug !== slug) return x;
  const n = { ...x, deps: arr(x.deps).filter((d) => d !== dep) }, wo = { ...(x.wait_on ?? {}) };
  delete wo[dep];
  if (arr(x.ext_deps).length) { const e = arr(x.ext_deps).filter((d) => d !== dep); if (e.length) n.ext_deps = e; else delete n.ext_deps; }
  if (Object.keys(wo).length) n.wait_on = wo; else delete n.wait_on;
  return n;
});

// --- tickets ---------------------------------------------------------------------------------------
// The project owning a state or plan file: <state root>/<project>/squads/<file>. A scratch copy of a state
// (the plan's dry run) names none, so the plan's path says it.
function projectOf(path: string): string | null {
  const squads = dirname(canonPath(resolve(path))), project = dirname(squads);
  return basename(squads) === "squads" && dirname(project) === canonPath(resolve(stateRoot())) ? basename(project) : null;
}
// The project's name when its `ticket_required` setting is on, else null.
// Whose ticket a bare `ABC-12` is for this state: its project's `tracker`, or Linear.
function bareTicketService(b: Backend, ...paths: string[]): string {
  const project = b instanceof StoreBackend ? b.project : paths.filter(Boolean).map(projectOf).find((p) => p !== null);
  if (!project) return "linear";
  return defaultTicketService(b instanceof StoreBackend ? b.store : existsSync(dbPath()) ? open() : null, project);
}
// A wait on a ticket this host has no key for is taken, and said at once: nothing would release it.
function warnTicketKeys(waits: { slug: string; ref: string }[]): void {
  for (const w of waits) {
    const x = parseExtRef(w.ref), problem = x?.kind === "ticket" ? ticketService(x.service)?.keyProblem() : null;
    if (problem) warn(`squad-state: note: ${interp(w.slug)} waits on ${interp(w.ref)}, and this host cannot read it: ${problem}`);
  }
}
function ticketProject(b: Backend, ...paths: string[]): string | null {
  const project = b instanceof StoreBackend ? b.project : paths.filter(Boolean).map(projectOf).find((p) => p !== null);
  if (!project) return null;
  const store = b instanceof StoreBackend ? b.store : existsSync(dbPath()) ? open() : null;
  return store && limit(store, project, "ticket_required") === "on" ? project : null;
}

// --- register-plan ---------------------------------------------------------------------------------
const squash = (t: string, cap: number) => { const x = t.replace(/\s+/g, " ").trim(); return x.length > cap ? x.slice(0, cap - 1) + "…" : x; };
function unitText(lines: string[], at: number): UnitText {
  const links: string[] = [];
  const parts = unitParts(lines, at, (n, text) => {
    for (const x of text.split(/[\s,]+/).filter(Boolean)) if (!links.includes(x)) links.push(x);
    const bad = linksProblem(links);
    if (bad) planError(`line ${n}: ${bad}`);
  });
  const t: UnitText = {};
  if (parts.what) t.about = squash(parts.what.join(" "), 1200);
  if (parts.done) t.done = squash(parts.done.join(" "), 400);
  if (parts.check) t.check = squash(parts.check.join(" "), 400);
  if (links.length) t.links = links;
  return t;
}
const pfx = (id: string) => lower(id) + "-";
function planError(msg: string): never { return die(1, `squad-state: register-plan: ${msg}`); }
// parseLine lives in the pure plan-lines.ts (KTD3); a bad line there is a PlanLineError, here a register-plan exit 1.
function parseLine(n: number, line: string, service: string, repo: string): PlanUnit {
  try { return parsePlanLine(n, line, service, repo); } catch (e) { if (e instanceof PlanLineError) planError(e.message); throw e; }
}

function autoslug(id: string, title: string): string {
  const bt = [...title.matchAll(/`(u[0-9]+[a-z]?-[a-z0-9._-]+)`/gi)].map((m) => m[1]).filter((s) => lower(s).startsWith(pfx(id)));
  if (bt.length) return bt[0];
  const k = lower(title.replace(/^\s*\[[^\]]*\]\s*/, "")).replace(/[^a-z0-9]+/g, "-").split("-").filter((x) => x !== "").slice(0, 4).join("-");
  // A leading `[ID]` stays in the slug, so the Builder's branch carries it; the cap grows by what it takes.
  const ticket = leadingTicket(title), head = ticket ? `${lower(id)}-${ticket}` : lower(id);
  return (head + (k === "" ? "" : "-" + k)).slice(0, 32 + head.length - id.length).replace(/-+$/, "");
}

const withExt = (refs: J[]) => (refs.length ? { ext_deps: refs } : {});
const laneFields = (p: PlanUnit) => (p.lane === null ? {} : { lane: p.lane, ...(p.laneRule === null ? {} : { lane_rule: p.laneRule }) });
function withoutLane(u: J): J { const { lane: _l, lane_rule: _r, ...rest } = u; return rest; }
// title/about/done/check/links follow the plan line on every re-registration; a field the plan no longer carries is dropped.
const textFields = (p: PlanUnit) => ({ title: p.title, ...p.text });
function withoutText(u: J): J { const { title: _t, about: _a, done: _d, check: _c, links: _l, ...rest } = u; return rest; }

// Upsert one unit per unit line of the plan; returns the printed rows and the notes for stderr.
function registerPlan(st: Doc, planText: string, P: string, ticketFor: string | null, service: string, repo: string): { rows: string[]; notes: string[]; ext: { slug: string; ref: string }[] } {
  const U = unitsOf(st);
  const L = planText.split("\n").flatMap((line, i) => (UNIT_LINE.test(line) ? [{ ...parseLine(i + 1, line, service, repo), text: unitText(planText.split("\n"), i) }] : []));
  if (!L.length) planError(`no unit lines in ${P} (want \`U<n> — <title> — deps: … — Tier: …\`, conventions/plan-shape.md step d)`);
  const dup = unique(L.map((p) => p.id).filter((id, i, all) => all.indexOf(id) !== i));
  if (dup.length) planError(`unit id ${dup.join(", ")} appears more than once in ${P}`);
  const bare = ticketFor === null ? [] : L.filter((p) => !leadingTicket(p.title) && !p.text.links?.length);
  if (bare.length) planError(`ticket_required is on for ${ticketFor}: start each unit's title with its [ID] or add a Link: line under it — ${bare.map((p) => `line ${p.n}: ${planText.split("\n")[p.n - 1].trim()}`).join("; ")}`);
  // Match each plan unit to an existing one: (plan, plan_unit) first, else adopt a legacy unit.
  type M = PlanUnit & { idx: number | null; how: string; slug: J };
  const M: M[] = [];
  const taken: J[] = U.map((u) => u?.slug ?? null);
  for (const p of L) {
    const m1 = U.flatMap((u, i) => (canon(u.plan) === P && u.plan_unit === p.id ? [i] : []));
    const m2 = U.flatMap((u, i) => (u.status !== "done" && alt(u.plan_unit, "") === "" && ["", P].includes(canon(u.plan))
      && lower(String(u.slug)).startsWith(pfx(p.id)) ? [i] : []));
    if (m1.length) M.push({ ...p, idx: m1[0], how: "match", slug: U[m1[0]].slug });
    else if (m2.length > 1) planError(`line ${p.n}: ${p.id} could adopt more than one unit (${m2.map((i) => interp(U[i].slug)).join(", ")}) — fix the state by hand`);
    else if (m2.length === 1) M.push({ ...p, idx: m2[0], how: "adopted", slug: U[m2[0]].slug });
    else {
      const base = autoslug(p.id, p.title);
      let slug = base;
      for (let i = 2; has(taken, slug); i++) slug = `${base}-${i}`;
      // Same plan file name under another directory: the same plan, typed with a different path.
      const dupe = U.find((u) => u.plan_unit === p.id && alt(u.plan, "") !== "" && canon(u.plan) !== P && basename(canon(u.plan)) === basename(P));
      if (dupe) planError(`line ${p.n}: ${p.id} is already registered from ${canon(dupe.plan)} — same plan under another path? pass that path`);
      M.push({ ...p, idx: null, how: "added", slug });
      taken.push(slug);
    }
  }
  // Deps: an id in this plan -> its slug; else a unit in state with that plan_unit; else a unique u<n>- slug.
  const R = M.map((p) => ({ ...p, deps: p.deps.map((d) => {
    const inPlan = M.filter((x) => x.id === d).map((x) => x.slug);
    const byId = U.filter((u) => u.plan_unit === d).map((u) => u.slug);
    const byPfx = U.filter((u) => lower(String(u.slug)).startsWith(pfx(d))).map((u) => u.slug);
    if (inPlan.length === 1) return inPlan[0];
    if (byId.length === 1) return byId[0];
    if (byId.length > 1) planError(`line ${p.n}: ${p.id} dep ${d} matches more than one unit (${byId.map(interp).join(", ")})`);
    if (byPfx.length === 1) return byPfx[0];
    if (byPfx.length > 1) planError(`line ${p.n}: ${p.id} dep ${d} matches more than one unit (${byPfx.map(interp).join(", ")})`);
    return planError(`line ${p.n}: ${p.id} dep ${d} is not in this plan or the squad state`);
  }) }));
  // A wait on a red main ends for good when main is green, so a re-run gives it back to a planned unit only.
  const mayWait = (old: J) => (ref: string) => !mainRepo(ref) || old.status === "planned";
  // A re-run never touches status/builder_wt/pr/wait_until/ext_deps/escalated; an escalated unit stays hard.
  // hold: only a PLAN hold is released, when its line no longer says HELD (hold_by "plan", or no marker and
  // matched by (plan, plan_unit) without a hold_reason); a hold_by "plan" one goes with its reason. Any
  // other hold with a hold_reason, another hold_by, or one that comes from
  // add-unit --hold (adopted: marked hold_by "parked") stays. A line that adds HELD later never re-holds.
  // U3: a "revalidate after resume" hold that approve-plan marked revalidated (the plan approved
  // again) is freed here; an unmarked one waits for the Thinker, a unit the plan dropped stays held.
  const approved = arr(st.approved_plans).some((a) => canon(a) === P);
  const released: string[] = [];
  const out = R.map((p) => {
    const old = p.idx === null ? null : U[p.idx];
    let nu: J;
    if (old === null) nu = { slug: p.slug, status: "planned", builder_wt: "", plan: P, plan_unit: p.id, deps: p.deps, ...withExt(p.ext), hold: p.held, ...(p.held ? { hold_by: "plan" } : {}), tier: p.tier, ...laneFields(p), ...textFields(p) };
    else {
      nu = { ...withoutText(withoutLane(old)), plan: P, plan_unit: p.id, deps: unique([...p.deps, ...Object.keys(old.wait_on ?? {}).filter((k) => !parseExtRef(k))]), ...withExt(unique([...arr(old.ext_deps), ...p.ext.filter(mayWait(old))])), tier: old.escalated === true ? "hard" : p.tier, ...laneFields(p), ...textFields(p), ...(p.text.about === undefined && p.how === "adopted" && old.about ? { about: old.about } : {}) };
      const bare = truthy(alt(old.hold, false)) && alt(old.hold_reason, "") === "";
      if (bare && alt(old.hold_by, "") === "" && p.how === "adopted") nu.hold_by = "parked";
      else if (truthy(alt(old.hold, false)) && !p.held && !["done", "cancelled"].includes(String(old.status)) && (old.hold_by === "plan" || (bare && alt(old.hold_by, "") === "" && p.how === "match"))) {
        nu.hold = false; delete nu.hold_by; delete nu.hold_reason; delete nu.revalidated; released.push(`note: released plan hold on ${interp(p.slug)} (HELD dropped from ${P})`);
      } else if (approved && truthy(alt(old.hold, false)) && old.hold_reason === REVALIDATE_WHY && old.revalidated === true && old.status === "planned") {
        nu.hold = false; delete nu.hold_reason; delete nu.revalidated; released.push(`note: released the "${REVALIDATE_WHY}" hold on ${interp(p.slug)} (${P} approved again)`);
      }
    }
    // feedback-fixes-plan U1: `Merge: person` marks the unit; a re-run never clears a mark (squad/approval.ts).
    if (p.person && !approvalOf(nu)) nu.merge_approval = { why: `Merge: person in ${basename(P)}`, by: "plan", at: nowDate() };
    return { p, old, nu, status: old === null ? "added" : p.how === "adopted" ? "adopted" : eq(old, nu) ? "unchanged" : "updated" };
  });
  const repl = new Map(out.filter((o) => o.p.idx !== null).map((o) => [o.p.idx as number, o.nu]));
  const used = new Set(R.flatMap((p) => (p.idx === null ? [] : [p.idx])));
  let all: J[] = [...U.map((u, i) => repl.get(i) ?? u), ...out.filter((o) => o.old === null).map((o) => o.nu)];
  // `— blocks: U109`: each named unit waits on this one (wait-on), the plan being the reason. All-or-nothing.
  const waits: string[] = [];
  for (const p of R) for (const b of p.blocks) {
    const inPlan = M.filter((x) => x.id === b).map((x) => x.slug), byId = all.filter((u) => u.plan_unit === b).map((u) => u.slug);
    const byPfx = all.filter((u) => lower(String(u.slug)).startsWith(pfx(b))).map((u) => u.slug);
    const hit = [inPlan, byId, byPfx].find((c) => c.length > 0) ?? [];
    if (hit.length !== 1) planError(`line ${p.n}: ${p.id} blocks: ${b} ${hit.length ? "matches more than one unit" : "is not in this plan or the squad state"}`);
    const next = waitOn(all, String(hit[0]), String(p.slug), `blocked by ${p.id} (${P})`, (msg) => planError(`line ${p.n}: ${p.id} blocks: ${b}: ${msg}`));
    if (next) { all = next; waits.push(`${interp(hit[0])} now waits on ${interp(p.slug)}`); }
  }
  st.units = all;
  return {
    ext: R.flatMap((p) => p.ext.map((ref) => ({ slug: String(p.slug), ref }))),
    rows: out.map((o) => { const d = arr(firstUnit(all, o.nu.slug)?.deps); return `${interp(o.nu.slug)}\t${o.status}\t${interp(o.nu.tier)}\t${d.length ? d.map(interp).join(",") : "-"}`; }),
    notes: [...released, ...waits.map((w) => `note: ${w}`), ...out.filter((o) => o.status === "adopted").map((o) => `adopted ${interp(o.nu.slug)} as ${o.p.id}`),
      ...U.flatMap((u, i) => (canon(u.plan) === P && !used.has(i) ? [`note: '${interp(u.slug)}' has no unit line in ${P} — left as is`] : [])),
      ...(approved ? [] : [`note: ${P} is not approved yet — plan-approved says no until approve-plan records it`])],
  };
}

// What `wait-on <unit> main` follows: the workflows the loop reads red there, and the break it does not see.
function mainFollows(b: Backend, file: string, slug: string, repo: string): string {
  const store = b instanceof StoreBackend ? b.store : null, red = store ? redWorkflows(store, repo) : [];
  const reads = !store || !mainRead(store, repo)
    ? `the loop has not read main of ${repo} yet, so it cannot say which workflows are red there.`
    : red.length
      ? `the loop reads these workflows red on main of ${repo}: ${red.join(", ")}.`
      : `the loop reads no workflow red on main of ${repo}, so its next reading ends this wait unless a run has failed by then.`;
  return `squad-state: wait-on: ${reads}\n`
    + "A break in checks that run only on pull requests is not seen by this wait: wait on the PR that repairs it instead, with "
    + `\`~/.dev-studio/bin/role/squad-state.sh ${file} wait-on ${slug} --ext-dep <owner/repo#n> --why "<why>"\`.`;
}

// Status of an ext dep. A GitHub PR: its state as the loop read it (a plain file state has no loop, so it reads
// "not read yet"). Another squad's unit: from the sibling squad and that squad's archives (close-squad
// writes archive/<squad>-<ts>.json with .topic). Fail-closed: absent = missing. done in the live
// squad -> done; else done in an archive -> closed-done; else the live status.
function extStatus(file: string, b: Backend, ref: string, u?: J): string {
  const x = parseExtRef(ref);
  if (x?.kind === "pr") return b instanceof StoreBackend ? prRefState(b.store, b.project, x.ref) : prState(null);
  if (x?.kind === "ticket") return b instanceof StoreBackend ? ticketStatus(b.store, x.text) : "not read yet";
  if (x?.kind === "main") return b instanceof StoreBackend ? mainState(b.store, x.repo, Number(u?.main_since?.[x.text] ?? 0)) : "not read yet";
  const squad = ref.slice(0, ref.indexOf("/")), slug = ref.slice(ref.indexOf("/") + 1);
  const sdir = dirname(file), ldir = basename(sdir) === "squads" ? dirname(sdir) : sdir;
  const live = b.sibling(squad);
  const st = live ? alt(arr(live.units).filter((u) => u?.slug === slug).map((u) => u.status)[0], "") : "";
  if (st === "done") return "done";
  let names: string[] = [];
  try { names = [...new Bun.Glob(`${squad}-*.json`).scanSync({ cwd: join(ldir, "archive"), onlyFiles: false })].sort(); } catch { /* no archive */ }
  for (const f of names) {
    let d: J;
    try { d = JSON.parse(readFileSync(join(ldir, "archive", f), "utf8")); } catch { continue; }
    const topic = alt(d?.topic, "");
    const mine = topic === squad || (topic === "" && /^[0-9]{8}-[0-9]{6}\.json$/.test(f.slice(squad.length + 1)));
    if (mine && arr(d?.units).some((u) => u?.slug === slug && u.status === "done")) return "closed-done";
  }
  return st === "" ? "missing" : raw(st);
}
const extUnmet = (file: string, b: Backend, u: J): J[] => arr(u.ext_deps).filter((r) => !extStatusDone(extStatus(file, b, raw(r), u)));

// An open plan approval question belongs to its asker and the operator: another role closing it takes
// the card off the board while the plan stays unapproved. A role is known by DS_MEMBER, else by the
// squad member whose worktree this runs in; the operator, the loop and the Studio have neither role.
// Who runs this command: DS_MEMBER, else the member whose worktree holds the cwd (project "" then). Null when unknown.
function callerMember(topic: string, b: ReturnType<typeof backend>): MemberId | null {
  const who = parseMember(whoAmI().member);
  if (who) return who;
  const here = realpathSync(process.cwd());
  const m = arr(b.load().members).find((x) => {
    const path = String(x?.wt ?? "").split("::")[1];
    return path && (here === path || here.startsWith(`${path}/`));
  });
  return m ? { project: "", squad: topic, role: String(m.role), suffix: String(m.suffix ?? "") } : null;
}

// feedback-fixes-plan U1: the loop's PR question (`pr-<n>`) is the operator's: its Approve releases a unit
// marked for a person's approval, and a role closing it would take the question off the board. The Studio and the
// operator (no role) still may.
function refusePrResolve(file: string, id: string, b: ReturnType<typeof backend>): void {
  if (!/^pr-\d+$/.test(id)) return;
  const who = callerMember(basename(file, ".json"), b);
  if (!who || who.role === "studio") return;
  die(1, `squad-state: resolve-question: '${id}' is the loop's PR question — only the operator answers it on the board, so it stays open (you are the ${who.role} of ${who.squad}).`);
}

// feedback-fixes-plan U1: nor may a role write one. A question with the loop's id or asker would replace the loop's own
// entry, and the picker JSON cannot set who asked or the loop's gates and head (fulfil/answer.ts reads the head it
// releases from the loop's episode, never from the question).
const LOOP_KEYS = new Set(["id", "asker", "gates", "head"]);
function refusePrQuestion(cmd: string, file: string, id: string, asker: string, b: ReturnType<typeof backend>): void {
  if (!/^pr-\d+$/.test(id) && asker !== "loop") return;
  const who = callerMember(basename(file, ".json"), b);
  if (!who || who.role === "studio") return;
  die(1, `squad-state: ${cmd}: '${id}' (asker ${asker}) is the loop's PR question — only the loop asks it (you are the ${who.role} of ${who.squad}).`);
}

function refusePlanResolve(file: string, id: string, b: ReturnType<typeof backend>): void {
  const q = b.asking(id);
  if (q?.status !== "open" || !isPlanApproval(q)) return;
  const topic = basename(file, ".json");
  const who = callerMember(topic, b);
  if (!who || who.role === "studio") return;
  const asker = String(q.asker ?? "");
  if (who.squad === topic && who.role === asker.split("-")[0]) return;
  die(1, `squad-state: resolve-question: '${id}' is the ${asker}'s plan approval question — only its asker or the operator closes it, so it stays open (you are the ${who.role} of ${who.squad}). Tell the ${asker} what you know (send-role.sh ${topic} ${asker.split("-")[0]} …).`);
}

// By role, as refusePlanResolve: a scoped Thinker (thinker-<scope>) asking as `thinker` is still this squad's Thinker.
function ownThinker(who: MemberId | null, b: StoreBackend, asker: string): boolean {
  return who?.role === "thinker" && who.squad === b.topic && (who.project === "" || who.project === b.project) && asker.split("-")[0] === "thinker";
}

// small-plans-start-themselves: a plan the operator stopped, or one that started by itself and changed since, is approved
// by the operator only. The operator, the loop and the Studio have no role here.
function refuseStopped(cmd: string, plan: string, b: Backend): void {
  if (!(b instanceof StoreBackend)) return;
  const why = reapproveProblem(b.store, b.project, b.topic, plan);
  if (!why) return;
  const who = callerMember(b.topic, b);
  if (who && who.role !== "studio") die(1, `squad-state: ${cmd}: ${why}`);
}

// small-plans-start-themselves: approve a small plan without asking, or exit 1 with the reason (ask-operator.sh then asks).
// The checks run in the write itself, so two calls on one direction never both pass.
function selfStartPlan(file: string, b: Backend, entry: Doc, dec: J): void {
  const no = (why: string): never => die(1, `squad-state: self-start-plan: ${why}`);
  if (!(b instanceof StoreBackend)) return no("it needs the loop's store (a loop root)");
  if (typeof dec?.line !== "string" || typeof dec?.direction !== "string" || !dec?.plan) return die(2, "squad-state: self-start-plan: the decision JSON needs line, direction and plan");
  if (!isPlanApproval(entry) || entry.suggestion !== "approved") return no("only a plan approval with the suggestion approved starts by itself");
  const { store, project, topic } = b, plan = cliPlanPath(String(dec.plan)), asker = String(entry.asker);
  if (!plan.endsWith("-plan.md")) return no("the plan's file name does not end in -plan.md");
  let text = "";
  try { text = readFileSync(plan, "utf8"); } catch { return no(`cannot read the plan '${dec.plan}'`); }
  const thinker = ownThinker(callerMember(topic, b), b, asker), ticketFor = ticketProject(b, file, plan), service = bareTicketService(b, file, plan);
  b.update((d) => {
    if (!entry.doc_path || cliPlanPath(resolve(stateRoot(), String(entry.doc_path))) !== plan) return no("the question's plan file is not the plan to start");
    const r = selfStartProblem(store, { project, squad: topic, plan, text, line: dec.line, direction: dec.direction }, d, thinker, now());
    if ("why" in r) return no(r.why);
    // The plan registers as it is: tried on a copy, the Lead registers it after the handoff.
    const copy = structuredClone(d);
    registerPlan(copy, text, plan, ticketFor, service, squadRepo(b, copy, file, plan));
    questions.open(store, project, topic, { ...entry, self_start: r.started });
    const row = questions.latest(store, project, topic, String(entry.id));
    recordSelfStart(store, { project, squad: topic, question: String(entry.id), seq: Number(row!.seq), asker, plan: String(entry.doc_path), line: r.started.line, direction: dec.direction, direction_seq: r.seq }, now());
    d.approved_plans = unique([...arr(d.approved_plans), plan]);
    saveApprovedCopy(plan);
  }, { id: String(entry.id), text: "approved", via: "self" });
}

// --- the command table -----------------------------------------------------------------------------
function main(argv: string[]): void {
  if (argv.length < 2) usage();
  const [file, cmd, ...a] = argv;
  const need = (n: number) => { if (a.length < n) usage(); };
  const b = backend(file, cmd, a);
  const set = <T,>(fn: (doc: Doc) => T): T => b.update((d) => { const r = fn(d); stampMainWaits(unitsOf(d), Math.ceil(Date.now() / 1000)); return r; });
  // A done squad that gets open work is running again in the same write, so the loop seats its Builders
  // (slot.ts leaves out every done squad). Only status `done` moves; a close in flight (squads.want = 'gone')
  // keeps it done. A held unit alone does not reopen it (settle()'s planned/dispatched lists).
  type Reopen = { kind: "none" } | { kind: "closing" } | { kind: "reopened"; n: number };
  const reopenDone = (d: Doc): Reopen => {
    if (raw(alt(d.status, "")) !== "done") return { kind: "none" };
    const f = settle({ type: d.type, units: arr(d.units), members: [] });
    const n = f.planned.length + f.dispatched.length;
    if (!n) return { kind: "none" };
    if (b instanceof StoreBackend) {
      const w = b.store.db.query("SELECT want FROM squads WHERE project = ? AND topic = ?").get(b.project, b.topic) as { want?: string | null } | null;
      if (w?.want === "gone") return { kind: "closing" };
    }
    d.status = "running";
    return { kind: "reopened", n };
  };
  const reopenNote = (r: Reopen): void => {
    if (r.kind === "closing") return warn("squad-state: note: squad is closing; left done");
    if (r.kind !== "reopened") return;
    warn(`squad-state: note: squad was done; set back to running for ${r.n} open unit(s)`);
    const sd = dirname(file);
    if (basename(sd) !== "squads") return;
    const j = spawnSync(join(dirname(dirname(import.meta.dir)), "role", "journal.sh"), [basename(dirname(sd)), basename(file, ".json"), "lead", "add", "decision",
      "squad set back to running", "register-plan/add-unit added open work to a done squad"], { stdio: "ignore" });
    if (j.status !== 0) warn("squad-state: warning: journal note failed (continuing)");
  };
  const units = (doc: Doc, fn: (u: J) => J) => { doc.units = unitsOf(doc).map((u) => (u?.slug === a[0] ? fn(u) : u)); };
  // units() on a slug the squad does not have changes nothing: these refuse it instead of reporting success.
  const needUnit = (doc: Doc) => { if (!firstUnit(unitsOf(doc), a[0])) die(1, `squad-state: ${cmd}: no unit '${a[0]}'`); };
  const knownUnit = (doc: Doc, fn: (u: J) => J) => { needUnit(doc); units(doc, fn); };
  const value = (i: number, msg: string) => { if (i + 1 >= a.length) die(2, msg); return a[i + 1]; };

  switch (cmd) {
    case "get": return void write(1, b.raw());
    case "set-task": need(1); return set((d) => { d.task_id = a[0]; });
    case "set-run": need(1); return set((d) => { d.run_id = a[0]; });
    case "set-lead": need(1); return set((d) => { d.lead_wt = a[0]; });
    case "add-worktree": need(1); return set((d) => { d.worktrees = unique([...arr(d.worktrees), a[0]]); });
    case "add-member": {
      // The squad's full roster: one entry per member (Lead + roles + fanned workers), recording role,
      // suffix, worktree, what it owns (plans for a Thinker, unit(s) for a Builder, env for a Tester —
      // a LIST), the Thinker it reports to, and spawn params so the squad is replicable.
      need(3);
      const [role, suffix, wt] = a;
      const o = { for: "", agent: "", model: "", effort: "", host: "", account: "" } as Record<string, string>;
      const owns: string[] = [];
      let fallback = false;
      for (let i = 3; i < a.length; i++) {
        const f = a[i], key = f.slice(2);
        if (f === "--fallback") { fallback = true; continue; }
        if (f !== "--owns" && !(key in o && f.startsWith("--"))) die(2, `squad-state: add-member: unexpected arg '${f}'`);
        if (i + 1 >= a.length) die(1, `squad-state: add-member: ${f} needs a value`);
        if (f === "--owns") owns.push(a[++i]); else o[key] = a[++i];
      }
      return set((d) => {
        // Identity is the LABEL (role[-suffix]), not the worktree id: a restarted member keeps its label
        // but gets a NEW wt. Upsert by label, carrying owns/since forward when not re-supplied.
        const lbl = (m: J) => `${m?.role ?? ""}\u0001${alt(m?.suffix, "")}`, me = `${role}\u0001${suffix}`;
        const ms = arr(d.members), same = ms.filter((m) => lbl(m) === me);
        d.members = [...ms.filter((m) => lbl(m) !== me), {
          role, suffix, wt, owns: owns.length ? owns : alt(same[0]?.owns, []), for: o.for, agent: o.agent, model: o.model,
          effort: o.effort, host: o.host, since: alt(same[0]?.since, nowDate()),
          ...(o.account === "" ? {} : { account: o.account }), ...(fallback ? { fallback: true } : {}) }];
        derive(d);
        // A revived unit reusing a leftover worktree owns it again — the record goes.
        d.leftovers = arr(d.leftovers).filter((l) => l?.wt !== wt);
      });
    }
    case "remove-member":
      need(1);
      return set((d) => { d.members = arr(d.members).filter((m) => m?.wt !== a[0]); derive(d); });
    case "rekey-member":
      // Orca rotated a worktree's id: point the member, lead_wt, units[].builder_wt and leftovers at the
      // live id IN PLACE (nothing else about the member changed), then re-derive.
      need(2);
      return set((d) => {
        const [old, nu] = a;
        d.members = arr(d.members).map((m) => (m?.wt === old ? { ...m, wt: nu } : m));
        d.lead_wt = alt(d.lead_wt, "") === old ? nu : d.lead_wt ?? null;
        if (Array.isArray(d.units)) d.units = d.units.map((u: J) => (alt(u?.builder_wt, "") === old ? { ...u, builder_wt: nu } : u));
        d.leftovers = arr(d.leftovers).map((l) => (l?.wt === old ? { ...l, wt: nu } : l));
        derive(d);
      });
    case "add-member-owns":
      need(2);
      return set((d) => { d.members = arr(d.members).map((m) => (m?.wt === a[0] ? { ...m, owns: unique([...arr(m.owns), a[1]]) } : m)); });
    case "set-member-for":
      // Fix a member's `for` in place (add-member would wipe agent/model/effort); re-derives assignments.
      need(2);
      return set((d) => { d.members = arr(d.members).map((m) => (m?.wt === a[0] ? { ...m, for: a[1] } : m)); derive(d, false); });
    case "set-member-model":
      // Record the model a member runs on after a restart, and when (started: the crash window and spawn
      // grace date a start from it; since stays the first spawn, the squad's spend start). Unknown wt is an error.
      need(2);
      return set((d) => {
        if (!arr(d.members).some((m) => m?.wt === a[0])) die(1, `squad-state: set-member-model: no member with wt '${a[0]}'`);
        let i = 2, effort = "";
        if (i < a.length && !a[i].startsWith("--")) effort = a[i++];
        // Each flag given is set; one not given is left as it was. --account "" drops the field (default login).
        const flags: Record<string, string> = {};
        for (; i < a.length; i += 2) {
          if (!["--agent", "--account", "--fallback"].includes(a[i])) die(2, `squad-state: set-member-model: unknown option '${a[i]}'`);
          if (i + 1 >= a.length) die(1, `squad-state: set-member-model: ${a[i]} needs a value`);
          flags[a[i].slice(2)] = a[i + 1];
        }
        d.members = arr(d.members).map((m) => {
          if (m?.wt !== a[0]) return m;
          const n = { ...m, model: a[1], started: nowDate(), placed_at: now(), status: "running" };
          if (b instanceof StoreBackend) b.store.fact("member_placed", [
            { table: "members", key: { project: b.project, squad: b.topic, wt: a[0] }, set: { placed_at: now(), status: "running" } },
          ], { project: b.project, squad: b.topic, member: a[0] });
          if (effort !== "") n.effort = effort;
          if ("agent" in flags) n.agent = flags.agent;
          if ("account" in flags) { if (flags.account === "") delete n.account; else n.account = flags.account; }
          if ("fallback" in flags) { if (flags.fallback === "1" || flags.fallback === "true") n.fallback = true; else delete n.fallback; }
          return n;
        });
        d.units = arr(d.units).map((u) => {
          if (u.builder_wt !== a[0] && !arr(d.members).some((m) => m.wt === a[0] && m.suffix === u.slug)) return u;
          const n = { ...u }; delete n.wait_until; return n;
        });
      });
    case "set-member-wait":
      need(2);
      if (!/^[0-9]+$/.test(a[1])) die(2, "squad-state: set-member-wait: epoch must be digits");
      return set((d) => {
        const m = arr(d.members).find((m) => m.wt === a[0]);
        if (!m) die(1, `squad-state: set-member-wait: no member with wt '${a[0]}'`);
        m.status = "waiting";
        if (b instanceof StoreBackend) b.store.fact("member_waiting", [
          { table: "members", key: { project: b.project, squad: b.topic, wt: a[0] }, set: { status: "waiting" } },
        ], { project: b.project, squad: b.topic, member: a[0] });
        d.units = arr(d.units).map((u) => u.builder_wt === a[0] || u.slug === m.suffix ? { ...u, wait_until: Number(a[1]) } : u);
      });
    case "mark-member-restarting":
      // A restart is under way (U64): until set-member-model stamps the new start, the old dispatch's
      // stop and the gap with no agent are restart-role's own doing, not a standing role's crash.
      need(1);
      return set((d) => { d.members = arr(d.members).map((m) => (m?.wt === a[0] ? { ...m, restarting: nowDate() } : m)); });
    case "set-repo": need(1); return set((d) => { d.repo = a[0]; });
    case "set-host": need(1); return set((d) => { d.host = a[0] === "" ? null : a[0]; });
    case "set-framing": need(1); return set((d) => { d.framing = a[0]; });
    case "set-name": {
      // rename-squads-option U1: the squad's display name (squad-name.ts is the one rule). "" takes it back. A squad with no live
      // doc (never written, or closed) is refused before `set`, which would write the default doc and bring a closed squad back.
      need(1);
      const n = squadName(a[0]);
      if (!n.ok) die(1, `squad-state: set-name: ${n.error}`);
      if (!b.live()) die(1, `squad-state: set-name: ${basename(file, ".json")} has no live squad (closed or never started)`);
      return set((d) => { if (n.name === "") delete d.name; else d.name = n.name; });
    }
    case "set-debrief": {
      // The squad's debrief (set out to do / shipped / learned / still open / cost): the loop asks for it at archive; set-status done does not. It rides in the doc, so the archive keeps it with the squad.
      need(1);
      let text = a[0];
      if (a[0] === "--file") {
        need(2);
        try { text = readFileSync(a[1], "utf8"); } catch { die(1, `squad-state: set-debrief: cannot read '${a[1]}'`); }
      }
      text = text.trim();
      if (text === "") die(1, "squad-state: set-debrief: refusing an empty debrief");
      // debrief_at and debrief_units say when and over which units: the archive names the units added after it.
      return set((d) => { d.debrief = text; d.debrief_at = nowDate(); d.debrief_units = unitsOf(d).map((u) => u?.slug).filter((x) => typeof x === "string"); });
    }
    case "set-spawn": need(3); return set((d) => { d.repo = a[0]; d.host = a[1] === "" ? null : a[1]; d.framing = a[2]; });
    case "add-unit": {
      // Upsert a plan unit by slug (idempotent). deps = comma-separated slugs it waits on (a DAG: it is
      // dispatchable once every dep is done). --hold marks a minor follow-up ready-units never surfaces;
      // --tier is the Thinker's Builder tier (omitted = read as hard); --ext-dep another squad's unit or a GitHub PR.
      need(1);
      let hold = false, tier = "", slug = "", about = "";
      const pos: string[] = [];
      let ext: string[] = [];
      const links: string[] = [];
      for (let i = 0; i < a.length; i++) {
        if (a[i] === "--hold") hold = true;
        else if (a[i] === "--tier") tier = value(i++, "squad-state: --tier needs a value (standard|hard)");
        else if (a[i] === "--about") about = squash(value(i++, "squad-state: --about needs a value (what the unit does)"), 1200);
        else if (a[i] === "--link") { const x = value(i++, "squad-state: --link needs a value (an http(s) URL)"); if (!links.includes(x)) links.push(x); }
        else if (a[i] === "--ext-dep") { const x = needExtRef(value(i++, EXT_DEP_VALUE), b, file); ext = unique([...ext, x]); }
        else if (slug === "") slug = a[i];
        else pos.push(a[i]);
      }
      if (slug === "") usage();
      if (/[\/]/.test(slug) || slug.startsWith("-") || /\.(json|md)$/.test(slug) || !/^[A-Za-z0-9._-]+$/.test(slug))
        die(2, `squad-state: add-unit: '${slug}' is not a unit slug (letters, digits, . _ -; no path) — usage: squad-state.sh <state> add-unit <slug> …`);
      if (!["", "standard", "hard"].includes(tier)) die(2, `squad-state: invalid tier '${tier}' (standard|hard)`);
      const badLink = linksProblem(links);
      if (badLink) die(2, `squad-state: add-unit: ${badLink}`);
      // A plan's units go through register-plan; these nudge an ad-hoc add-unit that drops a field.
      if (tier === "") warn(`squad-state: warning: no --tier, unit '${slug}' reads as hard`);
      const planArg = pos[1] === "-" ? "" : pos[1] ?? "";   // "-" says no plan, as in propose-squad
      const wtArg = pos[0] === "-" ? "" : pos[0] ?? "";
      if (planArg === "" && !hold) warn(`squad-state: warning: no plan for '${slug}' — plan-approved will read it as ad-hoc`);
      // A unit's plan is stored canonical absolute (like register-plan and approve-plan), so a
      // relative plan still matches the approval whatever the caller typed.
      if (planArg !== "") refusePlanCopy("add-unit", cliPlanPath(planArg), 2);
      const ticketFor = links.length || slugHasTicket(slug) ? null : ticketProject(b, file, planArg === "" ? "" : cliPlanPath(planArg));
      const reopened = set((d) => {
        const us = unitsOf(d), known = us.some((u) => u?.slug === slug);
        // A slug already registered stays as it is.
        if (!known && ticketFor !== null) die(2, `squad-state: add-unit: ticket_required is on for ${ticketFor}: '${slug}' has no ticket — pass --link <url> or put the [ID] in the slug (u3-abc-12-fix-the-toast)`);
        d.units = known ? us : [...us, { slug, status: "planned", builder_wt: wtArg, plan: planArg === "" ? "" : cliPlanPath(planArg),
          deps: depSlot(pos[2] ?? ""), hold, ...(tier === "" ? {} : { tier }), ...(about === "" ? {} : { about }), ...(links.length ? { links } : {}), ...(ext.length ? { ext_deps: ext } : {}) }];
        return reopenDone(d);
      });
      warnTicketKeys(ext.map((ref: string) => ({ slug, ref })));
      return reopenNote(reopened);
    }
    case "register-plan": {
      // Register every unit line of an approved plan (conventions/plan-shape.md step d) in one go,
      // all-or-nothing: a refusal (exit 1) writes nothing.
      need(1);
      if (a.length > 1) {
        const hint = a.includes("--dry-run") ? "; register-plan has no dry run: test a plan on a scratch copy of the state file (as approve-handoff.sh does)" : "";
        die(2, `squad-state: register-plan: unexpected extra argument(s) after <plan>: ${a.slice(1).join(" ")}${hint}`);
      }
      let planText: string;
      const planPath = cliPlanPath(a[0]);
      refusePlanCopy("register-plan", planPath);
      refuseStopped("register-plan", planPath, b);
      try { if (!statSync(planPath).isFile()) throw new Error(); planText = readFileSync(planPath, "utf8"); } catch { return die(1, `squad-state: register-plan: cannot read plan '${a[0]}'`); }
      let reopened: Reopen = { kind: "none" };
      const ticketFor = ticketProject(b, file, planPath);
      const res = set((d) => { const r = registerPlan(d, planText, planPath, ticketFor, bareTicketService(b, file, planPath), squadRepo(b, d, file, planPath)); reopened = reopenDone(d); return r; });
      for (const n of res.notes) warn(`squad-state: ${n}`);
      reopenNote(reopened);
      // U46: a ref to a squad or unit that does not exist is reported, not refused; the unit waits and the loop raises one card.
      for (const x of res.ext) if (extStatus(file, b, x.ref) === "missing") warn(`squad-state: note: ${interp(x.slug)} waits on ${interp(x.ref)}, which ${NOT_FOUND_BY[parseExtRef(x.ref)?.kind ?? "unit"]} — fix it with drop-ext-dep / add-ext-dep`);
      warnTicketKeys(res.ext);
      for (const r of res.rows) say(r);
      return;
    }
    case "wait-on":
    case "wait-off": {
      need(2);
      const refs: string[] = [], pos: string[] = [];
      let why = "";
      for (let i = 1; i < a.length; i++) {
        if (a[i] === "--ext-dep") refs.push(needExtRef(value(i++, EXT_DEP_VALUE), b, file));
        else if (a[i] === "--why" && cmd === "wait-on") why = value(i++, `squad-state: ${cmd}: --why needs text`);
        else pos.push(a[i]);
      }
      if (pos.length > 1) usage();
      const service = pos.length ? bareTicketService(b, file) : undefined;
      // `main` is the repo's main, unless this squad has a unit of that name.
      const asMain = (p: string) => p === "main" && !firstUnit(unitsOf(b.load()), p);
      const deps = unique([...pos.map((p) => (asMain(p) ? needExtRef(p, b, file) : parseExtRef(p, service)?.text ?? p)), ...refs]);
      if (!deps.length) usage();
      if (cmd === "wait-on" && !why.trim()) die(2, "squad-state: wait-on requires --why <text>");
      // A PR or ticket the loop has not read yet is taken; one that is not found can still be dropped.
      for (const x of refs) {
        const kind = parseExtRef(x)?.kind ?? "unit";
        if ((kind !== "unit" && cmd === "wait-off") || extStatus(file, b, x) !== "missing") continue;
        die(1, kind === "unit" ? `squad-state: wait-on: no unit '${x}' in another squad` : `squad-state: wait-on: ${kind === "pr" ? `GitHub does not find PR '${x}'` : `ticket '${x}' is not found`} (the loop's last reading; if it is there now, add-ext-dep takes it and the loop looks again)`);
      }
      if (cmd === "wait-on") warnTicketKeys(deps.map((ref) => ({ slug: a[0], ref })));
      // What this wait follows, printed for a repeated wait-on too, which writes nothing.
      const follows = () => {
        for (const repo of cmd === "wait-on" ? deps.flatMap((x) => mainRepo(x) ?? []) : []) say(mainFollows(b, file, a[0], repo));
      };
      set((d) => {
        let us = unitsOf(d), changed = false;
        if (!firstUnit(us, a[0])) die(1, `squad-state: ${cmd}: no unit '${a[0]}'`);
        for (const dep of deps) {
          if (cmd === "wait-on") {
            const next = waitOn(us, a[0], dep, why, (m) => die(1, `squad-state: wait-on: ${m}`));
            if (next) { us = next; changed = true; }
          } else if (arr(firstUnit(us, a[0])?.deps).includes(dep) || arr(firstUnit(us, a[0])?.ext_deps).includes(dep)) { us = waitOff(us, a[0], dep); changed = true; }
        }
        if (!changed) { follows(); die(0); }
        d.units = us;
      });
      return follows();
    }
    case "add-ext-dep":
    case "drop-ext-dep":
      // Edit a unit's ext_deps after add-unit; drop-ext-dep is how the Lead unblocks a unit whose peer is missing.
      need(2);
      a[1] = needExtRef(a[1], b, file);
      if (cmd === "add-ext-dep") warnTicketKeys([{ slug: a[0], ref: a[1] }]);
      return set((d) => {
        if (!unitsOf(d).some((u) => u?.slug === a[0])) die(1, `squad-state: ${cmd}: no unit '${a[0]}'`);
        units(d, (u) => {
          const cur = arr(u.ext_deps), e = cmd === "add-ext-dep" ? unique([...cur, a[1]]) : cur.filter((x) => !eq(x, a[1]));
          const n = { ...u };
          if (e.length) n.ext_deps = e; else delete n.ext_deps;
          return n;
        });
      });
    case "ext-deps-status": {
      need(1);
      const doc = b.load();
      for (const r of unique(unitsOf(doc).filter((u) => u?.slug === a[0]).flatMap((u) => arr(u.ext_deps)))) say(`${raw(r)}\t${extStatus(file, b, raw(r), firstUnit(unitsOf(doc), a[0]))}`);
      return;
    }
    case "unit-tier":
      need(1);
      return say(raw(unitsOf(b.load()).filter((u) => u?.slug === a[0] && truthy(u.tier)).map((u) => u.tier)[0] ?? "hard"));
    case "set-unit-tier":
      need(2);
      if (a[1] !== "standard" && a[1] !== "hard") die(2, `squad-state: invalid tier '${a[1]}' (standard|hard)`);
      return set((d) => knownUnit(d, (u) => {
        const n = { ...u };
        if (u.tier === "standard" && a[1] === "hard") n.escalated = true; else if (a[1] === "standard") delete n.escalated;
        n.tier = a[1];
        return n;
      }));
    case "ready-units": {
      // Planned units whose EVERY dep is satisfied -> dispatchable now (the Lead fans them out each tick).
      // An ext dep counts only when the peer unit is done (live or archived) or the PR is merged; missing blocks.
      const doc = b.load(), us = unitsOf(doc), t = Date.now() / 1000;
      const waits = b instanceof StoreBackend ? questions.waiting(b.store, b.project, b.topic).map(questions.entryOf) : arr(doc.waiting_on_you);
      const given = b instanceof StoreBackend ? slotted(b.store, b.project, t) : null;
      for (const u of us.filter((x) => x?.status === "planned")) {
        if (truthy(alt(u.hold, false)) || questions.blockingForUnit(waits, raw(u.slug))) continue;
        if (!arr(u.deps).every((s) => satisfied(us, s, u.slug))) continue;
        if (extUnmet(file, b, u).length) continue;
        if (cmp(alt(u.wait_until, 0), t) > 0) continue;
        // max_builders (U146): only the unit a free Builder slot would go to is ready.
        if (given && !given.has(`${b.topic}\0${raw(u.slug)}`)) continue;
        say(raw(u.slug));
      }
      // A dep whose work was dropped blocks forever — say so on stderr (stdout stays slugs).
      for (const dep of unique(us.filter((x) => x?.status === "planned").flatMap((x) => arr(x.deps)))) {
        if (dropped(firstUnit(us, dep))) warn(`blocked by ${interp(dep)} ${DROPPED}`);
      }
      return;
    }
    case "set-unit-hold": {
      need(2);
      const mode = a[1];
      if (!["on", "off"].includes(mode)) die(2, "squad-state: set-unit-hold: want on|off");
      let why = "", prArg = "", untilArg = "";
      for (let i = 2; i < a.length; i++) {
        if (a[i] === "--why") why = value(i++, "squad-state: set-unit-hold: --why needs text");
        else if (a[i] === "--until" && mode === "on") untilArg = value(i++, "squad-state: set-unit-hold: --until needs a time (ISO time, HH:MM, +Nh or +Nm)");
        else if (a[i] === "--pr" && mode === "on") prArg = value(i++, "squad-state: set-unit-hold: --pr needs <owner/repo#n> or a PR URL");
        else usage();
      }
      if (mode === "on" && !why.trim()) die(2, "squad-state: set-unit-hold on requires --why <text>");
      const pr = prArg === "" ? null : prRef(prArg);
      if (prArg !== "" && pr === null) die(2, `squad-state: set-unit-hold: --pr wants <owner/repo#n> or a GitHub PR URL (got '${prArg}')`);
      const nowS = Math.floor(Date.now() / 1000);
      const until = untilArg === "" ? null : untilOf(untilArg, nowS);
      if (untilArg !== "" && until === null) die(2, `squad-state: set-unit-hold: --until wants an ISO time, HH:MM, +Nh or +Nm (got '${untilArg}')`);
      if (until !== null && until <= nowS) die(2, `squad-state: set-unit-hold: --until ${untilArg} is in the past`);
      return set((d) => {
        const u = firstUnit(unitsOf(d), a[0]);
        if (!u) die(1, `squad-state: unit '${a[0]}' not found`);
        // U9: a started unit is held on something outside the squad (running-hold.ts): its own field, so a
        // planned hold the Lead dispatched past keeps its meaning. off on a dispatched unit releases this hold
        // first; one with only the planned flag falls through to the rules below.
        const held = holdOf(u);
        if (u.status === "dispatched" && (mode === "on" || held)) {
          if (mode === "off") { units(d, (x) => { const n = { ...x }; delete n.running_hold; return n; }); return; }
          // On a unit already held, only the reason changes: its --pr and --until stay, and other ones need `off` first.
          if (held) {
            if ((pr !== null && pr !== held.pr) || (until !== null && until !== held.until)) die(1, `squad-state: unit '${a[0]}' is already held (${interp(held.why)}) — set-unit-hold ${a[0]} off first`);
            if (held.why === why) die(0);
          }
          units(d, (x) => ({ ...x, running_hold: held ? { ...held, why } : { why, ...(pr ? { pr } : {}), ...(until !== null ? { until } : {}) } }));
          if (until !== null) say(`hold on ${a[0]} ends at ${localTime(until)}`);
          return;
        }
        if (until !== null) die(1, `squad-state: set-unit-hold --until is for a dispatched unit (slug '${a[0]}' is ${alt(u.status, "planned")})`);
        if (pr !== null) die(1, `squad-state: set-unit-hold --pr is for a dispatched unit (slug '${a[0]}' is ${alt(u.status, "planned")})`);
        if (mode === "on" && u.status !== "planned") die(1, `squad-state: set-unit-hold on requires a planned or dispatched unit (slug '${a[0]}')`);
        // A plan hold and a parked follow-up stay what they are under a reason: `off` never lifts them.
        const kind = u.hold ? holdKind(u) : "";
        if (mode === "off" && kind === "plan") die(1, `squad-state: '${a[0]}' is a plan hold — drop HELD from its line in ${alt(u.plan, "its plan")} and re-run register-plan after approval (approve-handoff.sh)`);
        if (mode === "off" && kind === "parked") die(1, `squad-state: '${a[0]}' is a parked follow-up — promote it with set-unit-status … dispatched / add-role … builder at triage (conventions/state.md)`);
        if (mode === "on" && u.hold && u.hold_reason === why) die(0);
        if (mode === "off" && !u.hold) die(0);
        units(d, (u) => {
          const n = { ...u, hold: mode === "on" };
          if (mode === "on") { n.hold_reason = why; delete n.revalidated; if (kind === "plan" || kind === "parked") n.hold_by = kind; else delete n.hold_by; }
          else { delete n.hold_reason; delete n.revalidated; delete n.hold_by; }
          return n;
        });
        // U1: a Builder queued for it and not started yet goes with the hold, in the same write.
        if (mode === "on" && b instanceof StoreBackend)
          for (const m of unitWishes(b.store, b.project, b.topic, String(u.slug))) withdraw(b.store, m, "held", "set-unit-hold", why);
      });
    }
    case "set-unit-approval": {
      // feedback-fixes-plan U1: the unit's PR merges only once a person approved its head (squad/approval.ts).
      // A mark is never taken off: there is no off form, and a re-run of register-plan keeps it.
      need(1);
      let why = "";
      for (let i = 1; i < a.length; i++) {
        if (a[i] === "--why") why = value(i++, "squad-state: set-unit-approval: --why needs text");
        else usage();
      }
      if (!why.trim()) die(2, "squad-state: set-unit-approval requires --why <text>");
      const who = callerMember(basename(file, ".json"), b);
      return set((d) => {
        const u = firstUnit(unitsOf(d), a[0]);
        if (!u) die(1, `squad-state: unit '${a[0]}' not found`);
        if (approvalOf(u)) die(0);
        units(d, (x) => ({ ...x, merge_approval: { why, by: who ? `${who.role}${who.suffix ? `-${who.suffix}` : ""}` : "operator", at: nowDate() } }));
      });
    }
    case "set-unit-link":
    case "set-unit-about": {
      need(2);
      const link = cmd === "set-unit-link";
      return set((d) => {
        const u = firstUnit(unitsOf(d), a[0]);
        if (!u) die(1, `squad-state: unit '${a[0]}' not found`);
        const about = squash(a[1], 1200), links = a[1] === "" ? [] : [...new Set([...arr(u.links), a[1]])];
        if (link) { const bad = linksProblem(links as string[]); if (bad) die(2, `squad-state: set-unit-link: ${bad}`); }
        units(d, (x) => {
          const n = { ...x };
          if (link) { if (links.length) n.links = links; else delete n.links; }
          else if (about) n.about = about; else delete n.about;
          return n;
        });
      });
    }
    case "set-unit-urgent": {
      // A unit the operator needs first (U168): its Builder ranks ahead of every non-urgent
      // candidate and starts even at max_builders. Lives on the unit like hold, doc-only (no
      // migration); register-plan re-runs keep it (the re-run only touches plan/plan_unit/deps/tier).
      need(2);
      const mode = a[1];
      if (!["on", "off"].includes(mode)) die(2, "squad-state: set-unit-urgent: want on|off");
      let why = "";
      for (let i = 2; i < a.length; i++) {
        if (a[i] !== "--why") usage();
        why = value(i++, "squad-state: set-unit-urgent: --why needs text");
      }
      return set((d) => {
        const u = firstUnit(unitsOf(d), a[0]);
        if (!u) die(1, `squad-state: unit '${a[0]}' not found`);
        if (u.status !== "planned" && u.status !== "dispatched") die(1, `squad-state: set-unit-urgent ${mode} requires a planned or dispatched unit (slug '${a[0]}')`);
        if (mode === "off" && !u.urgent) die(0);
        units(d, (u) => {
          const n = { ...u };
          if (mode === "on") {
            n.urgent = true;
            if (why !== "") n.urgent_why = why; else delete n.urgent_why;
          } else {
            delete n.urgent;
            delete n.urgent_why;
          }
          return n;
        });
      });
    }
    case "set-unit-wait":
      // No account/model is free for this unit's Builder: hold it until <epoch> (ready-units skips it).
      need(2);
      if (a[1] !== "" && !/^[0-9]+$/.test(a[1])) die(2, "squad-state: set-unit-wait: epoch must be digits");
      return set((d) => units(d, (u) => { const n = { ...u }; if (a[1] === "") delete n.wait_until; else n.wait_until = Number(a[1]); return n; }));
    case "set-unit-status": {
      need(2);
      const st = a[1];
      if (!["planned", "dispatched", "done"].includes(st)) die(2, `squad-state: invalid unit status '${st}'`);
      // A unit whose Builder stopped without a PR is not done: done without a recorded PR is refused;
      // --no-pr states it truly has none (local-only, no-code).
      let bwt = a[2] ?? "", noPr = a[3] === "--no-pr";
      if (bwt === "--no-pr") { noPr = true; bwt = ""; }
      return set((d) => {
        needUnit(d);
        // A cancelled unit only goes back to planned (which revives it) — so a Builder that finished
        // before the cancel can't silently resurrect it.
        if (st !== "planned" && unitsOf(d).some((u) => u?.slug === a[0] && u.status === "cancelled")) {
          die(1, `squad-state: unit is cancelled — set it planned to revive it (slug '${a[0]}')`);
        }
        if (st === "done" && !noPr && arr(d.units).some((u) => u?.slug === a[0] && alt(u.pr, "") === "")) {
          die(1, `squad-state: unit '${a[0]}' has no PR — record it with set-unit-pr, or pass --no-pr if it truly has none`);
        }
        // A unit with a recorded PR is done only once that PR merged: until then its Builder stays to
        // fix checks, conflicts and review threads, and the loop marks the unit done and retires the
        // Builder on the merge (lifecycle.ts 1b/1c). --no-pr does not skip this: it claims there is no
        // PR, and there is one. The file backend has no loop to mark it done, so it keeps the old rule.
        const prUnit = st === "done" && b instanceof StoreBackend ? firstUnit(unitsOf(d), a[0]) : null;
        if (prUnit && alt(prUnit.pr, "") !== "") {
          const pr = String(prUnit.pr), state = observedPrState(b as StoreBackend, d, a[0], pr);
          if (state !== "MERGED") {
            const said = state === null ? "has no observed state yet (the loop has not read it)" : `is ${state.toLowerCase()}`;
            const closed = state === "CLOSED" ? "; a closed PR needs a new PR (set-unit-pr) or cancel-unit" : "";
            die(1, `squad-state: unit '${a[0]}' is not done — its PR #${pr} ${said}. The loop marks the unit done and closes its Builder when the PR merges${closed}`);
          }
        }
        units(d, (u) => {
          const n = { ...u, status: st };
          if (st === "planned" && u.status === "cancelled" && b instanceof StoreBackend) {
            const m = b.store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC").get(b.project, b.topic, u.builder_wt ?? "") as Row | null;
            if (m) clearCancellationWish(b.store, m, a[0]);
          }
          if (st === "dispatched") delete n.wait_until;
          // U9: a running hold belongs to the dispatch it was put on: a unit leaving dispatched drops it.
          if (st !== "dispatched" || u.status !== "dispatched") delete n.running_hold;
          if (st === "planned") for (const k of ["superseded_by", "cancel_reason", "cancelled_at", "into_merged"]) delete n[k];
          if (bwt !== "") n.builder_wt = bwt;
          return n;
        });
      });
    }
    case "set-unit-pr": {
      // <pr> is '#123', '123' or a GitHub PR URL ending in /pull/<n>; the bare number is stored. "" clears it.
      need(1);
      const given = a[1] ?? "";
      let pr = given.startsWith("#") ? given.slice(1) : given;
      pr = pr.match(/^https?:\/\/\S+\/pull\/([0-9]+)\/?$/)?.[1] ?? pr;
      if (pr !== "" && !/^[0-9]+$/.test(pr)) die(1, `squad-state: set-unit-pr: '${given}' is not a PR — pass #123, 123, or a GitHub .../pull/<n> URL`);
      return set((d) => knownUnit(d, (u) => { const n = { ...u }; if (pr === "") delete n.pr; else n.pr = pr; return n; }));
    }
    case "cancel-unit": return cancelUnit(file, a, b);
    case "add-leftover": {
      // A worktree that couldn't be removed without losing work (close-role keeps it; the sweep drops it
      // once provably safe). Upsert by wt; files keeps the first 20 names (n_files carries the total).
      need(5);
      const [wt, path, branch, reason, waits] = a;
      let unit = "", n = "", up = "";
      const files: string[] = [];
      for (let i = 5; i < a.length; i++) {
        const f = a[i];
        if (!["--unit", "--file", "--n-files", "--unpushed"].includes(f)) die(2, `squad-state: add-leftover: unexpected arg '${f}'`);
        const v = value(i++, `squad-state: add-leftover: ${f} needs a value`);
        if ((f === "--n-files" || f === "--unpushed") && !/^[0-9]+$/.test(v)) die(2, `squad-state: add-leftover: ${f} must be digits`);
        if (f === "--unit") unit = v; else if (f === "--file") files.push(v); else if (f === "--n-files") n = v; else up = v;
      }
      return set((d) => {
        d.leftovers = [...arr(d.leftovers).filter((l) => l?.wt !== wt), { wt, path, branch, reason, waits_on: waits, files: files.slice(0, 20),
          n_files: n === "" ? files.length : Number(n), unpushed: up === "" ? 0 : Number(up), recorded_at: nowDate(), ...(unit === "" ? {} : { unit }) }];
      });
    }
    case "drop-leftover": need(1); return set((d) => { d.leftovers = arr(d.leftovers).filter((l) => l?.wt !== a[0]); });
    case "leftovers":
      for (const l of arr(b.load().leftovers)) {
        say(tsv([l.wt, l.path, l.branch, interp(alt(l.n_files, 0)), interp(alt(l.unpushed, 0)), l.waits_on]));
      }
      return;
    case "set-into-merged":
      // The sweep calls this when a cancelled unit's into-PR merges — its dependents unblock.
      need(1);
      return set((d) => {
        if (!unitsOf(d).some((u) => u?.slug === a[0] && u.status === "cancelled")) die(1, `squad-state: set-into-merged: unit '${a[0]}' is not cancelled`);
        units(d, (u) => ({ ...u, into_merged: true }));
      });
    case "approve-plan":
      // The operator's approval of a plan (the `plan drafted` checkpoint): durable, so a restarted Lead
      // never re-builds an unapproved plan or re-asks for a nod already given.
      need(1);
      refusePlanCopy("approve-plan", cliPlanPath(a[0]));
      refuseStopped("approve-plan", cliPlanPath(a[0]), b);
      return set((d) => {
        const p = cliPlanPath(a[0]);
        if (b instanceof StoreBackend) endStop(b.store, b.project, b.topic, p, now());
        d.approved_plans = unique([...arr(d.approved_plans), p]);
        saveApprovedCopy(p);
        // U3: approving the plan again after a resume is its revalidation: its held units are marked,
        // and the Lead's register-plan of it frees them with the revised deps.
        d.units = unitsOf(d).map((u) => (u?.status === "planned" && truthy(alt(u.hold, false)) && u.hold_reason === REVALIDATE_WHY && canon(u.plan) === p ? { ...u, revalidated: true } : u));
      });
    case "revoke-plan": return revokePlan(a, b);
    case "plan-approved": {
      // An EMPTY plan id is ad-hoc / operator-directed work (no gated plan) -> yes.
      if (!a[0]) return say("yes");
      const p = cliPlanPath(a[0]);
      return say(arr(b.load().approved_plans).some((x) => canon(x) === p) ? "yes" : "no");
    }
    case "propose-squad": {
      // A role files a new squad for the operator to start or dismiss. Upsert by id while it is open.
      need(4);
      const [id, topic, repo, framing] = a;
      const refuse = (msg: string, code = 2) => die(code, `squad-state: propose-squad: ${msg}`);
      // The board's Discuss types the id into the Studio's chat as the operator, inside a command: a plain word only.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) refuse("id must be up to 64 letters, digits, '.', '_' or '-', starting with a letter or digit");
      const flags: Record<string, string> = {};
      for (let i = 4; i < a.length; i += 2) {
        const name = a[i].slice(2);
        if (!a[i].startsWith("--") || !["type", "start", "autonomy", "from", "answers", "project"].includes(name)) refuse(`unknown argument '${a[i]}'`);
        flags[name] = value(i, `squad-state: propose-squad: ${a[i]} needs a value`);
      }
      const bad = proposalFieldError({ slug: topic, type: flags.type, start: flags.start, autonomy: flags.autonomy }, { flag: "--" });
      if (bad) refuse(bad);
      if (flags.from !== undefined && !/^(lead|thinker(-[A-Za-z0-9._-]+)?)$/.test(flags.from)) refuse(`--from must be lead, thinker or thinker-<suffix> (got '${flags.from}')`);
      // proposal-home U2: another project's proposal is a row on its board, not an entry in this squad's doc.
      const { project: named, ...kept } = flags;
      if (!(b instanceof StoreBackend)) {
        if (named !== undefined) refuse("--project needs the loop's store", 1);
      } else {
        const own = repo === "-" ? String(alt(b.load().repo, "")) : repo;
        const to = proposalTarget(b.store.db, b.project, own, named === undefined ? undefined : { project: named, given: repo });
        if (to && "error" in to) refuse(to.error, 1);
        else if (to) {
          if (flags.answers !== undefined) refuse(`--answers: this proposal goes on ${to.project}'s board, and the question belongs to ${b.project}`);
          const file = () => {
            const r = fileProjectProposal(b.store, to.project, { framing, slug: topic, type: flags.type, start: flags.start, autonomy: flags.autonomy },
              `squad:${b.project}/${b.topic}:${flags.from ?? "lead"}`);
            return "error" in r ? refuse(r.error, 1) : r.id;
          };
          // An open proposal of this squad under the same id moves: both cards would otherwise stay.
          const here = (p: Doc) => p?.id === id && openProposal(p);
          const moves = arr(b.load().proposed_squads).some(here);
          const filed = moves ? set((d) => {
            const n = file();
            d.proposed_squads = arr(d.proposed_squads).filter((p) => !here(p));
            return n;
          }) : file();
          return say(`squad-state: proposal ${filed} (squad ${topic}) is on ${to.project}'s board${moves ? " (moved from this squad)" : ""}`);
        }
      }
      set((d) => {
        const own = repo === "-" ? String(alt(d.repo, "")) : repo;
        if (!own) refuse(repo === "-" ? "repo '-' means this squad's repo, and the squad has none: name the repo" : "repo is empty", 1);
        const old = arr(d.proposed_squads).find((p) => p?.id === id);
        if (old && !openProposal(old)) refuse(`id '${id}' is already used by a ${old.status} proposal: pick another id`, 1);
        if (flags.answers !== undefined && b.asking(flags.answers)?.status !== "open") refuse(`--answers: '${flags.answers}' is not an open question of this squad`, 1);
        d.proposed_squads = [...arr(d.proposed_squads).filter((p) => p?.id !== id),
          { id, topic, repo: own, framing, status: "proposed", since: nowDate(), ...kept }];
      });
      return say(`squad-state: proposal '${id}' (squad ${topic}) is on the board`);
    }
    case "set-proposal-status": {
      need(2);
      if (!(PROPOSAL_STATUSES as readonly string[]).includes(a[1])) die(2, `squad-state: invalid proposal status '${a[1]}'`);
      const wi = a.indexOf("--why");
      const why = wi >= 0 ? (a[wi + 1] ?? "") : "";
      const si = a.indexOf("--spawned-as");
      const spawnedAs = si >= 0 ? (a[si + 1] ?? "") : undefined;
      if (spawnedAs !== undefined && (a[1] !== "spawned" || !topicOk(spawnedAs))) die(2, `squad-state: --spawned-as takes a squad topic, with status spawned (got '${a[1]} ${spawnedAs}')`);
      if (!arr(b.load().proposed_squads).some((p) => p?.id === a[0])) die(1, `squad-state: no proposal '${a[0]}'`);
      return set((d) => setProposal(d, a[0], a[1], { why, spawned_as: spawnedAs }));
    }
    case "set-devenv": need(1); return set((d) => { d.devenv = a[0]; });
    case "add-cleanup":
      // A teardown command close-squad runs (a dev server, a docker stack started detached). No dup.
      need(1);
      return set((d) => { d.cleanup = unique([...arr(d.cleanup), a[0]]); });
    case "add-assignment":
      need(3);
      return set((d) => { d.assignments = [...arr(d.assignments), { builder: a[0], unit: a[1], thinker: a[2] }]; });
    case "set-autonomy":
      need(1);
      if (a[0] !== "checkpoints" && a[0] !== "lfg") die(2, `squad-state: invalid autonomy '${a[0]}'`);
      return set((d) => { d.autonomy = a[0]; });
    case "keep-researchers":
      // researcher-retire U1: on keeps the squad's finished Researchers (reconcilers/members.ts retires them by default).
      need(1);
      if (a[0] !== "on" && a[0] !== "off") die(2, `squad-state: keep-researchers: want on|off (got '${a[0]}')`);
      if (!b.live()) die(1, `squad-state: keep-researchers: ${basename(file, ".json")} has no live squad (closed or never started)`);
      return set((d) => { if (a[0] === "on") d.keep_researchers = true; else delete d.keep_researchers; });
    case "set-type":
      need(1);
      if (a[0] !== "feature" && a[0] !== "testing") die(2, `squad-state: invalid type '${a[0]}'`);
      return set((d) => { d.type = a[0]; });
    case "set-status": {
      need(1);
      if (!["running", "blocked", "waiting-on-you", "suspended", "done", "failed"].includes(a[0])) die(2, `squad-state: invalid status '${a[0]}'`);
      const prev = set((d) => {
        // A squad is done only once every unit landed (a unit is done when its PR merges — the sweep marks
        // it): a feature squad refuses while any unit is dispatched, planned or held (settle()'s lists,
        // squad-done-definition U2); a testing squad keeps the dispatched-only rule. A Tester member or no
        // units does not refuse.
        if (a[0] === "done") {
          const us = arr(d.units);
          const f = settle({ type: d.type, units: us, members: [] });
          const feature = String(alt(d.type, "feature")) === "feature";
          const lines: string[] = [];
          if (f.dispatched.length) {
            const disp = us.filter((u) => u?.status === "dispatched")
              .map((u) => `${interp(u.slug)} (${alt(u.pr, "") !== "" ? `PR #${interp(u.pr)}` : "no PR"})`).join(", ");
            lines.push(`unit(s) still dispatched — ${disp} — a unit is done when its PR merges (the sweep marks it) — merge its PR, or cancel-unit <slug> --why "<why>"`);
          }
          if (feature) {
            const by = (slug: string) => us.find((u) => String(u?.slug ?? "?") === slug);
            for (const slug of f.planned) {
              const hd = f.waiting.includes(slug) ? arr(by(slug)?.deps).map(String).filter((x) => f.held.includes(x)) : [];
              lines.push(hd.length ? `unit ${slug} is planned and not started — waits on held ${hd.join(", ")}; cancelling ${hd.join(", ")} cancels it too — cancel-unit ${slug} --why "<why>", or leave it for its Builder`
                : `unit ${slug} is planned and not started — cancel-unit ${slug} --why "<why>", or leave it for its Builder`);
            }
            for (const slug of f.held) {
              const u = by(slug);
              const kind = holdKind(u);
              if (kind === "reason") lines.push(`unit ${slug} is held (${interp(u.hold_reason)}) — set-unit-hold ${slug} off, or cancel-unit ${slug} --why "<why>"`);
              else if (kind === "plan") lines.push(`unit ${slug} is held by its plan — drop HELD from the plan line and register-plan again, or cancel-unit ${slug} --why "<why>"`);
              else lines.push(`unit ${slug} is a held follow-up — promote it with add-role.sh <project> <topic> builder ${slug}, or cancel-unit ${slug} --why "<why>"`);
            }
          }
          if (feature) { const t = tryItRefusal(b, file, d, us); if (t) lines.push(t); }
          if (lines.length) die(1, `squad-state: refusing done: ${lines.join("\n  ")}\n  or leave the squad parked; it is not done`);
        }
        const was = raw(alt(d.status, ""));
        d.status = a[0];
        return was;
      });
      // Journal the finish in the Lead's journal (state/<project>/squads/<topic>.json locates it).
      // Best-effort: a note that can't be written warns but never undoes the status write.
      if (a[0] === "done" && prev !== "done") {
        const sd = dirname(file);
        if (basename(sd) !== "squads") return warn(`squad-state: warning: '${file}' is not state/<project>/squads/<topic>.json — skipping journal note`);
        const r = spawnSync(join(dirname(dirname(import.meta.dir)), "role", "journal.sh"), [basename(dirname(sd)), basename(file, ".json"), "lead", "add", "decision",
          "squad set to done", "squad-state.sh set-status done: no unit still open, handed to the operator to close (board Close squad, or /ds-close-squad)"], { stdio: "ignore" });
        if (r.status !== 0) warn("squad-state: warning: journal note failed (continuing)");
      }
      return;
    }
    case "enqueue-question":
    case "decide-question":
    case "self-start-plan": {
      need(4);
      if (a[2] !== "true" && a[2] !== "false") die(2, "squad-state: blocking must be true|false");
      // A bad choices/picker JSON fails as jq's --argjson did.
      const parse = (s: string) => {
        try { return JSON.parse(s); } catch {
          warn("jq: invalid JSON text passed to --argjson\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq");
          return die(1, "squad-state: refusing to write empty/invalid state");
        }
      };
      const [id, asker, , q, wt = "", sug = "", why = "", opts = "", title = "", , , pr = "", docPath = ""] = a;
      const choices = parse(a[9] || "[]"), picker = parse(a[10] || "{}");
      const entry = {
        id, asker, blocking: a[2] === "true", question: q, since: nowDate(),
        ...(wt === "" ? {} : { card_wt: wt }), ...(sug === "" ? {} : { suggestion: sug }), ...(why === "" ? {} : { why }),
        ...(opts === "" ? {} : { options: opts.split("|").filter((x) => x !== "") }), ...(title === "" ? {} : { title }),
        ...(eq(choices, []) ? {} : { choices }), ...(/^[0-9]+$/.test(pr) ? { pr: Number(pr) } : {}), ...(docPath === "" ? {} : { doc_path: docPath }),
        ...Object.fromEntries(Object.entries(picker ?? {}).filter(([k, v]) => v !== null && v !== "" && !LOOP_KEYS.has(k))) };
      refusePrQuestion(cmd, file, id, asker, b);
      if (cmd === "enqueue-question") {
        // afk-quieter: while the operator is away a Lead's or Thinker's ordinary question comes rated
        // (conventions/afk.md), whoever calls this: the rule ask-operator.sh applies, with its exemptions.
        const e = entry as Record<string, unknown>;
        const rater = asker === "lead" || asker === "thinker" || asker.startsWith("thinker-");
        if (b instanceof StoreBackend && rater && !(RISKS as readonly unknown[]).includes(e.afk_risk) && e.source !== "picker" && !e.pr
          && afkSpell(b.store, b.project, now()) && b.load().autonomy !== "lfg")
          die(1, `squad-state: enqueue-question: the operator is away (AFK is on for ${b.project}): ask with ask-operator.sh and rate it (--afk-risk low|medium|high --risk-why "<why>", conventions/afk.md)`);
        return set((d) => { d.waiting_on_you = [...arr(d.waiting_on_you).filter((x) => x?.id !== id), entry]; });
      }
      if (cmd === "self-start-plan") return selfStartPlan(file, b, entry, parse(a[13] || "{}"));
      // afk-decide: the asking is a row answered at once via afk, in the same write as its afk_decisions row, so no
      // reader ever sees it open. An open asking of the same id closes with it; the squad never waits on it.
      if (!(b instanceof StoreBackend)) die(1, "squad-state: decide-question: an AFK decision needs the loop's store (a loop root)");
      if (!sug) die(2, "squad-state: decide-question: the suggestion is the decision, and it is empty");
      const dec = parse(a[13] || "{}");
      if (!["low", "medium"].includes(dec?.risk) || typeof dec?.why !== "string" || !dec.why) die(2, "squad-state: decide-question: the decision JSON needs risk low|medium and why");
      // The store enforces the AFK rules itself (conventions/afk.md), whoever calls it: a spell is on, the caller is
      // this squad's Thinker deciding its own question, and a plan approval is only ever medium and `approved`.
      if (!afkSpell(b.store, b.project, now())) die(1, `squad-state: decide-question: AFK is off for ${b.project}; ask the operator`);
      const who = callerMember(b.topic, b);
      if (!ownThinker(who, b, asker))
        die(1, `squad-state: decide-question: only the ${b.topic} Thinker decides its own question while AFK (you are ${who ? `the ${who.role} of ${who.squad}` : "unknown"}, the asker is ${asker})`);
      if (isPlanApproval(entry) && (dec.risk !== "medium" || sug !== "approved"))
        die(1, "squad-state: decide-question: a plan approval is decided only as medium with the suggestion approved");
      if (isPlanApproval(entry) && dec.plan) refuseStopped(cmd, cliPlanPath(join(stateRoot(), String(dec.plan))), b);
      if (dec.asked && !isPlanApproval(entry)) die(1, "squad-state: decide-question: only a plan approval is marked as asked for by the operator");
      const { wt: card, left } = b.update((d) => {
        const gone = dropEntry(d, id);
        questions.open(b.store, b.project, b.topic, entry);
        const row = questions.latest(b.store, b.project, b.topic, id);
        recordDecision(b.store, { project: b.project, squad: b.topic, question: id, seq: row ? Number(row.seq) : null, asker,
          risk: dec.risk, why: dec.why, unit: dec.unit || undefined, plan: dec.plan || undefined, asked: dec.asked || undefined }, now());
        return gone;
      }, { id, text: sug, via: "afk" });
      // A re-asked open card closed: clear its NEEDS YOU note as resolve-question does.
      clearCardNote(card, left, "decided");
      return;
    }
    case "resolve-question": {
      need(1);
      const id = a[0];
      let text = "", via: questions.Via = "terminal";
      for (let i = 1; i < a.length; i++) {
        if (a[i] === "--answer") text = value(i++, "squad-state: resolve-question: --answer needs a value");
        else if (a[i] === "--via") {
          const v = value(i++, "squad-state: resolve-question: --via needs a value (terminal|picker|board|reality|afk)");
          if (!(questions.VIAS as readonly string[]).includes(v)) die(2, `squad-state: resolve-question: invalid --via '${v}' (terminal|picker|board|reality|afk)`);
          via = v as questions.Via;
        }
      }
      // forged PR answer guard: `--via board` on the loop's PR question would look like the operator's answer
      // (fulfil/answer.ts acts on it), and only the board writes that: refused for every caller, a replayed child included.
      if (/^pr-\d+$/.test(id) && via === "board") die(1, `squad-state: resolve-question: '${id}' is the loop's PR question — only the board records the operator's answer to it, so --via board is refused.`);
      // small-plans-start-themselves: a plan starts by itself on the operator's own board answer, so no role writes one.
      const by = via === "board" ? callerMember(basename(file, ".json"), b) : null;
      if (by && by.role !== "studio") die(1, `squad-state: resolve-question: --via board is the operator's own answer on the board, and you are the ${by.role} of ${by.squad}: close it with --via terminal.`);
      if (id.startsWith("plan-")) refusePlanResolve(file, id, b);
      refusePrResolve(file, id, b);
      // The last answer also ends waiting-on-you (set by ask-operator.sh).
      const { wt, left } = b.update((d) => dropEntry(d, id), { id, text, via });
      // Answered: clear the asker's "NEEDS YOU" card note (set by ask-operator.sh) unless another open
      // question still sits on that card. Best-effort — the board is already right.
      clearCardNote(wt, left, "answered");
      return;
    }
    case "question": {
      need(1);
      const q = b.asking(a[0]);
      if (!q) die(1, `squad-state: question: no open or answered question '${a[0]}' in this squad`);
      return say(JSON.stringify(q));
    }
    case "answered-questions": {
      const opts: { limit?: number; before?: number } = {};
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== "--limit" && a[i] !== "--before") die(2, `squad-state: answered-questions: unexpected arg '${a[i]}'`);
        const v = value(i, `squad-state: answered-questions: ${a[i]} needs a value`);
        if (!/^[0-9]+$/.test(v)) die(2, `squad-state: answered-questions: ${a[i]} must be digits`);
        opts[a[i] === "--limit" ? "limit" : "before"] = Number(v);
        i++;
      }
      for (const r of b.answered(opts)) {
        say(tsv([r.seq, r.id, r.answered_at === null ? null : todate(Number(r.answered_at)), r.answered_via, r.title ?? r.question, r.answer]));
      }
      return;
    }
    case "log-assumption":
      need(2);
      return set((d) => { d.lfg_assumptions = [...arr(d.lfg_assumptions), { decision: a[0], rationale: a[1], at: nowDate() }]; });
    default:
      usage();
  }
}

// Fold a unit's work elsewhere: it becomes `cancelled` (recording what superseded it), its Builder row
// stays until the loop closes it, and the sweep's questions about that Builder clear. Every refusal exits 1 having written
// nothing. close-role.sh --cancel calls it (state only; the Builder's terminals and worktree are
// loop's job). Idempotent: a second run on a cancelled unit updates --into/--why only.
function cancelUnit(file: string, a: string[], b: Backend): void {
  if (a.length < 1) usage();
  const slug = a[0];
  let into = "", why = "", check = false;
  for (let i = 1; i < a.length; i++) {
    if (a[i] === "--check") { check = true; continue; }
    if (a[i] !== "--into" && a[i] !== "--why") die(2, `squad-state: cancel-unit: unexpected arg '${a[i]}'`);
    if (i + 1 >= a.length) die(2, `squad-state: cancel-unit: ${a[i]} needs a value`);
    if (a[i] === "--into") into = a[++i]; else why = a[++i];
  }
  // Resolve --into: a unit slug stays it; U<n> resolves to the slug whose plan_unit it is; #N/PR#N
  // becomes PR#N. Absent = the work was dropped, not folded.
  const target = (doc: Doc): string => {
    const us = unitsOf(doc);
    if (!us.some((u) => u?.slug === slug)) die(1, `squad-state: cancel-unit: no unit '${slug}'`);
    if (us.some((u) => u?.slug === slug && u.status === "done")) die(1, `squad-state: cancel-unit: unit '${slug}' is done — merged work can't be cancelled`);
    if (into === "") return "";
    let r: string;
    if (/^(PR)?#[0-9]/.test(into)) {
      const n = (into.startsWith("PR#") ? into.slice(3) : into).replace(/^#/, "");
      if (!/^[0-9]+$/.test(n)) die(1, `squad-state: cancel-unit: --into '${into}' is not a PR number (want #N or PR#N)`);
      r = `PR#${n}`;
    } else if (/^U[0-9]+[a-z]?$/.test(into)) {
      const m = us.filter((u) => u?.plan_unit === into).map((u) => raw(u.slug));
      if (!m.length) die(1, `squad-state: cancel-unit: --into '${into}' matches no unit (no plan_unit ${into} in state)`);
      if (m.length > 1) die(1, `squad-state: cancel-unit: --into '${into}' is ambiguous — use the slug (matches: ${m.join(",")})`);
      r = m[0];
    } else {
      if (!us.some((u) => u?.slug === into)) die(1, `squad-state: cancel-unit: --into '${into}' names no unit in state`);
      r = into;
    }
    if (r === slug) die(1, `squad-state: cancel-unit: --into '${into}' names the unit itself`);
    return r;
  };
  // --check is close-role's preflight: validate everything, print the resolved target, write nothing.
  if (check) { const r = target(b.load()); return say(`into=${r || "none"}`); }
  b.update((d) => {
    const r = target(d), us = unitsOf(d), ms = arr(d.members);
    const bwt = raw(alt(us.filter((u) => u?.slug === slug).map((u) => u.builder_wt)[0], ""));
    const m = bwt === "" ? undefined : ms.find((x) => x?.wt === bwt);
    const label = m ? `${m.role ?? ""}${alt(m.suffix, "") !== "" ? `-${m.suffix}` : ""}` || `builder-${slug}` : `builder-${slug}`;
    d.units = us.map((u) => {
      if (u?.slug !== slug) return u;
      const n = { ...u, status: "cancelled" };
      if (r !== "") n.superseded_by = r;
      if (why !== "") n.cancel_reason = why;
      if (alt(n.cancelled_at, "") === "") n.cancelled_at = nowDate();
      delete n.wait_until;
      return n;
    });
    if (m && b instanceof StoreBackend && !sharedBuilder(b.store, { project: b.project, squad: b.topic, builder_wt: bwt, slug })) {
      const row = b.store.db.query("SELECT id FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC").get(b.project, b.topic, bwt) as Row | null;
      if (row) b.store.want("member", String(row.id), "gone", { by: "cancel-unit", payload: { cancel: { unit: slug, into: r, why } } });
    }
    // U1: a Builder queued for it and not started yet has no worktree to close; it goes now.
    if (b instanceof StoreBackend)
      for (const q of unitWishes(b.store, b.project, b.topic, slug)) withdraw(b.store, q, "cancelled", "cancel-unit", why || undefined);
    // The sweep's questions about this Builder are `sweep-<topic>.<label>-<cksum>` — matched exactly
    // (anchored both ends, so cancelling builder-u2 never touches builder-u2-fix).
    const lit = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "\\$&");
    const re = new RegExp(`^sweep-${lit(basename(file, ".json"))}\\.${lit(label)}(\\|recheck)?-[0-9]+$`);
    d.waiting_on_you = arr(d.waiting_on_you).filter((e) => !re.test(raw(alt(e?.id, ""))));
    if (d.status === "waiting-on-you" && d.waiting_on_you.length === 0) d.status = "running";
  });
  const doc = b.load(), us = unitsOf(doc);
  const fin = alt(us.filter((u) => u?.slug === slug).map((u) => u.superseded_by)[0], "");
  say(fin === "" ? `cancelled ${slug}` : `cancelled ${slug} -> ${raw(fin)}`);
  // One line per planned dependent, so the Lead sees what this unblocked.
  const t = Date.now() / 1000;
  for (const d of us.filter((u) => u?.status === "planned" && arr(u.deps).some((x) => eq(x, slug)))) {
    const unmet = arr(d.deps).filter((s) => !satisfied(us, s, d.slug));
    const unmetx = extUnmet(file, b, d);
    const self = interp(d.slug);
    if (unmet.length) say(`dependent ${self}: now blocked by ${interp(unmet[0])}${dropped(firstUnit(us, unmet[0])) ? ` ${DROPPED}` : ""}`);
    else if (unmetx.length) say(`dependent ${self}: now blocked by ${interp(unmetx[0])}`);
    else if (truthy(alt(d.hold, false))) say(`dependent ${self}: now blocked (held)`);
    else if (cmp(alt(d.wait_until, 0), t) > 0) say(`dependent ${self}: now blocked (waiting)`);
    else say(`dependent ${self}: now ready`);
  }
}

// hold-cancels-queue-undo-approval U2: take back a plan approval recorded by mistake. The plan leaves
// approved_plans (revoked_plans keeps who, when and why), its approved copy is moved aside (never
// deleted) so ask-operator.sh reads it as never approved, and what the approval set off is undone:
// each not-done unit of the plan loses its queued Builder in this write (queued-builder.ts withdraw,
// whoever filed it, as set-unit-hold and cancel-unit do), and a started Builder gets a dependency
// pause on the plan (work and worktree kept) that approve-plan of it releases (dependency-waits).
// The squad's Lead gets one message. The JSON backend has no Builders to touch: the doc change only.
function revokePlan(a: string[], b: Backend): void {
  if (a.length < 1) usage();
  let why = "", keep = false;
  for (let i = 1; i < a.length; i++) {
    if (a[i] === "--keep-started") { keep = true; continue; }
    if (a[i] !== "--why") die(2, `squad-state: revoke-plan: unexpected arg '${a[i]}'`);
    if (i + 1 >= a.length) die(2, "squad-state: revoke-plan: --why needs text");
    why = a[++i];
  }
  if (!why.trim()) die(2, "squad-state: revoke-plan requires --why <text>");
  const p = cliPlanPath(a[0]);
  if (!arr(b.load().approved_plans).some((x) => canon(x) === p)) return say(`not approved: ${p} — nothing to revoke`);
  const st = b instanceof StoreBackend ? b : null, at = now();
  const from = st ? senderAt(st.store, process.cwd()) : null;
  const by = process.env.DS_WHO || (from && from.role !== "unknown" ? from.role : "operator");
  const lines: string[] = [], dropped: string[] = [], toPause: { slug: string; m: Row }[] = [];
  b.update((d) => {
    d.approved_plans = arr(d.approved_plans).filter((x) => canon(x) !== p);
    d.revoked_plans = [...arr(d.revoked_plans), { plan: p, why, at: todate(at), by }];
    if (st) for (const u of unitsOf(d).filter((u) => canon(u?.plan) === p && !["done", "cancelled"].includes(String(u.status)))) {
      const slug = String(u.slug);
      const queued = unitWishes(st.store, st.project, st.topic, slug);
      for (const m of queued) withdraw(st.store, m, "plan not approved", "revoke-plan", why, at);
      if (queued.length) { dropped.push(slug); lines.push(`${slug}: dropped — its queued Builder never starts`); continue; }
      const m = liveBuilder(st.store, st.project, st.topic, slug, String(u.builder_wt ?? ""));
      if (!m) lines.push(`${slug}: left — no Builder`);
      else if (keep) lines.push(`${slug}: left — Builder ${m.suffix} keeps working (--keep-started)`);
      else toPause.push({ slug, m });
    }
  });
  const paused: string[] = [];
  if (st) for (const { slug, m } of toPause) {
    const r = pauseForPlan(st.store, st.project, st.topic, String(m.suffix ?? ""), p, by, at);
    if (r) lines.push(`${slug}: left — Builder ${m.suffix} could not be paused (${r})`);
    else { paused.push(slug); lines.push(`${slug}: paused — Builder ${m.suffix} waits for the plan's approval (work kept)`); }
  }
  const copy = approvedCopyPath(p), stamp = todate(at).replace(/[-:]/g, "").replace("T", "-").replace("Z", "");
  let moved = "";
  if (existsSync(copy)) {
    const to = `${p.replace(/\.md$/, "")}.revoked-${stamp}.md`;
    try { renameSync(copy, to); moved = to; } catch (e) { warn(`squad-state: revoke-plan: warning: could not move ${copy}: ${(e as Error).message}`); }
  }
  say(`revoked: ${p}${moved ? ` (approved copy moved to ${basename(moved)})` : ""}`);
  for (const l of lines) say(l);
  if (!st) return say("note: no loop store here — no Builder was dropped or paused");
  const { store, project, topic } = st;
  store.event("plan_revoked", { project, squad: topic, payload: { plan: p, why, by, keep_started: keep, dropped, paused, moved: moved || null } });
  if (from!.role === "lead" && from!.squad === topic) return;
  // A self-started plan needs the operator's approval (refuseStopped): the Lead's own approve-plan would be refused.
  const ownStop = selfStartOf(store, project, topic, p) !== null;
  sendMessage(store, { to: { project, squad: topic, role: "lead", suffix: "" }, from: from!,
    subject: `Plan approval taken back: ${basename(p)}`,
    body: [`${by} took back the approval of ${p}: ${why}`, ...lines, ownStop ? "" : "approve-plan of it again releases the paused Builders; the ready units get new Builders."].filter(Boolean).join("\n"),
    key: `plan-revoked:${project}/${topic}:${p}:${at}` }, at);
}

// The unit's Builder that is not a queued wish: the newest member by slug or by the unit's worktree,
// wished running (a stopped or retired one has nothing to pause).
function liveBuilder(store: Store, project: string, squad: string, slug: string, wt: string): Row | null {
  return store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role = 'builder' AND (suffix = ? OR (? != '' AND wt = ?)) AND COALESCE(want, '') = 'running' ORDER BY id DESC LIMIT 1")
    .get(project, squad, slug, wt, wt) as Row | null;
}

// A dependency pause on the plan; a dependency pause already open (a wait-on) takes the plan as one
// more prerequisite. Returns why it could not, or null.
function pauseForPlan(store: Store, project: string, squad: string, suffix: string, plan: string, by: string, at: number): string | null {
  const ref: Prerequisite = { kind: "plan", project, squad, plan };
  const t = { project, squad, role: "builder", suffix };
  const open = intents(store, t).find((r) => r.scope === "member" && r.source === "dependency");
  if (open) {
    const refs = JSON.parse(String(open.prerequisites ?? "[]")) as Prerequisite[];
    if (!refs.some((r) => r.kind === "plan" && r.plan === plan))
      store.upsert("pause_intents", { scope: "member", project, squad, role: "builder", suffix, source: "dependency" }, { prerequisites: [...refs, ref] });
    return null;
  }
  try { pause(store, { scope: "member", ...t }, { source: "dependency", prerequisites: [ref], by: `revoke-plan (${by})` }, at); return null; }
  catch (e) { return (e as Error).message; }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  if (e.message) warn(e.message);
  process.exit(e.code);
}
