// fulfil-account-reset-skip.test.ts — expiring-reset-auto-use: the board's Skip / Auto-use again toggle.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skipped } from "../../bin/loop/capacity/reset-expiry.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import skip from "../../bin/loop/fulfil/account-reset-skip.ts";
import { pause } from "../../bin/loop/pause/pause.ts";

const T = 1_800_000_000, H = 3600;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function rig() {
  const d = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzrs-"));
  temps.push(d);
  const s = open(d);
  stores.push(s);
  const grants = [{ id: "g1", label: "monthly", left: 1, total: 1, use_by: T + 20 * H, refills: ["weekly"], usable_now: true }];
  s.upsert("observed_accounts", { agent: "claude", account: "acc1" }, { resets: JSON.stringify({ state: "reported", count: 1, grants }), observed_at: T });
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers: [skip] });
  const loop = new Loop(s, { observers: [], reconcilers: [skip] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const press = async (on: boolean, grant = "g1", at = T) => {
    s.requestAny("account-reset-skip", { agent: "claude", account: "acc1", grant, skip: on }, { project: "fx", by: "board" });
    await loop.tick(at);
    await act.drain();
    return s.db.query("SELECT done_at, result FROM requests WHERE kind = 'account-reset-skip' ORDER BY id DESC").get() as Row;
  };
  return { s, press, is: (grant = "g1") => skipped(s, "claude", "acc1", grant, T) };
}

describe("account-reset-skip", () => {
  test("Skip sets the grant's skip and Auto-use again clears it", async () => {
    const r = rig();
    expect(JSON.parse(String((await r.press(true)).result))).toMatchObject({ ok: true, skip: true });
    expect(r.is()).toBe(true);
    expect(JSON.parse(String((await r.press(false, "g1", T + 60)).result))).toMatchObject({ ok: true, skip: false });
    expect(r.is()).toBe(false);
  });

  test("a skip of a grant that is gone fails and writes nothing", async () => {
    const r = rig();
    const q = await r.press(true, "gone");
    expect(JSON.parse(String(q.result))).toMatchObject({ ok: false, error: "claude:acc1 has no grant gone" });
    expect(r.is("gone")).toBe(false);
  });

  test("a paused project does not hold it (the auto-use is not held either)", async () => {
    const r = rig();
    r.s.upsert("projects", { label: "fx" }, { observed_at: T });
    pause(r.s, { scope: "project", project: "fx" }, {}, T);
    expect((await r.press(true)).done_at).not.toBeNull();
    expect(r.is()).toBe(true);
  });
});
