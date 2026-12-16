// message-run.test.ts — the cases of message.test.ts that re-send a send-peer from the target squad's coordinator pane. Split from message.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in message.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
let tries: string | undefined;
afterEach(() => {
  replayScriptsForTest(null);
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (tries === undefined) delete process.env.DS_LOOP_SEND_TRIES; else process.env.DS_LOOP_SEND_TRIES = tries;
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzmsg-"));
  temps.push(d);
  cpSync(join(ROOT, "tests", "fixtures", "loop", "state"), d, { recursive: true });
  copyFileSync(join(import.meta.dir, "..", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

// The child: logs how it ran, then does what the `mode` file in the state root says (default ok).
//   refuse   "no squad 'x' in 'fx'" on stderr, exit 2
//   crossrun refused with Orca's cross-run text (exit 1) unless it runs --from a pane (DS_ORCA_FROM is set); then ok
//   ok       prints "did <args>"
const mode = (s: Store, m: string) => writeFileSync(join(s.root, "mode"), m);
function child(s: Store): string {
  const f = join(s.root, "child.sh");
  writeFileSync(f, `#!/usr/bin/env bash
printf 'from=%s orcafrom=%s args=%s\\n' "\${ORCA_TERMINAL_HANDLE:-}" "\${DS_ORCA_FROM:-}" "$*" >> "$DS_STATE_ROOT/child.log"
case "$(cat "$DS_STATE_ROOT/mode" 2>/dev/null)" in
  refuse) echo "directory: no squad 'x' in 'fx'" >&2; exit 2 ;;
  crossrun) [ -n "\${DS_ORCA_FROM:-}" ] || { echo "orca adapter: send-run-worker NOT delivered — cross-run delivery needs a sender with no dispatch" >&2; exit 1; }; echo "did $*" ;;
  *) echo "did $*" ;;
esac
`);
  chmodSync(f, 0o755);
  replayScriptsForTest(f);   // the loop runs this in place of its own script for every replay kind
  return f;
}
const runs = (s: Store) => (existsSync(join(s.root, "child.log")) ? readFileSync(join(s.root, "child.log"), "utf8").trim().split("\n") : []);
const replay = (s: Store, kind: string, key: string, args: string[], over: Record<string, unknown> = {}) =>
  ({ kind, key, argv: [child(s), ...args], cwd: s.root, from: "term_asker", ...over });
const req = (s: Store, kind: string, key: string, args: string[], over: Record<string, unknown> = {}, row: Record<string, unknown> = {}) =>
  Number(s.request(kind, replay(s, kind, key, args, over), { key, ...row }).row.id);
const observe = (s: Store, handle = "term_asker") => s.db.run("INSERT INTO observed_terminals (project, handle, observed_at) VALUES ('fx', ?, 100)", [handle]);
const get = (s: Store, id: number) => s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
function rig(s: Store) {
  const orca = new FakeOrca();
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
  return { orca, tick };
}
const pokes = (o: FakeOrca) => o.of("poke-terminal").map((c) => c.args);
const cards = (s: Store, project = "fx") => {
  const f = join(s.root, project, "alerts.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((a) => a.title === "Message not delivered") : [];
};

describe("a failed message goes back to its sender", () => {
  test("a send-peer refused for the cross-run pin is sent again from the target squad's pane and ends done", async () => {
    const s = imported(), a = rig(s);
    mode(s, "crossrun");
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { run_id: "run_demo", handle: "term_pane", bound_at: T, created_at: T });
    const id = req(s, "send-peer", "send-peer:fx:k", ["demo", "thinker", "subj", "body", "--project", "fx"], {}, { project: "fx", squad: "demo" });
    await a.tick(T);
    expect(get(s, id).done_at).toBe(T);
    expect(JSON.parse(String(get(s, id).result)).ok).toBe(true);
    const pane = String(s.get("coordinators", { project: "fx", squad: "demo" })?.handle);
    expect(pane).not.toBe("");
    expect(runs(s).map((l) => l.replace(/ args=.*/, ""))).toEqual(["from=term_asker orcafrom=", `from=term_asker orcafrom=${pane}`]);
    expect(pokes(a.orca)).toEqual([]);
  });

  test("a send-peer queued without --project is still re-sent from the target pane (the sender's project)", async () => {
    const s = imported(), a = rig(s);
    mode(s, "crossrun");
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { run_id: "run_demo", handle: "term_pane", bound_at: T, created_at: T });
    const id = req(s, "send-peer", "send-peer::k", ["demo", "thinker", "subj", "body"], { cwd: "/w/ds-fx-thinker-demo" }, { squad: "demo" });
    await a.tick(T);
    expect(JSON.parse(String(get(s, id).result)).ok).toBe(true);
    expect(runs(s)).toHaveLength(2);
  });
});
