// members-run.test.ts — the cases of members.test.ts that read a Run's workers for a rebind. Split from members.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in members.test.ts.
import { beforeAll, afterAll, afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { sender } from "../../bin/loop/messages/coordinator.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { members, parseWorkers, reconcile, starting, STRAY_EVERY, STRAY_QUIET } from "../../bin/loop/reconcilers/members.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";

// U150: a transient refusal is tried again every 15 minutes (DS_LOOP_RETRY_S); these tests step
// a retry one tick at a time. The spacing itself is tested in actuator.test.ts ("refusals").
beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { delete process.env.DS_LOOP_RETRY_S; });

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000, RUN = "run_fixture01";

const temps: string[] = [], stores: Store[] = [];
const env = process.env.DS_STATE_ROOT;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (env === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = env;
});

async function rig() {
  const d = mkdtempSync(join(tmpdir(), "zzmembers-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  process.env.DS_STATE_ROOT = d;
  const orca = new FakeBackend();
  const pane = await sender(s, orca, "fx", "demo", T);              // the loop's pane holds the Run
  const wt = (role: string) => String((s.db.query("SELECT wt FROM members WHERE project = 'fx' AND squad = 'demo' AND role = ?").get(role) as Row).wt);
  const check = () => reconcile({ store: s, project: "fx", tick: 1, now: T, fired: [], poked: new Set() }, orca);
  return { s, orca, pane, wt, check };
}

describe("a member the Run doesn't count gets one rebind", () => {
  for (const role of ["lead", "thinker", "builder"]) {

  }

  test("a Run the loop doesn't hold, or a read that fails, gives nothing", async () => {
    const { s, orca, wt, check } = await rig();
    orca.dispatched(RUN, wt("lead"), "term_old", { status: "failed" });
    orca.agent(wt("lead"), "term_new");
    orca.fail("agent-handles", { code: 1, out: "", err: "orca adapter: agent-handles could not read the terminal list" });
    expect(await check()).toEqual([]);
    orca.fail("run-workers", { code: 1, out: "", err: "orca adapter: run-workers could not read the worker list" });
    expect(await check()).toEqual([]);
    expect(await check()).toHaveLength(1);
    s.db.run("UPDATE coordinators SET run_id = '' WHERE project = 'fx' AND squad = 'demo'");
    expect(await check()).toEqual([]);
  });
});

// U80: a rebind that did not take is redone with a new episode after 1, 5 and 15 minutes; then one card.

// U89: a rebind never leaves a Lead with an open dispatch. The reconciler settles drift the
// fulfiller did not see inline; a standing role bound through a settled rebind gets nothing.

// U79: a plain shell in the worktree of a member that is up is a stray. An idle one is closed; a
// busy one, or one whose close fails, gets one card; the loop's own panes are never touched.

// U97: a member worktree with two live sessions of its agent keeps the newest; each older one
// gets one `duplicate` action — idle closed, busy carded after 30 min, a newest the Run does not
// list carded with nothing closed. A `claude -p` beside the agent is never counted.

// U151 review: nothing fulfils a `stopped` member wish yet, so it must not read as a start in
// flight forever (which would hold the drift settle, duplicate check and rebinds for that member).
