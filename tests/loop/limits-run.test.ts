// limits-run.test.ts — the cases of limits.test.ts that stop a member on its Run under the loop's coordinator pane. Split from limits.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in limits.test.ts.
import { beforeAll, afterAll, afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempRoot } from "./temp-roots.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { importMarkers } from "../../bin/loop/db/import-markers.ts";
import { alertRows } from "../../bin/loop/db/import-json.ts";
import { alertId } from "../../bin/loop/core/actuator.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Action, type Actuator, type Reconciler, type TickCtx } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { wake } from "../../bin/loop/pause/wake.ts";
import { since } from "../../bin/loop/core/events.ts";
import { dialog, LIMIT_RE, limitReset, scan, type Gate } from "../../bin/loop/capacity/fingerprints.ts";
import pending, { retireCapacityFacts } from "../../bin/loop/fulfil/pending.ts";
import request from "../../bin/loop/fulfil/request.ts";
import { accountBlock, pick as pickAccount } from "../../bin/loop/capacity/pick.ts";
import alertsReconciler, { dropAlerts } from "../../bin/loop/reconcilers/alerts.ts";
import { worker as accountOfWorker, makeLimits, pickLoop, type Pick, type PickArgs } from "../../bin/loop/reconcilers/limits.ts";
import record from "../../bin/loop/reconcilers/record.ts";
import { decide } from "../../bin/loop/core/decide.ts";
import { cleanupGlobs, limit, limitInt, limitLine } from "../../bin/loop/settings/limits.ts";
import { clearCredits, creditsHold } from "../../bin/loop/capacity/credits.ts";
import { setAccountEnabled } from "../../bin/loop/capacity/accounts.ts";
import { CHECKPOINT_S } from "../../bin/loop/pause/pause.ts";

// U150: a transient refusal is tried again every 15 minutes (DS_LOOP_RETRY_S); these tests step
// a retry one tick at a time. The spacing itself is tested in actuator.test.ts ("refusals").
beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { delete process.env.DS_LOOP_RETRY_S; });

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const SCREENS = join(ROOT, "tests", "fixtures", "loop", "screens");
const screen = (f: string) => readFileSync(join(SCREENS, f), "utf8");
const T = 1_792_144_800;   // tests/orca-adapter.sh's LN
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo/ds-dev-studio-";
const LEAD = `${WS}lead-demo`, THINKER = `${WS}thinker-demo`, BUILDER = `${WS}builder-u1-spike-loop-as-coordinator-demo`, STUDIO = `${WS.replace("ds-dev-studio-", "ds-fx-studio")}`;
const ACCT = "6b9a19e7-e78f-4a78-ba77-b573b3c9f95d";
const WEEKLY = "You've hit your weekly limit · resets Oct 31, 9pm (Europe/Berlin)";

// "resets 3pm" in the host zone: the next 15:00 after the anchor.
function next(anchor: number, h: number, mi = 0): number {
  const d = new Date(anchor * 1000), c = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi).getTime() / 1000;
  return c > anchor ? c : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, h, mi).getTime() / 1000;
}

// --- the reconciler -------------------------------------------------------------------------

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function roster(s: Store) {
  for (const [key, value] of [["lead", "claude sonnet spawn -"], ["thinker", "claude opus spawn -"], ["builder", "claude opus spawn -"]])
    s.upsert("config", { project: "fx", file: "roles.conf", key }, { value, observed_at: T });
}
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzlimits-")); temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  copyFileSync(join(import.meta.dir, "..", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  rmSync(join(d, "fx", "loop", "limited.json"), { force: true });
  const s = open(d); stores.push(s); importJson(s, d, () => {});
  roster(s);
  s.upsert("accounts", { agent: "claude", account: ACCT }, { observed_at: T });
  // dev-studio's default: the account of a worker none is recorded for (the Studio).
  s.upsert("accounts", { agent: "claude", account: "acct-a" }, { source: "orca", config_dir: d, is_default: 1, observed_at: T });
  for (const account of [ACCT, "acct-b"]) s.upsert("observed_accounts", { agent: "claude", account }, { updated: String(T), observed_at: T });
  // The fixture parks acct-b on a stale limit (an "expired" note); the decider reads real account
  // state, so these tests start unparked — a test needing a limit sets its own.
  s.db.run("UPDATE observed_accounts SET limited_until = NULL WHERE agent = 'claude'");
  s.db.run("UPDATE units SET status = 'dispatched' WHERE slug = 'u1-spike-loop-as-coordinator'");
  // The fixture's u1 PR is merged (its builder reads archived); these tests work a live unit, so
  // the PR reads reopened — the same reopen the phase path handles.
  s.upsert("observed_prs", { project: "fx", ref: "demo/u1-spike-loop-as-coordinator" }, { state: "OPEN", observed_at: T });
  return s;
}
function worker(s: Store, wt: string, state: string, o: { tail?: string; since?: number; out?: number } = {}) {
  s.upsert("observed_workers", { project: "fx", wt }, { state, tail: o.tail ?? "❯", tail_at: T, since: o.since ?? T - 900, last_output_at: o.out ?? T - 900, limited: null, gone_at: null, suspect: 0, observed_at: T });
}
const worker_ = (s: Store, wt: string) => accountOfWorker(s, "fx", member(s, wt), wt)?.account;
function usage(s: Store, session: string | null, weekly: string | null, account = ACCT) {
  s.upsert("observed_accounts", { agent: "claude", account }, { session_pct: session, session_reset: session ? String(T + 7200) : null, weekly_pct: weekly, weekly_reset: weekly ? String(T + 86400) : null, observed_at: T });
}
const conf = (s: Store, key: string, value: string) => s.upsert("config", { project: "fx", file: "limits.conf", key }, { value, observed_at: T });
type Picker = { calls: PickArgs[]; next: Pick | ((a: PickArgs) => Pick) };
function picker(next: Pick | ((a: PickArgs) => Pick) = null): Picker { return { calls: [], next }; }
const OTHER: Pick = { agent: "claude", model: "sonnet", effort: "-", account: "acct-b", fallback: false };
const SAME: Pick = { agent: "claude", model: "sonnet", effort: "-", account: ACCT, fallback: false };
function ctx(s: Store, at = T, poked = new Set<string>()): TickCtx { return { store: s, project: "fx", tick: 1, now: at, fired: [], poked }; }
async function limitsOnly(s: Store, p: Picker, at = T): Promise<Action[]> {
  const r = makeLimits({ pick: (a) => { p.calls.push(a); return typeof p.next === "function" ? p.next(a) : p.next; } });
  return (await r.run(ctx(s, at))) ?? [];
}
const reconcile = limitsOnly;
const member = (s: Store, wt: string) => s.db.query("SELECT * FROM members WHERE wt = ?").get(wt) as Row;
const episode = (s: Store, subject: string, kind: string) => s.get("episodes", { project: "fx", subject, kind });
const listed = (s: Store) => { const f = join(s.root, "fx", "loop", "limited.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
const kinds = (a: Action[]) => a.map((x) => x.kind);
// U154: the move is the decider's, not the reconciler's. These helpers run it directly: `stops`
// are its stop acts (payload.stop), `tells` its limit-recovery pokes.
const decided = (s: Store, at = T) => decide({ store: s, project: "fx", tick: 1, now: at, fired: [], poked: new Set<string>() });
const stops = (a: Action[]) => a.filter((x) => x.kind === "member" && (x.payload as Row)?.stop);
const tells = (a: Action[]) => a.filter((x) => x.kind === "poke");
// A live agent on the member (presence running) and a standing acted wish (a start happened, so
// the decider only considers stops).
function live(s: Store, wt: string, state = "idle") {
  s.upsert("observed_workers", { project: "fx", wt }, { presence: "running", account_at: T, state, observed_at: T });
  s.db.run("UPDATE members SET want = 'running', want_at = ?, want_result = 'fresh', status = 'running' WHERE wt = ?", [T - 60, wt]);
}

const isWait = (p: Pick) => !!p && "wait" in p;

// --- U40: stuck members move on their own --------------------------------------------------
// U154: the move is the decider's stop. These tests drive detection (reconcile) and the decider
// directly: a limited idle member gets one stop act with a stable episode; acting it (the seat,
// the restart) is the fulfil path's job.

describe("U40: stuck members move on their own", () => {
  const on = (s: Store, wt: string, account: string | null) => s.db.run("UPDATE members SET account = ? WHERE wt = ?", [account, wt]);
  const list = (s: Store) => s.db.run("UPDATE observed_accounts SET updated = ? WHERE agent = 'claude'", [String(T)]);
  const roster = (s: Store) => { for (const [key, value] of [["lead", "claude sonnet always"], ["thinker", "claude opus always"], ["builder", "claude sonnet ondemand"]]) s.upsert("config", { project: "", file: "roles.conf", key }, { value, observed_at: T }); };
  // Room on the listed accounts so a stop is owed (imported() already clears acct-b's stale limit).
  const room = (s: Store) => { usage(s, "10", "10", "acct-a"); usage(s, "10", "10", "acct-b"); };
  const bstop = (s: Store, at = T) => stops(decided(s, at)).filter((x) => x.member === BUILDER);
  const lstop = (s: Store, at = T) => stops(decided(s, at)).filter((x) => x.member === LEAD);
  const failedAlerts = (s: Store) => { const f = join(s.root, "fx", "alerts.json"); return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((a) => String(a.title ?? "").includes("Restart failed")) : []; };

  test("a Lead's limit stop is a plain member stop: no wish, no seat, no request file", async () => {
    const s = imported();
    on(s, LEAD, "acct-gone");
    worker(s, LEAD, "idle");
    live(s, LEAD, "idle");
    room(s);
    const run = String(s.get("squads", { project: "fx", topic: "demo" })!.run_id);
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { handle: "term_s", pane_key: "p:s", wt: LEAD, run_id: run, created_at: T, bound_at: T });
    expect(await reconcile(s, picker(OTHER))).toEqual([]);
    const d = lstop(s);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: "member", subject: `member:${member(s, LEAD).id}`, payload: { stop: true, why: "limit" } });
    // U153: detection and the decider write no wish and never touch the seat.
    expect(s.db.query("SELECT 1 FROM members WHERE restart_at IS NOT NULL").all()).toEqual([]);
    expect(s.get("coordinators", { project: "fx", squad: "demo" })).toMatchObject({ handle: "term_s" });
  });

  for (const [name, spoil] of [
    ["empty", (s: Store) => s.db.run("DELETE FROM observed_accounts")],
    ["stale", (s: Store) => s.db.run("UPDATE observed_accounts SET updated = ?", [String(T - 3600)])],
  ] as [string, (s: Store) => void][]) {
  }

  // issue #125, U3: the list comes from the accounts table, so the system login alone is a real one.
});

// U55, moved to reconcilers/record.ts by U149: limits judges the live main agent (worker()), and the
// record reconciler, after it in the loop, makes the record follow. `reconcile` here runs both, in that order.

// --- U65: a switch the actuator holds back keeps its pick ------------------------------------

// U65 is gone with the held pick: the decider re-picks from rows every tick, and a member start
// holds its pick only inside its own action (fulfil/member.ts placements). What remains is the
// sharing behavior: many limited members, one free account, paced by start slots.

describe("U5: a member on an account the operator switched off moves when idle", () => {
  const builderRow = (s: Store, value: string) => s.upsert("config", { project: "fx", file: "roles.conf", key: "builder" }, { value, observed_at: T });
  const mine = (a: Action[], wt: string) => a.filter((x) => x.member === wt);
  const off = (s: Store, at: number, enabled = false) => setAccountEnabled(s, { agent: "muse", account: "default", enabled, by: "test" }, at);
  // A Muse Builder on muse:default, idle with a live agent, roster `muse … <next>`.
  function museBuilder(next = "claude:opus:high", state = "idle"): Store {
    const s = imported();
    builderRow(s, `muse muse-spark-1.3 ondemand max ${next}`);
    s.db.run("UPDATE members SET agent = 'muse', model = 'muse-spark-1.3', account = 'default' WHERE wt = ?", [BUILDER]);
    s.upsert("observed_accounts", { agent: "muse", account: "default" }, { updated: String(T), observed_at: T });
    worker(s, BUILDER, state);
    live(s, BUILDER, state);
    return s;
  }
  const disabledId = (s: Store) => Number((s.db.query("SELECT max(id) AS id FROM events WHERE kind = 'account_disabled'").get() as Row).id);
  // The checkpoint ask, then (with no line written) the stop once CHECKPOINT_S passed.
  function stopAfterCheckpoint(s: Store, at: number): Action[] {
    const asked = mine(decided(s, at), BUILDER);
    expect(stops(asked)).toEqual([]);
    expect(asked.map((x) => String((x.payload as Row).text ?? ""))).toEqual([expect.stringContaining("bin/role/pause-checkpoint.sh")]);
    return stops(mine(decided(s, at + CHECKPOINT_S), BUILDER));
  }

  test("through the fulfillers: stopped once idle (a mid-turn stop drops), then started on claude:opus", async () => {
    const s = museBuilder();
    off(s, T - 60);
    s.db.run("CREATE TRIGGER proved AFTER INSERT ON stop_checkpoints BEGIN UPDATE stop_checkpoints SET state = 'verified' WHERE id = NEW.id; END");
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { handle: "term_loop", run_id: "run1", created_at: T - 3600, bound_at: T - 3600 });
    const [a] = stops(mine(decided(s), BUILDER));
    const memberFulfiller = (await import("../../bin/loop/fulfil/member.ts")).default;
    expect(memberFulfiller.stale!(a, { store: s, now: T } as never)).toBe(false);
    s.upsert("observed_workers", { project: "fx", wt: BUILDER }, { state: "working" });
    expect(memberFulfiller.stale!(a, { store: s, now: T } as never)).toBe(true);
    s.upsert("observed_workers", { project: "fx", wt: BUILDER }, { state: "idle" });
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const fulfillers = await load<Reconciler>(DIRS.fulfil), decider = (await import("../../bin/loop/core/decide.ts")).default;
    const loop = new Loop(s, { observers: [], reconcilers: [decider, ...fulfillers] }, act, { projects: () => ["fx"] });
    const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
    await tick(T);
    expect(orca.of("worker-stop").filter((c) => c.args[1] === BUILDER)).toHaveLength(1);
    s.upsert("observed_workers", { project: "fx", wt: BUILDER }, { presence: "none", account_at: T + 1, observed_at: T + 1 });
    await tick(T + 1);
    const started = orca.of("worker-start").filter((c) => c.args[1] === BUILDER);
    expect(started).toHaveLength(1);
    expect(member(s, BUILDER)).toMatchObject({ agent: "claude", model: "opus" });
    expect(String(started[0].args[2])).toContain("journal.sh fx demo builder-u1-spike-loop-as-coordinator briefing");
  });
});
