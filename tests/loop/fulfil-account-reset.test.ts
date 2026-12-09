// fulfil-account-reset.test.ts — account-free-resets U4: the `account-reset` fulfiller behind the board's
// Use button. The backend is the fake (no provider is ever reached); the accounts refresh is counted.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { runAccount } from "../../bin/lib/accounts-provider.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { accountReset } from "../../bin/loop/fulfil/account-reset.ts";
import accountResetCancel from "../../bin/loop/fulfil/account-reset-cancel.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

type Answer = { code: number; out: string; err?: string };
function rig(answers: Answer[]) {
  const d = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzar-"));
  temps.push(d);
  const s = open(d);
  stores.push(s);
  const orca = new FakeOrca();
  let n = 0;
  const calls: string[][] = [];
  const use = async (args: string[]) => { calls.push(args); return { err: "", ...answers[Math.min(n++, answers.length - 1)] }; };
  const refreshed: string[] = [];
  const f = accountReset({ refresh: (root) => refreshed.push(root), use });
  const act = new LoopActuator({ orca, fulfillers: [f, accountResetCancel] });
  const loop = new Loop(s, { observers: [], reconcilers: [f, accountResetCancel] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at = T) => { await loop.tick(at); await act.drain(); };
  return { s, orca, calls, refreshed, tick };
}
const press = (s: Store, key = "k-123") =>
  Number(s.requestAny("account-reset", { agent: "claude", account: "acc1", grant: "g1", key }, { project: "fx", by: "board" }).row.id);
const request = (s: Store, id: number) => {
  const r = s.db.query("SELECT done_at, result FROM requests WHERE id = ?").get(id) as Row;
  return { done: r.done_at != null, ...(r.result ? JSON.parse(String(r.result)) : {}) };
};
const used = (s: Store) => (s.db.query("SELECT project, payload FROM events WHERE kind = 'account_reset_used' ORDER BY id").all() as Row[])
  .map((r) => ({ project: r.project, ...JSON.parse(String(r.payload)) }));

describe("account-reset fulfiller", () => {
  test("an answer finishes the request with the outcome, logs the event and refreshes the accounts once", async () => {
    const r = rig([{ code: 0, out: "used\tnone · resets left 1\n" }]);
    const id = press(r.s);
    await r.tick();
    expect(r.calls).toEqual([["claude", "acc1", "g1", "k-123"]]);
    expect(request(r.s, id)).toMatchObject({ done: true, ok: true, outcome: "used", detail: "none · resets left 1" });
    expect(used(r.s)).toEqual([{ project: "fx", agent: "claude", account: "acc1", grant: "g1", outcome: "used", detail: "none · resets left 1", by: "board" }]);
    expect(r.refreshed).toEqual([r.s.root]);
    await r.tick(T + 60);   // done: never claimed again
    expect(r.calls.length).toBe(1);
  });

  test.each(["nothing_to_reset", "no_grant", "already_used"])("%s finishes ok with that outcome", async (o) => {
    const r = rig([{ code: 0, out: `${o}\twhy\n` }]);
    const id = press(r.s);
    await r.tick();
    expect(request(r.s, id)).toMatchObject({ done: true, ok: true, outcome: o });
    expect(r.refreshed.length).toBe(1);
  });

  test("a failed outcome finishes the request as failed, with the reason, and is not retried", async () => {
    const r = rig([{ code: 0, out: "failed\tHTTP 403: forbidden\n" }]);
    const id = press(r.s);
    await r.tick();
    expect(request(r.s, id)).toMatchObject({ done: true, ok: false, outcome: "failed", error: "HTTP 403: forbidden" });
    expect(used(r.s).map((e) => e.outcome)).toEqual(["failed"]);
    await r.tick(T + 3600);
    expect(r.calls.length).toBe(1);
  });

  test("no answer keeps the request open and the retry passes the same key", async () => {
    const r = rig([{ code: 1, out: "", err: "account-reset-use: no answer from claude; the claim is in doubt, retry with the same key" }, { code: 0, out: "already_used\tgrant already redeemed\n" }]);
    const id = press(r.s);
    await r.tick();
    expect(request(r.s, id).done).toBe(false);
    expect(used(r.s)).toEqual([]);
    expect(r.refreshed).toEqual([]);
    for (let i = 1; i <= 4 && !request(r.s, id).done; i++) await r.tick(T + i * 1000);
    const keys = r.calls.map((c) => c[3]);
    expect(keys.length).toBe(2);
    expect(new Set(keys)).toEqual(new Set(["k-123"]));
    expect(request(r.s, id)).toMatchObject({ done: true, ok: true, outcome: "already_used" });
  });

  test("given up after the retries, the request fails and a failed event is logged", async () => {
    const r = rig([{ code: 1, out: "", err: "no answer from claude" }]);
    const id = press(r.s);
    for (let i = 0; i < 12 && !request(r.s, id).done; i++) await r.tick(T + i * 1000);
    const res = request(r.s, id);
    expect(res).toMatchObject({ done: true, ok: false });
    expect(String(res.error)).toContain("no answer from claude");
    expect(used(r.s).map((e) => [e.outcome, e.grant])).toEqual([["failed", "g1"]]);
    expect(r.refreshed).toEqual([]);
    expect(new Set(r.calls.map((c) => c[3]))).toEqual(new Set(["k-123"]));
  });

  // board-says-why: Cancel on a press.
  const cancel = (s: Store) => Number(s.requestAny("account-reset-cancel", { agent: "claude", account: "acc1" }, { project: "fx", by: "board" }).row.id);
  const episode = (s: Store, id: number) => s.db.query("SELECT state, next_at, action FROM episodes WHERE subject = ? AND kind = 'action:account-reset'").get(`req:${id}`) as Row | null;
  const refusals = (s: Store, id: number) => (s.db.query("SELECT count(*) AS n FROM refusals WHERE subject = ?").get(`req:${id}`) as Row).n;
  const WAIT = { code: 1, out: "", err: "account-reset-use: no answer from claude; the claim is in doubt, retry with the same key" };

  test("a cancel of a waiting press finishes it cancelled and the use is never called again", async () => {
    const r = rig([WAIT]);
    const id = press(r.s);
    await r.tick();
    expect(episode(r.s, id)?.state).toBe("pending");
    expect(request(r.s, id).done).toBe(false);
    const c = cancel(r.s);
    await r.tick(T + 1);
    expect(request(r.s, id)).toMatchObject({ done: true, ok: false, outcome: "cancelled" });
    expect(request(r.s, c)).toMatchObject({ done: true, ok: true, outcome: "cancelled" });
    expect(used(r.s).map((e) => [e.outcome, e.by])).toEqual([["cancelled", "board"]]);
    expect(episode(r.s, id)).toMatchObject({ state: "dropped", next_at: null, action: null });
    expect(refusals(r.s, id)).toBe(0);
    const n = r.orca.of("account-reset-use").length;
    for (let i = 1; i <= 5; i++) await r.tick(T + i * 4000);
    expect(r.orca.of("account-reset-use").length).toBe(n);
  });

  test("a cancel while a try runs leaves that try's outcome", async () => {
    const r = rig([{ code: 0, out: "used\tnone\n" }]);
    const id = press(r.s);
    r.s.db.run("INSERT INTO episodes (project, subject, kind, state, episode_key, source, observed_at) VALUES ('fx', ?, 'action:account-reset', 'running', ?, 'loop', ?)", [`req:${id}`, `req:${id}`, T]);
    const c = cancel(r.s);
    await r.tick(T + 1);
    expect(request(r.s, c).done).toBe(false);   // waits for the try
    expect(request(r.s, id).done).toBe(false);
    r.s.db.run("DELETE FROM episodes WHERE subject = ?", [`req:${id}`]);
    r.s.db.run("UPDATE requests SET done_at = ?, result = ? WHERE id = ?", [T + 2, JSON.stringify({ ok: true, outcome: "used" }), id]);
    await r.tick(T + 3);
    expect(request(r.s, id)).toMatchObject({ outcome: "used" });
    expect(request(r.s, c)).toMatchObject({ done: true, ok: true, outcome: "nothing_open" });
    expect(used(r.s)).toEqual([]);
  });

  test("a cancel with no open press finishes with nothing to stop", async () => {
    const r = rig([WAIT]);
    const c = cancel(r.s);
    await r.tick();
    expect(request(r.s, c)).toMatchObject({ done: true, ok: true, outcome: "nothing_open" });
  });

  test("only the fulfiller calls account-reset-use", () => {
    // orch-ts.ts names the verb only to refuse it (an agent never uses a grant).
    const allowed = new Set(["bin/backend/orca.ts", "bin/lib/accounts-provider.ts", "bin/loop/fulfil/account-reset.ts", "bin/commands/orch-ts.ts"]);
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) { if (f !== "node_modules") walk(p); continue; }
        if (/\.(ts|sh|html|js)$/.test(f) || !f.includes(".")) {
          const rel = relative(ROOT, p);
          if (!allowed.has(rel) && readFileSync(p, "utf8").includes("account-reset-use")) hits.push(rel);
        }
      }
    };
    walk(join(ROOT, "bin"));
    walk(join(ROOT, "web"));
    expect(hits).toEqual([]);
  });

  test("the loop and the commands never run an account verb through the backend", () => {
    // The five account verbs stay on the adapter for `orca.sh account-…` by hand; code under bin/loop and
    // bin/commands calls bin/lib/accounts-provider.ts (runAccount) instead, so a host without Orca works.
    // orch-ts.ts only lists the verb's help line.
    const verb = /(\.run\(|\bout\(\[|\brunCmd\(\[|orca\.sh["'` ,\]]+)\s*["'`]?account-(list|usage|resets|limits|reset-use)\b/;
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) { if (f !== "node_modules") walk(p); continue; }
        const rel = relative(ROOT, p);
        if (/\.(ts|sh)$/.test(f) && rel !== "bin/commands/orch-ts.ts" && verb.test(readFileSync(p, "utf8"))) hits.push(rel);
      }
    };
    walk(join(ROOT, "bin", "loop"));
    walk(join(ROOT, "bin", "commands"));
    expect(hits).toEqual([]);
  });

  test("on a host with no orca CLI the provider still answers a bad grant id, without a retry", async () => {
    const empty = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzar-nocli-"));
    temps.push(empty);
    const env = { ...process.env, DS_ORCA_CLI_BIN_DIR: empty, DS_STATE_ROOT: empty, DS_USAGE_CACHE: join(empty, "usage") };
    const o = await runAccount("account-reset-use", ["claude", "system", "bad grant!", "k"], env);
    expect(o).toEqual({ code: 0, out: "failed\tbad grant id\n", err: "" });
    const r = rig([{ code: 0, out: o.out }]);
    const id = press(r.s);
    await r.tick();
    expect(request(r.s, id)).toMatchObject({ done: true, outcome: "failed" });
  });
});
