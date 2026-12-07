// orch-rows-run.test.ts — the Run-addressed half of orch-rows.test.ts (orca-backend-alternatives U17f): `orch.sh send <run>`
// finds the Lead by the squad's Run id, which only a squad on Orca has. It goes with the Run (U18).
import { afterEach, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open, type Row } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { sendMessage } from "../../bin/loop/messages/messages.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const RUN = "run_fixture01";
const temps: string[] = [];
afterEach(() => { for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); });

function setup() {
  const base = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || "/tmp", "zzorchrows-"));
  temps.push(base);
  const state = join(base, "state"), wt = join(base, "wt"), log = join(base, "backend.log"), backend = join(base, "backend.sh");
  cpSync(FIXTURE, state, { recursive: true });
  cpSync(join(ROOT, "tests", "fixtures", "loop", "run", "demo-orca.json"), join(state, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  writeFileSync(join(state, ".loop-migrated"), "");
  Bun.spawnSync(["git", "init", "-q", wt]);
  writeFileSync(backend, `#!/usr/bin/env bash\necho "$*" >> '${log}'\necho "fake backend: no Orca here" >&2\nexit 1\n`);
  chmodSync(backend, 0o755);
  writeFileSync(log, "");
  const s = open(state);
  importJson(s);
  const builder = s.db.query("SELECT wt FROM members WHERE project = 'fx' AND squad = 'demo' AND role = 'builder'").get() as Row;
  const mine = `0a1b2c3d-0000-4000-8000-00000000d3a0::${realpathSync(wt)}`;
  s.db.run("UPDATE members SET wt = ? WHERE wt = ?", [mine, String(builder.wt)]);
  s.close();
  const env = { ...process.env, DS_STATE_ROOT: state, BACKEND: backend, DS_ASK_WAIT_S: "30", DS_INSTR_SEEN: join(base, "seen"), PWD: wt };
  delete env.DS_LOOP_CHILD;                                  // a loop child never takes the rows path
  return { state, wt, log, mine, env };
}

const rows = (state: string) => { const s = open(state); try { return s.db.query("SELECT * FROM messages ORDER BY id").all() as Row[]; } finally { s.close(); } };

test("orch.sh send <run> is a row to the Lead; orch.sh reply <row id> answers one; an unanswered ask exits 5 with its row kept", () => {
  const { state, wt, log, mine, env } = setup();
  const orch = (...a: string[]) => Bun.spawnSync([join(ROOT, "bin", "role", "orch.sh"), ...a], { cwd: wt, env: { ...env, DS_ASK_WAIT_S: "1" } });
  const sent = orch("send", RUN, "worker_done", "U1 done; PR #7");
  expect(sent.exitCode).toBe(0);
  expect(JSON.parse(sent.stdout.toString())).toMatchObject({ created: true, to: "demo/lead" });
  expect(rows(state)[0]).toMatchObject({ to_role: "lead", from_role: "builder", from_member: mine, subject: "worker_done", body: "U1 done; PR #7" });

  const s = open(state);
  const q = sendMessage(s, { to: { project: "fx", squad: "demo", role: "builder", suffix: "u1-spike-loop-as-coordinator" }, from: { project: "fx", squad: "demo", role: "lead", suffix: "", member: null }, subject: "which test?", body: "which test covers it?", needsReply: true }).message.id;
  s.close();
  const rep = orch("reply", String(q), RUN, "orch-rows");
  expect(rep.exitCode).toBe(0);
  expect(JSON.parse(rep.stdout.toString())).toMatchObject({ created: true, reply_to: q });
  expect(rows(state).find((r) => r.reply_to === q)).toMatchObject({ kind: "reply", to_role: "lead", from_role: "builder", body: "orch-rows" });

  const ask = orch("ask", RUN, "Nobody answers this?");
  expect(ask.exitCode).toBe(5);
  expect(ask.stdout.toString()).toContain("no reply to message");
  expect(rows(state).find((r) => r.body === "Nobody answers this?")).toMatchObject({ needs_reply: 1, to_role: "lead" });
  expect(readFileSync(log, "utf8")).toBe("");
}, 60_000);

test("a squad with a Run is not found by its topic, and its worker's unknown target keeps the backend", () => {
  const { state, wt, log, env } = setup();
  for (const target of ["demo", "run_nobody"]) {
    expect(Bun.spawnSync([join(ROOT, "bin", "role", "orch.sh"), "send", target, "s", "b"], { cwd: wt, env }).exitCode).not.toBe(0);
  }
  expect(rows(state)).toHaveLength(0);
  expect(readFileSync(log, "utf8")).toContain("send demo s b");
}, 60_000);
