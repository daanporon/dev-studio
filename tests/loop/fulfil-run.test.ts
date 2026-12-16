// fulfil-run.test.ts — the Run half of fulfil.test.ts (orca-backend-alternatives U17f): a replayed message
// leaves from the squad's sender pane (U64), which only a squad on Orca has. It goes with the Run (U18).
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { replayScriptsForTest } from "../../bin/loop/messages/replay.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  replayScriptsForTest(null);
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzfulfil-run-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  cpSync(join(ROOT, "tests", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

// The child: logs how it was run, then does what its first argument says.
//   ok           prints "did <args>"
//   fail         "boom" on stderr, exit 1 (retried)
//   wait <epoch> "WAIT <epoch>", exit 3 (nothing free until then)
function child(s: Store): string {
  const f = join(s.root, "child.sh");
  writeFileSync(f, `#!/usr/bin/env bash
printf 'child=%s from=%s keep=%s root=%s cwd=%s orcafrom=%s args=%s\\n' "\${DS_LOOP_CHILD:-}" "\${ORCA_TERMINAL_HANDLE:-}" "\${DS_LOOP_KEEP_TERMINAL:-}" "\${DS_STATE_ROOT:-}" "$PWD" "\${DS_ORCA_FROM:-}" "$*" >> "$DS_STATE_ROOT/child.log"
case "$1" in
  ok) echo "did $*" ;;
  fail) echo "boom" >&2; exit 1 ;;
  wait) echo "WAIT $2: no account free"; exit 3 ;;
esac
`);
  chmodSync(f, 0o755);
  replayScriptsForTest(f);   // the loop runs this in place of its own script for every replay kind
  return f;
}
const runs = (s: Store) => (existsSync(join(s.root, "child.log")) ? readFileSync(join(s.root, "child.log"), "utf8").trim().split("\n") : []);
const replay = (s: Store, kind: string, key: string, ...args: string[]) => ({ kind, key, argv: [child(s), ...args], cwd: s.root, from: "term_asker" });

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
function rig(s: Store) {
  const orca = new FakeOrca();
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at: number) => { const r = await loop.tick(at); await act.drain(); return r; };
  return { orca, act, loop, tick };
}

describe("message and finish requests", () => {
  test("a standing role's send-peer goes out --from its squad's sender pane, still as the asker (U64)", async () => {
    const s = imported(), a = rig(s);
    const th = s.db.query("SELECT wt FROM members WHERE role = 'thinker'").get() as Row;
    s.db.run("INSERT INTO observed_terminals (project, handle, wt, observed_at) VALUES ('fx', 'term_asker', ?, ?)", [th.wt, T]);
    s.request("send-peer", replay(s, "send-peer", "send-peer:fx:k", "ok", "peer"), { key: "send-peer:fx:k", project: "fx", squad: "other" });
    await a.tick(T);
    expect(runs(s)[0]).toMatch(/from=term_asker .*orcafrom=term_1 args=ok peer/);
    // An asker the loop can't place in a squad sends as itself.
    s.request("send-peer", { ...replay(s, "send-peer", "send-peer:fx:k2", "ok", "solo"), from: "term_x" }, { key: "send-peer:fx:k2", project: "fx", squad: "other" });
    await a.tick(T + 1);
    expect(runs(s)[1]).toMatch(/from=term_x .*orcafrom= args=ok solo/);
  });
});
