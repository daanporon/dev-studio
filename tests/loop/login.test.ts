// login.test.ts — claude-login-ended U2: an account whose Claude login ended is held host-wide
// (bin/loop/capacity/login.ts), from Claude's `· Please run /login` line on a member's screen or the usage
// probe's `login ended` note, on a temp copy of tests/fixtures/loop/state. Fixtures only: nothing here reads
// a credentials file.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, TickCtx } from "../../bin/loop/core/plugins.ts";
import { since } from "../../bin/loop/core/events.ts";
import { decide } from "../../bin/loop/core/decide.ts";
import { makeLimits } from "../../bin/loop/reconcilers/limits.ts";
import { scan, type Gate } from "../../bin/loop/capacity/fingerprints.ts";
import { accountBlock, pick } from "../../bin/loop/capacity/pick.ts";
import { setAccountEnabled } from "../../bin/loop/capacity/accounts.ts";
import { holdCredits } from "../../bin/loop/capacity/credits.ts";
import { clearLogin, heldNotice, holdLogin, liveLoginHolds, loginHold, LOGIN_HOLD_S } from "../../bin/loop/capacity/login.ts";
import { loginWorksAgain } from "../../bin/loop/squad/handoff.ts";
import { switchFacts } from "../../bin/loop/capacity/switches.ts";
import lift from "../../bin/loop/fulfil/lift.ts";
import { fakeMac, restoreMac, SECRET, tmuxRecord, WITHOUT_LOGIN } from "./mac-rig.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const LOGIN = join(ROOT, "tests", "fixtures", "login");
const fx = (f: string) => readFileSync(join(LOGIN, f), "utf8");
const SCREEN = fx("claude-login-ended.txt");
const LINE = "Login reached its time limit · Please run /login";
const T = 1_792_144_800;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo/ds-dev-studio-";
const LEAD = `${WS}lead-demo`, THINKER = `${WS}thinker-demo`, BUILDER = `${WS}builder-u1-spike-loop-as-coordinator-demo`;
const ACCT = "6b9a19e7-e78f-4a78-ba77-b573b3c9f95d";
const H = LOGIN_HOLD_S;
const PLAIN = "● Not logged in · Please run /login\n❯";
const UNLOCK = "Not logged in · Please run /login · Run in another terminal: security unlock-keychain";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  restoreMac();
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
// `backend`: the demo squad's, written once before the import (Orca without it).
function imported(backend?: string): Store {
  const d = mkdtempSync(join(tmpdir(), "zzlogin-")); temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  rmSync(join(d, "fx", "loop", "limited.json"), { force: true });
  const s = open(d); stores.push(s);
  if (backend) s.upsert("squads", { project: "fx", topic: "demo" }, { backend, observed_at: T, updated_at: T });
  importJson(s, d, () => {});
  for (const [key, value] of [["lead", "claude sonnet spawn -"], ["thinker", "claude opus spawn -"], ["builder", "claude opus spawn -"]])
    s.upsert("config", { project: "fx", file: "roles.conf", key }, { value, observed_at: T });
  s.upsert("accounts", { agent: "claude", account: ACCT }, { observed_at: T });
  for (const account of [ACCT, "acct-b"]) s.upsert("observed_accounts", { agent: "claude", account }, { updated: String(T), observed_at: T });
  s.db.run("UPDATE observed_accounts SET limited_until = NULL WHERE agent = 'claude'");
  s.db.run("UPDATE units SET status = 'dispatched' WHERE slug = 'u1-spike-loop-as-coordinator'");
  s.upsert("observed_prs", { project: "fx", ref: "demo/u1-spike-loop-as-coordinator" }, { state: "OPEN", observed_at: T });
  return s;
}
// `wt` runs Claude on `account`, idle with a live agent, showing `tail`.
function on(s: Store, wt: string, tail: string, account = ACCT, at = T) {
  s.db.run("UPDATE members SET agent = 'claude', model = 'opus', account = ? WHERE wt = ?", [account, wt]);
  s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", tail, tail_at: at, since: at - 900, last_output_at: at - 900, limited: null, gone_at: null, suspect: 0,
    presence: "running", account_at: at, observed_at: at });
  s.db.run("UPDATE members SET want = 'running', want_at = ?, want_result = 'fresh', status = 'running' WHERE wt = ?", [at - 60, wt]);
}
const probe = (s: Store, account: string, set: Row, at: number) =>
  s.upsert("observed_accounts", { agent: "claude", account }, { session_pct: "-", weekly_pct: "-", note: "-", updated: String(at), observed_at: at, ...set });
// The fixture's other Claude accounts (accounts.tsv acct-a, acct-b) held by the probe too: nowhere to go.
const others = (s: Store, at: number) => { for (const a of ["acct-a", "acct-b"]) probe(s, a, { note: `login ended · CLAUDE_CONFIG_DIR=/home/user/.claude-${a}` }, at); };
const ctx = (s: Store, at: number): TickCtx => ({ store: s, project: "fx", tick: 1, now: at, fired: [], poked: new Set<string>() });
const tick = (s: Store, at: number) => makeLimits().run(ctx(s, at));
const said = (s: Store, kind: string) => since(s, 0, { kinds: [kind] }).map((e) => JSON.parse(String(e.payload)) as Row);
const ended = (s: Store) => said(s, "account_login_ended");
const cleared = (s: Store) => said(s, "account_login_cleared");
const episode = (s: Store, wt: string) => s.get("episodes", { project: "fx", subject: wt, kind: "limited" });
const mine = (a: Action[], wt: string) => a.filter((x) => x.member === wt);
const decided = (s: Store, at: number) => decide(ctx(s, at));
const stops = (a: Action[]) => a.filter((x) => x.kind === "member" && (x.payload as Row)?.stop);
const tells = (a: Action[]) => a.filter((x) => x.kind === "poke");

describe("the screen line (fingerprints.ts CLAUDE_LOGIN_RE)", () => {
  const g = (agent: string | null, over: Partial<Gate> = {}): Gate => ({ agent, state: "idle", since: T - 30, lastOutput: T - 30, now: T, silentMin: 10, ...over });

  test("Claude's line reads as login: no reset, no dialog, at once on an idle worker", () => {
    for (const agent of ["claude", null]) expect(scan(SCREEN, g(agent))).toEqual({ reset: null, notice: LINE, dialog: false, kind: "login" });
    expect(scan(SCREEN, g("claude", { since: null, lastOutput: null }))).toMatchObject({ kind: "login" });
    expect(scan("  ⎿  API Error: 401 · Please run /login\n❯", g("claude"))).toMatchObject({ kind: "login", notice: "API Error: 401 · Please run /login" });
  });
  test("near misses: another agent, prose quoting it, an entry after it, a working worker with recent output", () => {
    expect(scan(SCREEN, g("muse"))).toBeNull();
    expect(scan(SCREEN, g("codex"))).toBeNull();
    expect(scan(fx("claude-login-quoted.txt"), g("claude"))).toBeNull();
    expect(scan(SCREEN.replace("\n\n───", "\n\n● Back after the login.\n\n───"), g("claude"))).toBeNull();
    expect(scan(SCREEN, g("claude", { state: "working", lastOutput: T - 30 }))).toBeNull();
  });
  test("a narrow pane's wrapped line is read whole", () => {
    const wrapped = `● Login reached its time limit ·\n  Please run /login\n❯`;
    expect(scan(wrapped, g("claude"))).toMatchObject({ kind: "login", notice: LINE });
    expect(scan(`● Login reached its time limit ·\nPlease run /login\n❯`, g("claude"))).toBeNull();   // not indented under it
  });
  test("a long line is cut to the notice size and keeps its tail", () => {
    const r = scan(`● ${"x".repeat(400)} · Please run /login\n❯`, g("claude"))!;
    expect(r.kind).toBe("login");
    expect(Buffer.byteLength(r.notice)).toBeLessThanOrEqual(160);
    expect(r.notice).toEndWith("· Please run /login");
  });
  test("the line with the unlock-keychain advice is its own kind, in each shape Claude draws it", () => {
    const shapes = {
      dot: `● ${UNLOCK}\n❯`, record: `⏺ ${UNLOCK}\n❯`, result: `● Bash(make)\n  ⎿  ${UNLOCK}\n❯`,
      "no-break space": `●\u00a0${UNLOCK}\n❯`,
      wrapped: `● Not logged in · Please run /login · Run in another\n  terminal: security unlock-keychain\n❯`,
    };
    for (const [name, screen] of Object.entries(shapes))
      expect([name, scan(screen, g("claude"))]).toEqual([name, { reset: null, notice: UNLOCK, dialog: false, kind: "keychain" }]);
    expect(scan(shapes.dot, g("codex"))).toBeNull();
    expect(scan(`  the line reads: ${UNLOCK}\n❯`, g("claude"))).toBeNull();
    expect(scan(`● ${UNLOCK}\n● Back at work.\n❯`, g("claude"))).toBeNull();
    const long = scan(`● ${"x".repeat(400)} · Please run /login · Run in another terminal: security unlock-keychain\n❯`, g("claude"))!;
    expect([long.kind, Buffer.byteLength(long.notice) <= 160, long.notice.endsWith("· security unlock-keychain")]).toEqual(["keychain", true, true]);
  });
});

describe("U2: an account whose login ended is held host-wide", () => {
  function unblocked(s: Store, at: number) {
    expect(loginHold(s, "claude", ACCT, at)).toBeNull();
    expect(s.db.query("SELECT subject FROM episodes WHERE kind = 'account' AND state = ? AND ended_at > ?").all(`claude/${ACCT}`, at)).toEqual([]);
    expect(s.db.query("SELECT 1 FROM members WHERE account = ? AND limited_until IS NOT NULL").all(ACCT)).toEqual([]);
    expect(accountBlock(s, "claude", ACCT, at)).toBeNull();
  }

  test("hold from the screen: one hold for 1 h, renewed while the line stands, the member limited with no reset", async () => {
    const s = imported();
    on(s, BUILDER, SCREEN);
    await tick(s, T);
    expect(loginHold(s, "claude", ACCT, T)).toBe(T + H);
    expect(accountBlock(s, "claude", ACCT, T)).toBe("login");
    expect(ended(s)).toEqual([{ agent: "claude", account: ACCT, from: "screen", notice: LINE }]);
    expect([episode(s, BUILDER)!.state, episode(s, BUILDER)!.episode_key]).toEqual(["login", `claude/${ACCT}|${LINE}`]);
    on(s, BUILDER, SCREEN, ACCT, T + 600);
    await tick(s, T + 600);
    expect(loginHold(s, "claude", ACCT, T + 600)).toBe(T + 600 + H);
    expect(ended(s)).toHaveLength(1);
    expect(since(s, 0, { kinds: ["limited"] })).toHaveLength(1);
    expect(liveLoginHolds(s, T + 600)).toEqual([{ agent: "claude", account: ACCT, started: T, until: T + 600 + H, from: "screen" }]);
  });

  test("hold from the probe: every member on the account reads limited, the others do not", async () => {
    const s = imported();
    on(s, BUILDER, "❯");
    on(s, THINKER, "❯", "acct-b");
    probe(s, ACCT, { note: "login ended · default config" }, T);
    await tick(s, T);
    expect(loginHold(s, "claude", ACCT, T)).toBe(T + H);
    expect(ended(s)).toEqual([{ agent: "claude", account: ACCT, from: "probe", notice: "login ended · default config" }]);
    expect([episode(s, BUILDER)!.state, episode(s, BUILDER)!.episode_key]).toEqual(["login", `claude/${ACCT}|${heldNotice("claude", ACCT)}`]);
    expect(episode(s, THINKER)?.state ?? null).not.toBe("login");
    await tick(s, T + 120);
    expect(ended(s)).toHaveLength(1);
  });

  test("clear on recovery: the probe's allowance ends the hold and clears the member", async () => {
    const s = imported();
    on(s, BUILDER, "❯");
    probe(s, ACCT, { note: "login ended · default config" }, T);
    await tick(s, T);
    probe(s, ACCT, { session_pct: "3" }, T + 600);
    await tick(s, T + 600);
    expect(cleared(s)).toEqual([expect.objectContaining({ by: "probe", held: true, members_cleared: 1 })]);
    expect(episode(s, BUILDER)!.state).toBe("cleared");
    unblocked(s, T + 600);
  });

  test("re-hold: after the probe's own clear a note that comes back holds at once", async () => {
    const s = imported();
    probe(s, ACCT, { note: "login ended · default config" }, T);
    await tick(s, T);
    probe(s, ACCT, { note: "no usage yet" }, T + 300);
    await tick(s, T + 300);
    expect(loginHold(s, "claude", ACCT, T + 300)).toBeNull();
    probe(s, ACCT, { note: "login ended · default config" }, T + 600);
    await tick(s, T + 600);
    expect(loginHold(s, "claude", ACCT, T + 600)).toBe(T + 600 + H);
    expect(ended(s)).toHaveLength(2);
  });

  test("old line stays cleared: after an operator clear only a later reading holds again", async () => {
    const s = imported();
    on(s, BUILDER, SCREEN);
    probe(s, ACCT, { note: "login ended · default config" }, T);
    await tick(s, T);
    expect(clearLogin(s, "claude", ACCT, "operator", T + 120)).toMatchObject({ held: true, members_cleared: 1 });
    expect(cleared(s)[0].by).toBe("operator");
    // The same line on screen and the probe's old reading, its row confirmed again by the state observer
    // (observed_at moves, updated does not): still cleared, nothing held.
    s.db.run("UPDATE observed_accounts SET observed_at = ?", [T + 180]);
    await tick(s, T + 180);
    expect([episode(s, BUILDER)!.state, episode(s, BUILDER)!.ended_at]).toEqual(["cleared", T + 120]);
    unblocked(s, T + 180);
    expect(ended(s)).toHaveLength(1);
    // A reading taken after the clear holds it again.
    probe(s, ACCT, { note: "login ended · default config" }, T + 240);
    await tick(s, T + 240);
    expect(loginHold(s, "claude", ACCT, T + 240)).toBe(T + 240 + H);
    expect(ended(s)).toHaveLength(2);
  });

  test("with no evidence left the hold lapses after an hour", async () => {
    const s = imported();
    probe(s, ACCT, { note: "login ended · default config" }, T);
    await tick(s, T);
    probe(s, ACCT, { note: "expired" }, T + 60);   // neither holds nor clears
    await tick(s, T + 60);
    expect(loginHold(s, "claude", ACCT, T + H - 1)).toBe(T + H);
    expect(loginHold(s, "claude", ACCT, T + H)).toBeNull();
    expect(cleared(s)).toEqual([]);
  });

  test("ds account enable and ds limit-lift clear the hold", async () => {
    for (const how of ["enable", "lift"]) {
      const s = imported();
      on(s, BUILDER, SCREEN);
      await tick(s, T);
      if (how === "enable") expect(setAccountEnabled(s, { agent: "claude", account: ACCT, enabled: true, by: "test" }, T + 60)).toMatchObject({ cleared: true });
      else lift.exec!({ kind: "limit-lift", project: "", subject: "", payload: { agent: "claude", account: ACCT } } as unknown as Action, ctx(s, T + 60) as never);
      expect([how, cleared(s).length]).toEqual([how, 1]);
      unblocked(s, T + 60);
    }
  });

  test("the pick leaves a held account out and names it in a wait", async () => {
    const s = imported();
    probe(s, ACCT, { note: "login ended · default config" }, T);
    await tick(s, T);
    const p = pick(s, { project: "fx", role: "thinker", phase: "build" }, T) as Row;
    expect(p.account).not.toBe(ACCT);
    others(s, T + 60);
    await tick(s, T + 60);
    const w = pick(s, { project: "fx", role: "thinker", phase: "build" }, T + 60) as Row;
    expect(w).toMatchObject({ wait: expect.any(Number) });
    expect(String(w.reason)).toContain(`; claude:${ACCT}, claude:acct-a, claude:acct-b login ended; wait until`);
  });
});

describe("U2: a member on a held account moves, with no tell while held and one after the clear", () => {
  test("idle on the held account it is stopped so its start picks another account", async () => {
    const s = imported();
    on(s, THINKER, SCREEN);
    await tick(s, T);
    const a = mine(decided(s, T), THINKER);
    expect(stops(a)).toEqual([expect.objectContaining({ payload: expect.objectContaining({ stop: true, why: "limit" }) })]);
    expect(tells(a)).toEqual([]);
  });

  test("tell once: nowhere to go means no tell and no stop; after the clear one login-ok tell", async () => {
    const s = imported();
    on(s, BUILDER, SCREEN);
    others(s, T);
    await tick(s, T);
    for (const at of [T, T + 60, T + 1800]) {
      const a = mine(decided(s, at), BUILDER);
      expect(stops(a)).toEqual([]);
      expect(tells(a)).toEqual([]);
    }
    expect(setAccountEnabled(s, { agent: "claude", account: ACCT, enabled: true, by: "test" }, T + 1900)).toMatchObject({ cleared: true });
    await tick(s, T + 1920);   // the line is still on screen: the episode stays `cleared`
    expect(episode(s, BUILDER)!.state).toBe("cleared");
    const told = tells(mine(decided(s, T + 1920), BUILDER));
    expect(told.map((x) => (x.payload as Row).text)).toEqual([loginWorksAgain]);
    expect(told[0].episode).toStartWith(`login-ok:login-ok|claude/${ACCT}|`);
    expect((told[0].payload as Row).reason).toBe("login-ok");
  });
});

describe("ds account enable lasts until a login fails again after it", () => {
  const enable = (s: Store, at: number) => setAccountEnabled(s, { agent: "claude", account: ACCT, enabled: true, by: "test" }, at);
  // The worker had a turn that ended at `at`, with `tail` on its screen.
  const turn = (s: Store, wt: string, at: number, tail = PLAIN) =>
    s.db.run("UPDATE observed_workers SET state = 'idle', tail = ?, since = ?, last_output_at = ? WHERE wt = ?", [tail, at, at, wt]);
  const held = (s: Store, at: number) => loginHold(s, "claude", ACCT, at) !== null;
  // The Builder shows the line, the Thinker only reads limited off the hold until its own line shows too.
  async function cleared5s(): Promise<Store> {
    const s = imported();
    on(s, BUILDER, PLAIN);
    on(s, THINKER, "● Ready.\n❯");
    await tick(s, T);
    turn(s, THINKER, T + 20);
    expect(held(s, T + 30)).toBe(true);
    enable(s, T + 60);
    return s;
  }

  test("an old line still on a screen does not hold the account again, on any member", async () => {
    const s = await cleared5s();
    for (const at of [T + 65, T + 600, T + 60 + H + 60]) {
      await tick(s, at);
      expect([at, held(s, at), ended(s).length]).toEqual([at, false, 1]);
    }
  });

  test("a second failed login in the same terminal, with the same text, holds it again", async () => {
    const s = await cleared5s();
    await tick(s, T + 65);
    turn(s, BUILDER, T + 90);
    await tick(s, T + 95);
    expect(held(s, T + 95)).toBe(true);
    expect(ended(s)).toHaveLength(2);
    expect(episode(s, BUILDER)).toMatchObject({ state: "login", ended_at: T + 95 + H });
    enable(s, T + 120);
    await tick(s, T + 125);
    expect(held(s, T + 125)).toBe(false);
  });

  test("on a backend that dates a state by the loop's own look, a failed turn between two looks counts", async () => {
    const s = imported("tmux");
    on(s, BUILDER, PLAIN);
    await tick(s, T);
    enable(s, T + 60);
    await tick(s, T + 65);
    expect(held(s, T + 65)).toBe(false);
    s.db.run("UPDATE observed_workers SET last_output_at = ? WHERE wt = ?", [T + 90, BUILDER]);
    await tick(s, T + 95);
    expect(held(s, T + 95)).toBe(true);
  });

  test("a good turn, a stopped one, a typed draft or a redrawn screen above the old line does not hold it", async () => {
    const line = "● Not logged in · Please run /login";
    for (const [what, tail, since] of [
      ["good turn", `${line}\n❯ carry on\n● Done.\n❯`, T + 90],
      ["stopped turn", `${line}\n❯ carry on\n  ⎿  Interrupted by user\n❯`, T + 90],
      ["loop's own message", `${line}\n❯ dev-studio loop: your login works again\n  ⎿  Interrupted by user\n❯`, T + 90],
      ["draft", `${line}\n❯ carry o`, T - 900],
      ["redraw", `${line}\n❯`, T - 900],
    ] as const) {
      const s = await cleared5s();
      turn(s, BUILDER, T + 90, tail);
      s.db.run("UPDATE observed_workers SET since = ? WHERE wt = ?", [since, BUILDER]);
      await tick(s, T + 95);
      expect([what, held(s, T + 95), ended(s).length]).toEqual([what, false, 1]);
    }
  });

  test("the answer names each hold it cleared", () => {
    const s = imported(), at = T + 60;
    const holdLoginNow = () => holdLogin(s, { agent: "claude", account: ACCT, from: "screen" }, T);
    const holdCreditsNow = () => holdCredits(s, { agent: "claude", account: ACCT, until: at + H, from: "screen", project: "fx", notice: "402" }, T);
    expect(enable(s, at).holds).toBeUndefined();
    holdLoginNow();
    expect(enable(s, at)).toMatchObject({ cleared: true, holds: ["login"] });
    holdCreditsNow();
    expect(enable(s, at)).toMatchObject({ cleared: true, holds: ["out-of-credits"] });
    holdLoginNow(); holdCreditsNow();
    expect(enable(s, at)).toMatchObject({ cleared: true, holds: ["out-of-credits", "login"] });
  });
});

describe("a restart on an account whose login ended", () => {
  const id = (s: Store) => Number(s.get("members", { project: "fx", wt: BUILDER })!.id);
  // `by` asked for the Builder's restart after it last started.
  function wished(by: string | null, at = T): Store {
    const s = imported();
    on(s, BUILDER, PLAIN);
    s.db.run("UPDATE members SET placed_at = ?, started = NULL, restart_at = ?, restart_mode = 'now', restart_by = ? WHERE wt = ?", [T - 3600, at, by, BUILDER]);
    s.db.run("UPDATE observed_workers SET started_at = ? WHERE wt = ?", [T - 3600, BUILDER]);
    return s;
  }
  const picked = (s: Store, account: string | null = ACCT, limited = [`claude:${ACCT}=${T + H}`]) =>
    pick(s, { project: "fx", role: "builder", squad: "demo", member: id(s), agent: "claude", model: "opus", account, limited }, T + 5);
  const hold = (s: Store) => holdLogin(s, { agent: "claude", account: ACCT, from: "screen" }, T);

  test("a person's goes through; one the loop or an update asked for waits", () => {
    for (const by of ["board", "restart-role", "ds", null]) {
      const s = wished(by); hold(s);
      expect([by, picked(s)]).toEqual([by, expect.objectContaining({ agent: "claude", account: ACCT })]);
    }
    for (const by of ["loop", "seed", "update-squads"]) {
      const s = wished(by); hold(s);
      expect([by, picked(s)]).toEqual([by, expect.objectContaining({ wait: expect.any(Number), reason: expect.stringContaining(`claude:${ACCT} login ended`) })]);
    }
    // No wish at all, and one its last start already met.
    for (const at of [0, T - 7200]) {
      const s = wished("board", at); hold(s);
      expect([at, "wait" in picked(s)]).toEqual([at, true]);
    }
  });

  test("credits, a usage limit, the weekly cap and a switched-off account still stop a person's restart", () => {
    const blocks: Record<string, (s: Store) => void> = {
      credits: (s) => { holdCredits(s, { agent: "claude", account: ACCT, until: T + H, from: "screen", project: "fx", notice: "402" }, T); },
      limited: (s) => s.upsert("observed_accounts", { agent: "claude", account: ACCT }, { limited_until: T + 9000 }),
      weekly: (s) => probe(s, ACCT, { session_pct: "1", weekly_pct: "100", weekly_reset: String(T + 9000) }, T),
      disabled: (s) => { setAccountEnabled(s, { agent: "claude", account: ACCT, enabled: false, by: "test" }, T); },
    };
    for (const login of [false, true]) for (const [what, block] of Object.entries(blocks)) {
      const s = wished("board"), waits = () => "wait" in picked(s, ACCT, login ? undefined : []);
      if (login) hold(s);
      expect([what, login, waits()]).toEqual([what, login, false]);
      block(s);
      expect([what, login, waits()]).toEqual([what, login, true]);
    }
  });

  test("with no account named, a healthy one is taken before the logged-out one", () => {
    const s = wished("board");
    probe(s, "acct-a", { session_pct: "1", weekly_pct: "1" }, T);
    probe(s, "acct-b", { session_pct: "60", weekly_pct: "60" }, T);
    expect(picked(s, null)).toMatchObject({ account: "acct-a" });
    holdLogin(s, { agent: "claude", account: "acct-a", from: "screen" }, T);
    expect(picked(s, null)).toMatchObject({ account: "acct-b" });
    setAccountEnabled(s, { agent: "claude", account: "acct-b", enabled: false, by: "test" }, T);
    expect(picked(s, null)).toMatchObject({ account: "acct-a" });
  });

  test("the restarted agent runs on until its own screen shows the line", async () => {
    const s = wished("board"); hold(s);
    on(s, BUILDER, "● Ready.\n❯", ACCT, T + 100);
    s.db.run("UPDATE members SET placed_at = ? WHERE wt = ?", [T + 60, BUILDER]);
    s.db.run("UPDATE observed_workers SET started_at = ?, since = ?, last_output_at = ? WHERE wt = ?", [T + 61, T + 70, T + 70, BUILDER]);
    await tick(s, T + 100);
    expect(episode(s, BUILDER)?.state ?? "none").not.toBe("login");
    s.db.run("UPDATE observed_workers SET tail = ?, since = ?, last_output_at = ? WHERE wt = ?", [PLAIN, T + 110, T + 110, BUILDER]);
    await tick(s, T + 120);
    expect(episode(s, BUILDER)!.state).toBe("login");
    expect(loginHold(s, "claude", ACCT, T + 120)).toBe(T + 120 + H);
  });
});

describe("a keychain the agents cannot reach is not an ended login", () => {
  // [the member's episode kind, whether the account is held]
  const seen = (s: Store, at = T) => [episode(s, BUILDER)?.state ?? null, loginHold(s, "claude", ACCT, at) !== null];

  test("the unlock-keychain line: the account is not held or stamped, in any server", async () => {
    const s = imported();
    on(s, BUILDER, `● ${UNLOCK}\n❯`);
    await tick(s, T);
    expect(seen(s)).toEqual(["keychain", false]);
    expect(episode(s, BUILDER)!.ended_at).toBeNull();
    expect(ended(s)).toEqual([]);
    expect(accountBlock(s, "claude", ACCT, T)).toBeNull();
    on(s, BUILDER, `● ${UNLOCK}\n❯`, ACCT, T + 7200);
    await tick(s, T + 7200);
    expect(seen(s, T + 7200)).toEqual(["keychain", false]);
    expect(said(s, "limited")).toEqual([{ kind: "keychain", account: `claude/${ACCT}`, notice: UNLOCK }]);
  });

  test("the plain line follows the server's record, not what the loop itself sees", async () => {
    const cases: [string, "yes" | "no" | "unknown" | null, boolean, string, boolean][] = [
      ["server no, loop yes", "no", true, "keychain", false],
      ["server yes, loop no", "yes", false, "login", true],
      ["server unknown", "unknown", false, "login", true],
      ["no record", null, false, "login", true],
    ];
    for (const [name, record, loopSees, kind, held] of cases) {
      const mac = fakeMac(), s = imported("tmux");
      if (!loopSees) mac.sees(WITHOUT_LOGIN);
      if (record) tmuxRecord(s.root, "fx", record);
      on(s, BUILDER, PLAIN);
      await tick(s, T);
      expect([name, ...seen(s)]).toEqual([name, kind, held]);
      restoreMac();
    }
  });

  test("a record of a server that is gone, one on Orca, and one on Linux say nothing about the plain line", async () => {
    const held = async (platform: "darwin" | "linux", tmux: boolean, pid?: number) => {
      const mac = fakeMac(platform), s = imported(tmux ? "tmux" : undefined);
      tmuxRecord(s.root, "fx", "no", pid);
      on(s, BUILDER, PLAIN);
      await tick(s, T);
      const got = [...seen(s), mac.calls().filter((c) => c.startsWith("security")).length];
      restoreMac();
      return got;
    };
    const gone = Bun.spawnSync(["true"]).pid;
    expect(await held("darwin", true, gone)).toEqual(["login", true, 0]);
    expect(await held("darwin", false)).toEqual(["login", true, 0]);
    expect(await held("linux", true)).toEqual(["login", true, 0]);
  });

  test("a member on a side host: this host's record says nothing about its plain line", async () => {
    fakeMac();
    const s = imported("tmux");
    tmuxRecord(s.root, "fx", "no");
    on(s, BUILDER, PLAIN);
    s.db.run("UPDATE members SET host = 'side1' WHERE wt = ?", [BUILDER]);
    await tick(s, T);
    expect(seen(s)).toEqual(["login", true]);
  });

  test("a second account with room: the member stays, with no stop and no tell", async () => {
    const s = imported();
    on(s, THINKER, `● ${UNLOCK}\n❯`);   // the same member on an ended login is stopped (above)
    await tick(s, T);
    const a = mine(decided(s, T), THINKER);
    expect([stops(a), tells(a)]).toEqual([[], []]);
  });

  test("its account switched off with room on another: a working member moves, one without the keychain stays", async () => {
    const moved = async (screen: string) => {
      const s = imported();
      on(s, THINKER, screen);
      await tick(s, T);
      setAccountEnabled(s, { agent: "claude", account: ACCT, enabled: false, by: "test" }, T + 5);
      return switchFacts(s, s.db.query("SELECT * FROM members WHERE wt = ?").get(THINKER) as Row, T + 10).stop?.why ?? null;
    };
    expect(await moved("● Done.\n❯")).toBe("account");
    expect(await moved(`● ${UNLOCK}\n❯`)).toBeNull();
  });

  test("no keychain content reaches a row, an event or a card", async () => {
    const mac = fakeMac(), s = imported("tmux");
    mac.sees(null);
    tmuxRecord(s.root, "fx", "no");
    on(s, BUILDER, PLAIN); on(s, THINKER, `● ${UNLOCK}\n❯`);
    const cards = JSON.stringify(await tick(s, T));
    expect(cards).toContain("keychain_unseen");
    const tables = s.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    const rows = tables.map((t) => JSON.stringify(s.db.query(`SELECT * FROM "${t}"`).all())).join("\n");
    expect([cards.includes(SECRET), rows.includes(SECRET)]).toEqual([false, false]);
  });
});
