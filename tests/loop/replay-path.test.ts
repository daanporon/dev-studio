// replay-path.test.ts — U208, then approval-gate U2: a request written before a bin move names an old
// top-level path; the loop runs its own script for the request's kind whatever argv[0] names, so the old path
// changes nothing and no replay_path_moved is written. paths-check still counts such requests.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

import { openRequestsOnOldPaths } from "../../bin/commands/paths-check.ts";

// A host root with bin/<folder>/<name> scripts that log how they ran.
function hostRoot(s: Store, folders: string[], name = "send-role.sh"): string {
  const root = join(s.root, "host");
  for (const f of folders) {
    mkdirSync(join(root, "bin", f), { recursive: true });
    writeFileSync(join(root, "bin", f, name), `#!/usr/bin/env bash\necho "ran ${f} $*" >> "$DS_STATE_ROOT/child.log"\necho "did $*"\n`);
    chmodSync(join(root, "bin", f, name), 0o755);
  }
  return root;
}
const old = (root: string, name = "send-role.sh") => ({ kind: "send-role", key: "send-role:fx:k", argv: [join(root, "bin", name), "x", "lead", "s", "b"], cwd: tmpdir(), from: "term_asker" });

describe("an old path in argv[0] changes nothing", () => {
  test("argv[0] at the old top-level path still runs the loop's script for the kind, with no replay_path_moved", async () => {
    const s = imported(), a = rig(s); observe(s);
    const root = hostRoot(s, ["role"]);
    replayScriptsForTest({ "send-role": join(root, "bin", "role", "send-role.sh") });
    const id = Number(s.request("send-role", old(root), { key: "send-role:fx:k", project: "fx", squad: "x" }).row.id);
    await a.tick(T);
    expect(get(s, id).done_at).toBe(T);
    expect(JSON.parse(String(get(s, id).result)).ok).toBe(true);
    expect(runs(s)).toEqual(["ran role x lead s b"]);
    expect(s.db.query("SELECT 1 FROM events WHERE kind = 'replay_path_moved'").all()).toEqual([]);
  });

  test("argv[0] naming another script that exists runs the kind's script, not that one", async () => {
    const s = imported(), a = rig(s); observe(s);
    const root = hostRoot(s, ["role", "commands"]);
    replayScriptsForTest({ "send-role": join(root, "bin", "role", "send-role.sh") });
    const id = Number(s.request("send-role", { ...old(root), argv: [join(root, "bin", "commands", "send-role.sh"), "x", "lead", "s", "b"] }, { key: "send-role:fx:k", project: "fx", squad: "x" }).row.id);
    await a.tick(T);
    expect(JSON.parse(String(get(s, id).result)).ok).toBe(true);
    expect(runs(s)).toEqual(["ran role x lead s b"]);
  });
});

describe("paths-check counts open requests on an old path", () => {
  test("only an open request whose argv[0] is an old top-level path", () => {
    const s = imported(), root = hostRoot(s, ["role"]);
    s.request("send-role", old(root), { key: "a", project: "fx" });
    s.request("send-role", { ...old(root), argv: [join(root, "bin", "role", "send-role.sh")] }, { key: "b", project: "fx" });
    s.close();
    expect(openRequestsOnOldPaths([root], s.root)).toBe(1);
  });
});
