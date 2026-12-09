// reset-expiry.test.ts — expiring-reset-auto-use: the loop uses a free reset before it expires. The backend
// is the fake (no provider is ever reached).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canUse, setSkip } from "../../bin/loop/capacity/reset-expiry.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { pause } from "../../bin/loop/pause/pause.ts";
import { setHostKey } from "../../bin/loop/settings/host-settings.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { accountReset } from "../../bin/loop/fulfil/account-reset.ts";
import expiry from "../../bin/loop/reconcilers/reset-expiry.ts";

const T = 1_800_000_000, H = 3600;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const grant = (o: object = {}) => ({ id: "g1", label: "monthly", left: 1, total: 1, use_by: T + 2 * H, refills: ["weekly"], usable_now: true, ...o });

function rig(grants: object[] = [grant()], outcome = "used") {
  const d = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzre-"));
  temps.push(d);
  const s = open(d);
  stores.push(s);
  s.upsert("observed_accounts", { agent: "claude", account: "acc1" }, { resets: JSON.stringify({ state: "reported", count: grants.length, grants }), observed_at: T });
  const orca = new FakeOrca();
  // The provider is faked at the fulfiller's seam: `fake.reply` is its answer, `fake.calls` the grants it was asked to use.
  const fake = { calls: [] as string[][], reply: { code: 0, out: `${outcome}\t\n`, err: "" } };
  const f = accountReset({ refresh: () => {}, use: async (args) => { fake.calls.push(args); return fake.reply; } });
  const act = new LoopActuator({ orca, fulfillers: [f] });
  const loop = new Loop(s, { observers: [], reconcilers: [expiry, f] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at = T) => { await loop.tick(at); await act.drain(); };
  const uses = () => fake.calls.length;
  return { s, orca, fake, tick, uses };
}
const requests = (s: Store) => s.db.query("SELECT project, requested_by, key, payload FROM requests WHERE kind = 'account-reset' ORDER BY id").all() as Row[];
const conf = (s: Store, value: string) => setHostKey(s, "local", "reset_auto_use_h", value, "op", T);

describe("reset-expiry", () => {
  test("a due grant is used once, by the loop, with no project, and logged", async () => {
    const r = rig();
    await r.tick();
    await r.tick(T + 60);   // the stored grant still reads usable: not claimed again
    expect(r.uses()).toBe(1);
    const [q] = requests(r.s);
    expect(q).toMatchObject({ project: null, requested_by: "loop" });
    expect(JSON.parse(String(q.payload))).toEqual({ agent: "claude", account: "acc1", grant: "g1", key: String(q.key) });
    const ev = r.s.db.query("SELECT payload FROM events WHERE kind = 'reset_auto_use'").all() as Row[];
    expect(ev.map((e) => JSON.parse(String(e.payload)))).toEqual([{ agent: "claude", account: "acc1", grant: "g1", use_by: T + 2 * H }]);
  });

  for (const [name, g] of [
    ["not due yet", grant({ use_by: T + 3 * H + 60 })],
    ["past its use-by", grant({ use_by: T })],
    ["no use-by", grant({ use_by: null })],
    ["none left", grant({ left: 0 })],
    ["not usable now", grant({ usable_now: false })],
  ] as const) {
    test(`left alone: ${name}`, async () => {
      const r = rig([g]);
      await r.tick();
      expect(requests(r.s)).toEqual([]);
    });
  }

  test("a skipped grant is left alone until the skip is undone; another grant is still used", async () => {
    const r = rig([grant(), grant({ id: "g2" })]);
    setSkip(r.s, "claude", "acc1", "g1", true, T);
    await r.tick();
    expect(requests(r.s).map((q) => JSON.parse(String(q.payload)).grant)).toEqual(["g2"]);
    setSkip(r.s, "claude", "acc1", "g1", false, T);
    await r.tick(T + 60);
    expect(requests(r.s).map((q) => JSON.parse(String(q.payload)).grant)).toEqual(["g2", "g1"]);
  });

  const ends = (s: Store) => (s.db.query("SELECT payload FROM events WHERE kind = 'account_reset_used' ORDER BY id").all() as Row[])
    .map((e) => JSON.parse(String(e.payload))).map((p) => [p.by, p.outcome]);
  const fileOwn = (s: Store) => expiry.run({ store: s, project: "", tick: 1, now: T, fired: [], poked: new Set() });

  test("a skip after the loop filed its use ends it skipped, with no call; undone, it files again at once", async () => {
    const r = rig();
    fileOwn(r.s);
    setSkip(r.s, "claude", "acc1", "g1", true, T);
    await r.tick();
    expect(r.uses()).toBe(0);
    expect(ends(r.s)).toEqual([["loop", "skipped"]]);
    expect(requests(r.s).length).toBe(1);
    setSkip(r.s, "claude", "acc1", "g1", false, T);
    await r.tick(T + 60);
    expect(r.uses()).toBe(1);
  });

  test("a skip between two attempts stops the retry", async () => {
    const r = rig();
    r.fake.reply = { code: 1, out: "", err: "timed out" };
    await r.tick();
    expect(r.uses()).toBe(1);
    setSkip(r.s, "claude", "acc1", "g1", true, T);
    for (const m of [10, 20, 30]) await r.tick(T + m * 60);
    expect(r.uses()).toBe(1);
    expect(ends(r.s)).toEqual([["loop", "skipped"]]);
  });

  test("a board press uses a skipped grant", async () => {
    const r = rig();
    setSkip(r.s, "claude", "acc1", "g1", true, T);
    r.s.requestAny("account-reset", { agent: "claude", account: "acc1", grant: "g1", key: "press" }, { project: "fx", by: "board", key: "press" });
    await r.tick();
    expect(r.uses()).toBe(1);
    expect(ends(r.s)).toEqual([["board", "used"]]);
  });

  test("a skip ends with the skipped grant's use-by: a later grant under the same id is used", async () => {
    const r = rig();
    setSkip(r.s, "claude", "acc1", "g1", true, T);
    r.s.upsert("observed_accounts", { agent: "claude", account: "acc1" }, { resets: JSON.stringify({ state: "reported", grants: [grant({ use_by: T + 720 * H })] }) });
    await r.tick(T + 718 * H);
    expect(requests(r.s).length).toBe(1);
  });

  test("an open request for the account holds it", async () => {
    const r = rig();
    r.s.requestAny("account-reset", { agent: "claude", account: "acc1", grant: "other", key: "k" }, { project: "fx", by: "board" });
    expect(canUse(r.s, "claude", "acc1", "g1")).toContain("already in progress");
    expiry.run({ store: r.s, project: "", tick: 1, now: T, fired: [], poked: new Set() });
    expect(requests(r.s).length).toBe(1);
  });

  test("a press held by a paused project does not hold the auto-use; one on a running project does", async () => {
    const press = (s: Store) => s.requestAny("account-reset", { agent: "claude", account: "acc1", grant: "g1", key: "held" }, { project: "fx", by: "board", key: "held" });
    const held = rig();
    press(held.s);
    held.s.upsert("projects", { label: "fx" }, { observed_at: T });
    pause(held.s, { scope: "project", project: "fx" }, {}, T);
    await held.tick();
    await held.tick(T + 60);
    const loop = requests(held.s).filter((q) => q.requested_by === "loop");
    expect(loop.length).toBe(1);
    expect(loop[0].key).not.toBe("held");
    expect(held.uses()).toBe(1);   // the loop's own; the held press waits for Resume
    expect(canUse(held.s, "claude", "acc1", "g1")).toContain("already in progress");   // the button's rules are unchanged

    const running = rig();
    press(running.s);
    expiry.run({ store: running.s, project: "", tick: 1, now: T, fired: [], poked: new Set() });
    expect(requests(running.s).map((q) => q.requested_by)).toEqual(["board"]);
  });

  test("the setting at 0 turns it off, and a larger one widens the window", async () => {
    const off = rig();
    conf(off.s, "0");
    await off.tick();
    expect(requests(off.s)).toEqual([]);
    const wide = rig([grant({ use_by: T + 10 * H })]);
    conf(wide.s, "12");
    await wide.tick();
    expect(requests(wide.s).length).toBe(1);
  });

  for (const outcome of ["nothing_to_reset", "failed"]) {
    test(`after ${outcome} it tries again an hour later, with a fresh key, and never from the use-by on`, async () => {
      const r = rig([grant()], outcome);
      await r.tick();
      await r.tick(T + H - 1);
      expect(r.uses()).toBe(1);
      await r.tick(T + H + 1);
      expect(r.uses()).toBe(2);
      expect(new Set(requests(r.s).map((q) => q.key)).size).toBe(2);
      await r.tick(T + 3 * H);
      expect(r.uses()).toBe(2);
    });
  }

  test("canUse gives the Use button's refusals", () => {
    const r = rig([grant({ id: "empty", left: 0 }), grant({ id: "later", usable_now: false }), grant()]);
    expect(canUse(r.s, "claude", "acc1", "g1")).toBeNull();
    expect(canUse(r.s, "claude", "acc1", "nope")).toContain("has no grant");
    expect(canUse(r.s, "claude", "acc1", "empty")).toContain("none left");
    expect(canUse(r.s, "claude", "acc1", "later")).toContain("not usable now");
  });
});
