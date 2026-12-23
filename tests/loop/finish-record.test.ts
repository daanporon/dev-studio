// finish-record.test.ts — orca-backend-alternatives U3: every worker's end leaves one `finishes` row
// (migration 0052) with its outcome and generation (DS_GEN), and a replay writes none. The store API,
// `ds finish` (a Tester's or Researcher's verdict) and finish-unit.sh's PR, --no-pr and --failed ends,
// the last against a stub gh and a stub backend on a temp state root.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { finishKey, listFinishes, parseMember, recordFinish } from "../../bin/loop/squad/finish.ts";
import { identityEnv } from "../../bin/loop/core/whoami.ts";
import { replayOf } from "../../bin/loop/messages/replay.ts";

const ROOT = join(import.meta.dir, "..", "..");
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function temp(prefix: string): string { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; }
function store(root: string): Store { const s = open(root); stores.push(s); return s; }
const rows = (root: string, where = "1"): Row[] => { const s = store(root); return s.db.query(`SELECT * FROM finishes WHERE ${where} ORDER BY id`).all() as Row[]; };

// A clean env for a child: no caller identity, no loop front, the temp state root.
function env(root: string, extra: Record<string, string> = {}): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_MEMBER|DS_GEN|DS_BACKEND|DS_LOOP_CHILD|DS_NOW|ORCA_TERMINAL_HANDLE|CLAUDE_PROJECT_DIR)$/.test(k)) e[k] = v;
  return { ...e, DS_STATE_ROOT: root, ...extra };
}
function sh(argv: string[], o: { cwd?: string; env: Record<string, string> }): { rc: number; out: string; err: string } {
  const p = Bun.spawnSync(argv, { cwd: o.cwd, env: o.env, stdout: "pipe", stderr: "pipe" });
  return { rc: p.exitCode ?? -1, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe("recordFinish", () => {
  const member = { project: "zzfin", squad: "sq", role: "tester", suffix: "" };

  test("a verdict writes one row with its generation and one event; the same finish again writes none", () => {
    const s = store(temp("zzfin-"));
    const a = recordFinish(s, { member, unit: "u1-x", outcome: "verdict", body: "pass: 2 bugs, none blocking", gen: "g1", wt: "/w/t" }, 1000);
    expect(a.created).toBe(true);
    expect(a.row).toMatchObject({ project: "zzfin", squad: "sq", member: "zzfin/sq/tester", unit: "u1-x", gen: "g1", outcome: "verdict", wt: "/w/t", at: 1000 });
    const b = recordFinish(s, { member, unit: "u1-x", outcome: "verdict", body: "pass: 2 bugs, none blocking", gen: "g1", wt: "/w/t" }, 2000);
    expect(b.created).toBe(false);
    expect(b.row.id).toBe(a.row.id);
    expect(listFinishes(s)).toHaveLength(1);
    const ev = s.db.query("SELECT * FROM events WHERE kind = 'finish_recorded'").all() as Row[];
    expect(ev).toHaveLength(1);
    expect(JSON.parse(String(ev[0].payload))).toMatchObject({ member: "zzfin/sq/tester", unit: "u1-x", outcome: "verdict", gen: "g1" });
  });

  test("another generation, outcome or text is another finish; no unit and no gen are NULL", () => {
    const s = store(temp("zzfin-"));
    recordFinish(s, { member, unit: null, outcome: "verdict", body: "fail", gen: "g1" });
    recordFinish(s, { member, unit: null, outcome: "verdict", body: "fail", gen: "g2" });
    const r = recordFinish(s, { member, unit: null, outcome: "verdict", body: "fail" });
    expect(r.row.unit).toBeNull();
    expect(r.row.gen).toBeNull();
    expect(listFinishes(s, { member: "zzfin/sq/tester" })).toHaveLength(3);
    expect(finishKey({ member, unit: null, outcome: "verdict", body: "fail" })).toBe(String(r.row.key));
  });

  test("an unknown outcome or an empty body is refused before any write", () => {
    const s = store(temp("zzfin-"));
    expect(() => recordFinish(s, { member, unit: null, outcome: "maybe" as never, body: "x" })).toThrow(/outcome/);
    expect(() => recordFinish(s, { member, unit: null, outcome: "ok", body: "  " })).toThrow(/empty/);
    expect(listFinishes(s)).toHaveLength(0);
  });

  test("U5 (KTD6): a finish whose generation was checked when its request was written is recorded after a restart; one not checked is refused", () => {
    const s = store(temp("zzfin-"));
    s.upsert("members", { id: 1 }, { project: "zzfin", squad: "sq", role: "tester", suffix: "", gen: "g2", status: "running", observed_at: 1, updated_at: 1 });
    expect(() => recordFinish(s, { member, unit: null, outcome: "verdict", body: "pass", gen: "g1" })).toThrow(/you were replaced/);
    expect(listFinishes(s)).toHaveLength(0);
    const r = recordFinish(s, { member, unit: null, outcome: "verdict", body: "pass", gen: "g1", genChecked: true });
    expect(r.created).toBe(true);
    expect(r.row.gen).toBe("g1");
  });

  const told = (s: Store): Row[] => s.db.query("SELECT * FROM messages ORDER BY id").all() as Row[];
  const squad = (s: Store, run_id: string | null) => s.upsert("squads", { project: "zzfin", topic: "sq" }, { run_id, observed_at: 1, updated_at: 1 });
  const seat = (s: Store, id: number, role: string, status = "running") =>
    s.upsert("members", { id }, { project: "zzfin", squad: "sq", role, suffix: "", status, observed_at: 1, updated_at: 1 });
  const verdict = { member, unit: "u1-x", outcome: "verdict" as const, body: "fail: login breaks", gen: "g1" };

  test("a verdict sends one message to the Lead and one to the Thinker; the same finish again sends none", () => {
    const s = store(temp("zzfin-"));
    squad(s, null); seat(s, 1, "lead"); seat(s, 2, "thinker"); seat(s, 3, "builder");
    recordFinish(s, verdict, 1000);
    recordFinish(s, verdict, 2000);
    expect(told(s).map((m) => m.to_role)).toEqual(["lead", "thinker"]);
    for (const m of told(s)) expect(m).toMatchObject({ project: "zzfin", squad: "sq", from_role: "tester", subject: "verdict from tester on u1-x", body: "fail: login breaks", sent_at: 1000 });
  });

  test("a verdict in a squad on an Orca Run sends no message, and neither does another outcome", () => {
    const s = store(temp("zzfin-"));
    squad(s, "run-1"); seat(s, 1, "thinker");
    recordFinish(s, verdict);
    expect(told(s)).toHaveLength(0);
    squad(s, null);
    recordFinish(s, { ...verdict, outcome: "ok" });
    expect(told(s)).toHaveLength(0);
  });

  test("a member on a side host is on no Run, so its verdict is sent in an Orca Run squad too", () => {
    const s = store(temp("zzfin-"));
    squad(s, "run-1"); seat(s, 1, "tester");
    s.upsert("members", { id: 1 }, { host: "zzside" });
    recordFinish(s, verdict);
    expect(told(s).map((m) => m.to_role)).toEqual(["lead"]);
  });

  test("a verdict in a squad with no Thinker, or a gone one, still informs the Lead", () => {
    const s = store(temp("zzfin-"));
    squad(s, null);
    recordFinish(s, verdict);
    seat(s, 1, "thinker", "gone");
    recordFinish(s, { ...verdict, unit: null });
    expect(told(s).map((m) => [m.to_role, m.subject])).toEqual([["lead", "verdict from tester on u1-x"], ["lead", "verdict from tester"]]);
  });

  test("parseMember reads the DS_MEMBER shape", () => {
    expect(parseMember("p/sq/builder-u3-x")).toEqual({ project: "p", squad: "sq", role: "builder", suffix: "u3-x" });
    expect(parseMember("p/sq/lead")).toEqual({ project: "p", squad: "sq", role: "lead", suffix: "" });
    expect(parseMember("p/sq/nobody")).toBeNull();
    expect(parseMember("p/builder")).toBeNull();
  });
});

describe("ds finish", () => {
  const DS = join(ROOT, "bin", "ds");

  test("a verdict with --as writes one row with DS_GEN; the replay writes none; list shows it", () => {
    const root = temp("zzfin-cli-");
    const args = [DS, "finish", "u2-y", "--outcome", "verdict", "--body", "fail: login breaks", "--as", "sq/tester", "--project", "zzfin"];
    const a = sh(args, { env: env(root, { DS_GEN: "gen-t" }) });
    expect(a.err).toBe("");
    expect(a.rc).toBe(0);
    expect(a.out).toContain("finish recorded");
    const b = sh(args, { env: env(root, { DS_GEN: "gen-t" }) });
    expect(b.rc).toBe(0);
    expect(b.out).toContain("finish already recorded");
    const got = rows(root);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ member: "zzfin/sq/tester", unit: "u2-y", gen: "gen-t", outcome: "verdict", body: "fail: login breaks" });
    const l = sh([DS, "finish", "list", "--project", "zzfin", "--json"], { env: env(root) });
    expect(JSON.parse(l.out).map((r: Row) => r.member)).toEqual(["zzfin/sq/tester"]);
  });

  test("U11: on a squad not on Orca the verdict says it is the whole report (no worker_done); on Orca it does not", () => {
    const root = temp("zzfin-cli-");
    const s = store(root);
    s.upsert("squads", { project: "zzfin", topic: "ontmux" }, { backend: "tmux", observed_at: 1, updated_at: 1 });
    s.close();
    const tmux = sh([DS, "finish", "-", "--outcome", "verdict", "--body", "pass", "--as", "ontmux/tester", "--project", "zzfin"], { env: env(root) });
    expect(tmux.rc).toBe(0);
    expect(tmux.out).toContain("squad on backend tmux: no worker_done");
    const viaEnv = sh([DS, "finish", "-", "--outcome", "verdict", "--body", "pass", "--as", "sq/tester", "--project", "zzfin"], { env: env(root, { DS_BACKEND: "herdr" }) });
    expect(viaEnv.out).toContain("squad on backend herdr: no worker_done");
    const orca = sh([DS, "finish", "-", "--outcome", "verdict", "--body", "pass", "--as", "sq/researcher", "--project", "zzfin"], { env: env(root) });
    expect(orca.rc).toBe(0);
    expect(orca.out).not.toContain("worker_done");
  });

  test("a worker on a side host is told the verdict is its whole report, in an Orca squad too", () => {
    const root = temp("zzfin-cli-");
    const s = store(root);
    s.upsert("members", { id: 1 }, { project: "zzfin", squad: "sq", role: "tester", suffix: "", host: "zzside", status: "running", observed_at: 1, updated_at: 1 });
    s.close();
    const r = sh([DS, "finish", "-", "--outcome", "verdict", "--body", "pass", "--as", "sq/tester", "--project", "zzfin"], { env: env(root) });
    expect(r.out).toContain("you are on a side host: no worker_done");
  });

  test("DS_MEMBER names the finisher and '-' records no unit", () => {
    const root = temp("zzfin-cli-");
    const a = sh([DS, "finish", "-", "--outcome", "verdict", "--body", "report: docs/r.md"], { env: env(root, { DS_MEMBER: "zzfin/sq/researcher" }) });
    expect(a.rc).toBe(0);
    expect(rows(root)[0]).toMatchObject({ member: "zzfin/sq/researcher", unit: null, gen: null });
  });

  test("a bad outcome, a missing body or no member is usage and writes nothing", () => {
    const root = temp("zzfin-cli-");
    const out = temp("zzfin-out-");   // no git worktree: no member to find
    expect(sh([DS, "finish", "-", "--outcome", "maybe", "--body", "x", "--as", "sq/tester", "--project", "zzfin"], { env: env(root) }).rc).toBe(2);
    expect(sh([DS, "finish", "-", "--outcome", "verdict", "--as", "sq/tester", "--project", "zzfin"], { env: env(root) }).rc).toBe(2);
    expect(sh([DS, "finish", "-", "--outcome", "verdict", "--body", "x"], { cwd: out, env: env(root) }).rc).toBe(2);
    expect(rows(root)).toHaveLength(0);
  });
});

describe("finish-unit.sh writes the row on every path", () => {
  const LABEL = "zzfinunit", TOPIC = "regplan", UNIT = "U1-widget";

  // A temp state root with the squad's state file, a Builder worktree with one commit and a review
  // receipt for it, a repo carrying the GitHub remote, a stub gh (PR list + health) and a stub backend.
  function rig() {
    const t = temp("zzfin-unit-"), root = join(t, "state"), wt = join(t, "wt"), repo = join(t, "repo");
    const state = join(root, LABEL, "squads", `${TOPIC}.json`);
    mkdirSync(join(root, LABEL, "squads"), { recursive: true });
    writeFileSync(state, JSON.stringify({ repo: `path:${repo}`, units: [{ slug: UNIT, status: "dispatched" }] }));
    const git = (cwd: string, ...a: string[]) => { const r = sh(["git", ...a], { cwd, env: env(root) }); if (r.rc !== 0) throw new Error(r.err); return r.out.trim(); };
    mkdirSync(repo); git(repo, "init", "-q", "-b", "main"); git(repo, "remote", "add", "origin", "https://github.com/acme/widgets.git");
    mkdirSync(wt); git(wt, "init", "-q", "-b", "u1-widget"); git(wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
    writeFileSync(join(wt, ".git", "ds-review"), `${git(wt, "rev-parse", "HEAD")}\t${Math.floor(Date.now() / 1000)}\t-\t0\tclaude:opus\tproof=1\n`);
    const ghStub = join(t, "gh"), backend = join(t, "backend"), calls = join(t, "backend-calls");
    writeFileSync(ghStub, `#!/usr/bin/env bash
if [ "$1" = pr ] && [ "$2" = list ]; then printf '%s' '[{"number":7,"state":"OPEN"}]'; fi
if [ "$1" = api ] && [ "$2" = graphql ]; then cat "${join(ROOT, "tests", "fixtures", "pr-health")}/$(cat ${JSON.stringify(join(t, "verdict"))}).json"; fi
`);
    writeFileSync(join(t, "verdict"), "ready");
    writeFileSync(backend, `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(calls)}
[ "$1" = worker-done ] && { echo "worker-done: completed task task_stub"; exit 0; }
exit 2
`);
    chmodSync(ghStub, 0o755); chmodSync(backend, 0o755); writeFileSync(calls, "");
    const fu = (gen: string | null, ...a: string[]) =>
      sh([join(ROOT, "bin", "role", "finish-unit.sh"), state, UNIT, ...a], { cwd: wt, env: env(root, { BACKEND: backend, DS_GH: ghStub, ...(gen ? { DS_GEN: gen } : {}) }) });
    // U5: the same Builder with the loop on (its request is written, not run) and the loop's replay of that request.
    const MEMBER = `${LABEL}/${TOPIC}/builder-${UNIT}`;
    const tools = { BACKEND: backend, DS_GH: ghStub };
    const filed = (gen: string) => {
      writeFileSync(join(root, ".loop-migrated"), "");
      return sh([join(ROOT, "bin", "role", "finish-unit.sh"), state, UNIT], { cwd: wt, env: env(root, { ...tools, DS_GEN: gen, DS_MEMBER: MEMBER }) });
    };
    const requests = (): Row[] => store(root).db.query("SELECT * FROM requests WHERE kind = 'finish-unit' ORDER BY id").all() as Row[];
    const replay = (payload: unknown) => {
      const r = replayOf(payload);
      if (!r) throw new Error("no replay in the request");
      return sh(r.argv, { cwd: r.cwd, env: env(root, { ...tools, ...identityEnv(r), DS_LOOP_CHILD: "1" }) });
    };
    const genIs = (gen: string) => store(root).upsert("members", { id: 1 }, { project: LABEL, squad: TOPIC, role: "builder", suffix: UNIT, gen, status: "running", observed_at: 1, updated_at: 1 });
    const verdict = (v: string) => writeFileSync(join(t, "verdict"), v);
    return { root, fu, calls: () => readFileSync(calls, "utf8"), filed, requests, replay, genIs, verdict };
  }

  test("a merge-ready PR writes one ok row with the Builder, unit and generation; a replay writes none", () => {
    const r = rig();
    const a = r.fu("gen-b1");
    expect(a.err).not.toContain("could not record");
    expect(a.rc).toBe(0);
    let got = rows(r.root);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ project: LABEL, squad: TOPIC, member: `${LABEL}/${TOPIC}/builder-${UNIT}`, unit: UNIT, gen: "gen-b1", outcome: "ok" });
    expect(String(got[0].body)).toContain("PR #7 merge-ready");
    expect(r.fu("gen-b1").rc).toBe(0);
    got = rows(r.root);
    expect(got).toHaveLength(1);
  }, 60_000);

  test("--no-pr writes one no-pr row; a replay writes none", () => {
    const r = rig();
    expect(r.fu("gen-b2", "--no-pr").rc).toBe(0);
    expect(r.fu("gen-b2", "--no-pr").rc).toBe(0);
    const got = rows(r.root);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ outcome: "no-pr", gen: "gen-b2", unit: UNIT });
  }, 60_000);

  test("--failed writes one failed row and sends worker_done --outcome failed; a replay writes none", () => {
    const r = rig();
    const a = r.fu("gen-b3", "--failed", "the API it needs does not exist");
    expect(a.rc).toBe(0);
    expect(r.calls()).toContain("worker-done --outcome failed failed U1-widget");
    expect(r.fu("gen-b3", "--failed", "the API it needs does not exist").rc).toBe(0);
    const got = rows(r.root);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ outcome: "failed", gen: "gen-b3", unit: UNIT });
    expect(String(got[0].body)).toContain("the API it needs does not exist");
  }, 60_000);

  test("--check writes no row", () => {
    const r = rig();
    expect(r.fu("gen-b4", "--check").rc).toBe(0);
    expect(rows(r.root)).toHaveLength(0);
  }, 60_000);

  // review-and-clean-feedback U5 (KTD6, note 112): the generation is judged when the request is written.
  test("U5: filed at g1, the first replay stops before the finish, the loop restarts the Builder at g2, a later replay records it", () => {
    const r = rig();
    r.genIs("g1");
    const f = r.filed("g1");
    expect(f.err).not.toContain("replaced");
    expect(f.rc).toBe(0);
    const [req] = r.requests();
    expect(JSON.parse(String(req.payload))).toMatchObject({ gen: "g1", gen_checked: "g1" });
    expect(rows(r.root)).toHaveLength(0);
    r.verdict("checks-running");
    const first = r.replay(req.payload);
    expect(first.rc).toBe(1);
    expect(first.err).toContain("not merge-ready");
    expect(rows(r.root)).toHaveLength(0);
    r.genIs("g2");
    r.verdict("ready");
    const later = r.replay(req.payload);
    expect(later.err).not.toContain("replaced");
    expect(later.rc).toBe(0);
    const got = rows(r.root);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ unit: UNIT, gen: "g1", outcome: "ok" });
  }, 60_000);

  test("U5: filed at g1 after the Builder moved to g2 is refused when written: no request, no row, no worker_done", () => {
    const r = rig();
    r.genIs("g2");
    const f = r.filed("g1");
    expect(f.rc).toBe(1);
    expect(f.err).toContain("you were replaced (generation g1 is not");
    expect(r.requests()).toHaveLength(0);
    expect(rows(r.root)).toHaveLength(0);
    expect(r.calls()).not.toContain("worker-done");
  }, 60_000);

  test("U5: a request with no write-time mark (filed before this change) is judged on replay as before", () => {
    const r = rig();
    r.genIs("g1");
    expect(r.filed("g1").rc).toBe(0);
    const { gen_checked: _, ...old } = JSON.parse(String(r.requests()[0].payload));
    r.genIs("g2");
    const refused = r.replay(old);
    expect(refused.rc).toBe(1);
    expect(refused.err).toContain("you were replaced");
    expect(rows(r.root)).toHaveLength(0);
    r.genIs("g1");
    expect(r.replay(old).rc).toBe(0);
    expect(rows(r.root)).toHaveLength(1);
  }, 60_000);
});
