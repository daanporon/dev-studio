// reset-expiry-card.test.ts — expiring-reset-auto-use U2: the heads-up card of a reset the loop is about to
// use, its two answers and when it goes. A real loop tick writes the cards; the backend is the fake.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardPlace } from "../../bin/board/card-place.ts";
import { RESET_KIND, SKIP, USE_NOW } from "../../bin/loop/capacity/reset-card.ts";
import { skipped } from "../../bin/loop/capacity/reset-expiry.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { accountReset } from "../../bin/loop/fulfil/account-reset.ts";
import alertFulfiller from "../../bin/loop/fulfil/alert.ts";
import clear from "../../bin/loop/fulfil/clear.ts";
import studio from "../../bin/loop/fulfil/studio.ts";
import { dropAlerts } from "../../bin/loop/reconcilers/alerts.ts";
import cards from "../../bin/loop/reconcilers/reset-card.ts";
import expiry from "../../bin/loop/reconcilers/reset-expiry.ts";
import { setHostKey } from "../../bin/loop/settings/host-settings.ts";

const T = 1_800_000_000, H = 3600;
const PROJECTS = ["fx", "gy"];
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const grant = (o: object = {}) => ({ id: "g1", label: "monthly", left: 1, total: 1, use_by: T + 20 * H, refills: ["weekly"], usable_now: true, ...o });

function rig(grants: object[] = [grant()], outcome = "used", extra: (typeof expiry)[] = []) {
  const d = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzrc-"));
  temps.push(d);
  const s = open(d);
  stores.push(s);
  const report = (g: object[], state = "reported") =>
    s.upsert("observed_accounts", { agent: "claude", account: "acc1" }, { label: "me@example.com", resets: JSON.stringify({ state, grants: g }), observed_at: T });
  report(grants);
  const orca = new FakeOrca();
  // The provider is faked at the fulfiller's seam: `fake.reply` is its answer, `fake.calls` the grants it was asked to use.
  const fake = { calls: [] as string[][], reply: { code: 0, out: `${outcome}\t\n`, err: "" } };
  const f = accountReset({ refresh: () => {}, use: async (args) => { fake.calls.push(args); return fake.reply; } });
  const act = new LoopActuator({ orca, fulfillers: [alertFulfiller, clear, studio, f] });
  const loop = new Loop(s, { observers: [], reconcilers: [cards, { name: "alerts-drop", run: dropAlerts }, studio, f, ...extra] }, act, { projects: () => PROJECTS });
  loop.boot(T);
  const board = (p: string): Row[] => {
    const file = join(d, p, "alerts.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).alerts : [];
  };
  // What the state observer does: the rows mirror each project's alerts.json.
  const observe = () => {
    for (const p of PROJECTS) {
      s.db.run("DELETE FROM observed_alerts WHERE project = ?", [p]);
      for (const a of board(p)) s.upsert("observed_alerts", { project: p, id: a.id }, { doc: JSON.stringify(a), observed_at: T });
    }
  };
  const tick = async (at = T) => { observe(); await loop.tick(at); await act.drain(); };
  const answer = async (p: string, said: string, at = T, by = "board") => {
    const { row } = s.requestAny("dismiss", { id: String(board(p)[0].id), answer: said }, { project: p, by });
    await tick(at);
    return JSON.parse(String((s.db.query("SELECT result FROM requests WHERE id = ?").get(row.id) as Row).result)) as Row;
  };
  const count = () => PROJECTS.map((p) => board(p).length);
  return { s, orca, fake, tick, board, answer, count, report };
}
const resets = (s: Store) => s.db.query("SELECT project, requested_by, payload FROM requests WHERE kind = 'account-reset' ORDER BY id").all() as Row[];
const conf = (s: Store, key: string, value: string) => setHostKey(s, "local", key, value, "op", T);

describe("reset card", () => {
  test("each project gets one card in the window, in Needs-you, with the two answers", async () => {
    const r = rig();
    await r.tick();
    await r.tick(T + 60);
    expect(r.count()).toEqual([1, 1]);
    const [c] = r.board("fx");
    expect(c).toMatchObject({ kind: RESET_KIND, options: [USE_NOW, SKIP], reset: { agent: "claude", account: "acc1", grant: "g1", use_by: T + 20 * H } });
    expect(String(c.title)).toMatch(/^me@example\.com: free reset expires \w{3} \d+ \w{3} \d\d:\d\d$/);
    expect(String(c.question)).toContain('"monthly"');
    expect(String(c.question)).toContain("refills weekly");
    expect(String(c.question)).toMatch(/The loop uses it at \w{3} /);
    expect(cardPlace(c, T)).toBe("needs");
  });

  test("not before the window, and it stays for days once up", async () => {
    const r = rig([grant({ use_by: T + 27 * H + 60 })]);
    await r.tick();
    expect(r.count()).toEqual([0, 0]);
    await r.tick(T + 120);
    expect(r.count()).toEqual([1, 1]);
    await r.tick(T + 25 * H);   // over a day old: the sweep's age rule does not drop it
    expect(r.count()).toEqual([1, 1]);
  });

  for (const [key, value] of [["reset_heads_up_h", "0"], ["reset_auto_use_h", "0"]]) {
    test(`no card with ${key} at ${value}`, async () => {
      const r = rig();
      conf(r.s, key, value);
      await r.tick();
      expect(r.count()).toEqual([0, 0]);
    });
  }

  test("Use now files the Use button's request, uses the reset and clears every card", async () => {
    const r = rig();
    await r.tick();
    const out = await r.answer("fx", USE_NOW);
    expect(out.reset_request).toBeGreaterThan(0);
    const [q] = resets(r.s);
    expect(q).toMatchObject({ project: "fx", requested_by: "board" });
    await r.tick(T + 60);
    await r.tick(T + 120);
    expect(r.fake.calls.length).toBe(1);
    expect(r.count()).toEqual([0, 0]);
  });

  test("a Use now answered over MCP is recorded as that client", async () => {
    const r = rig();
    await r.tick();
    await r.answer("fx", USE_NOW, T, "mcp:hermes");
    expect(resets(r.s)[0]).toMatchObject({ requested_by: "mcp:hermes" });
  });

  test("a Use now that uses nothing does not stop the auto-use in its window", async () => {
    const r = rig([grant()], "nothing_to_reset", [expiry]);
    await r.tick();
    await r.answer("fx", USE_NOW);
    await r.tick(T + 60);
    expect(r.fake.calls.length).toBe(1);
    await r.tick(T + 17 * H + 60);
    await r.tick(T + 17 * H + 120);
    expect(resets(r.s).map((q) => q.requested_by)).toEqual(["board", "loop"]);
    expect(r.count()).toEqual([0, 0]);
  });

  test("Use now is refused while a use is open", async () => {
    const r = rig();
    await r.tick();
    r.s.requestAny("account-reset", { agent: "claude", account: "acc1", grant: "other", key: "k" }, { project: "fx", by: "board" });
    const out = await r.answer("fx", USE_NOW);
    expect(String(out.reset_refused)).toContain("already in progress");
    expect(resets(r.s).length).toBe(1);
    expect(r.board("fx")).toEqual([]);
  });

  test("Skip writes the skip and clears every card", async () => {
    const r = rig();
    await r.tick();
    expect(await r.answer("fx", SKIP)).toMatchObject({ reset_skipped: "g1" });
    expect(skipped(r.s, "claude", "acc1", "g1", T)).toBe(true);
    await r.tick(T + 60);
    expect(r.count()).toEqual([0, 0]);
    expect(resets(r.s)).toEqual([]);
  });

  test("while the resets cannot be read, Use now keeps the card and Skip still holds", async () => {
    const r = rig();
    await r.tick();
    r.report([], "unknown");
    const out = await r.answer("fx", USE_NOW);
    expect(String(out.reset_refused)).toContain("cannot be read");
    expect(out.kept).toBe(r.board("fx")[0].id);
    expect(r.count()).toEqual([1, 1]);
    expect(await r.answer("fx", SKIP, T + 60)).toMatchObject({ reset_skipped: "g1" });
    r.report([grant()]);
    await r.tick(T + 120);
    expect(skipped(r.s, "claude", "acc1", "g1", T + 120)).toBe(true);
    expect(skipped(r.s, "claude", "acc1", "g1", T + 20 * H)).toBe(false);
    expect(r.count()).toEqual([0, 0]);
    expect(resets(r.s)).toEqual([]);
  });

  test("Dismiss clears only that card, which stays away", async () => {
    const r = rig();
    await r.tick();
    await r.answer("fx", "");
    await r.tick(T + 60);
    expect(r.count()).toEqual([0, 1]);
    expect(skipped(r.s, "claude", "acc1", "g1", T)).toBe(false);
    expect(resets(r.s)).toEqual([]);
  });

  for (const [name, next, at] of [
    ["used", [grant({ left: 0 })], T + 60],
    ["gone", [], T + 60],
    ["not usable now", [grant({ usable_now: false })], T + 60],
    ["past its use-by", [grant()], T + 20 * H],
    ["replaced under the same id", [grant({ use_by: T + 700 * H })], T + 60],
  ] as const) {
    test(`cleared when the reset is ${name}`, async () => {
      const r = rig();
      await r.tick();
      r.report([...next]);
      await r.tick(at);
      expect(r.count()).toEqual([0, 0]);
    });
  }

  test("a failed read keeps the card; one cleared while not usable comes back", async () => {
    const r = rig();
    await r.tick();
    r.report([], "unknown");
    await r.tick(T + 60);
    expect(r.count()).toEqual([1, 1]);
    r.report([grant({ usable_now: false })]);
    await r.tick(T + 120);
    expect(r.count()).toEqual([0, 0]);
    r.report([grant()]);
    await r.tick(T + 180);
    await r.tick(T + 240);
    expect(r.count()).toEqual([1, 1]);
  });
});
