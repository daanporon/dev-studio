// tick-fires-run.test.ts — the Run half of tick-fires.test.ts (orca-backend-alternatives U17f): the members
// reconciler's parallel `run-workers` reads, one per Run, which only a squad on Orca has. It goes with the Run (U18).
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sender } from "../../bin/loop/messages/coordinator.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Orca, Out, Via } from "../../bin/loop/io/orca.ts";
import { reconcile } from "../../bin/loop/reconcilers/members.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
// The cases point DS_STATE_ROOT at their temp state; put it back, or a later test file in the same `bun test`
// process opens the default store there and recreates the removed dir (CI temp-dirs).
const stateRoot = process.env.DS_STATE_ROOT;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  delete process.env.DS_LOOP_READ_SLOTS;
  if (stateRoot === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = stateRoot;
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zztickfires-run-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  cpSync(join(ROOT, "tests", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

describe("members reads in parallel", () => {
  // run-workers takes `ms` per Run; the order of the actions must not depend on how many run at once.
  class Slow implements Orca {
    live = 0; peak = 0;
    constructor(readonly inner: FakeBackend, readonly ms: number) {}
    async run(op: string, args: string[], via?: Via): Promise<Out> {
      if (op !== "run-workers") return this.inner.run(op, args, via);
      this.peak = Math.max(this.peak, ++this.live);
      await Bun.sleep(this.ms);
      this.live--;
      return this.inner.run(op, args, via);
    }
  }
  async function actions(slots: string) {
    process.env.DS_LOOP_READ_SLOTS = slots;
    const s = imported();
    process.env.DS_STATE_ROOT = s.root;
    const inner = new FakeBackend();
    await sender(s, inner, "fx", "demo", T);
    const orca = new Slow(inner, 30);
    const out = await reconcile({ store: s, project: "fx", tick: 1, now: T, fired: [], poked: new Set() }, orca);
    return { out, peak: orca.peak };
  }
  test("the same actions in the same order as with serial reads", async () => {
    const serial = await actions("1"), par = await actions("6");
    expect(par.out).toEqual(serial.out);
    expect(serial.peak).toBeLessThanOrEqual(1);
  });
});
