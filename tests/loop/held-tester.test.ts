// held-tester.test.ts — ds-feedback-triage-plan U20: `ds request tester --hold` wishes a Tester with `hold: true`,
// a hold given to a Tester already running patches its payload (one tester_held fact, no new start), and only a
// tester can be held. The retire skip is in members.test.ts and members-run.test.ts, the expose in expose-cli.test.ts.
import { afterAll, expect, test } from "bun:test";
import { run } from "../../bin/commands/request.ts";
import { type Row } from "../../bin/loop/core/store.ts";
import { heldTester } from "../../bin/loop/squad/held-tester.ts";
import { seed } from "./contract-seed.ts";

const saved = process.env.DS_STATE_ROOT;
afterAll(() => { if (saved === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = saved; });

async function request(root: string, args: string[]): Promise<{ code: number; err: string }> {
  process.env.DS_STATE_ROOT = root;
  const quiet = { log: console.log, error: console.error };
  let err = "";
  console.log = () => {}; console.error = (...a: unknown[]) => { err += a.join(" ") + "\n"; };
  try { return { code: await run([...args, "--squad", "fx/demo", "--by", "test"]), err }; }
  finally { console.log = quiet.log; console.error = quiet.error; }
}
const tester = (r: ReturnType<typeof seed>, suffix: string) =>
  r.s.db.query("SELECT * FROM members WHERE project = 'fx' AND squad = 'demo' AND role = 'tester' AND suffix = ? ORDER BY id DESC").get(suffix) as Row;
const facts = (r: ReturnType<typeof seed>) => r.s.db.query("SELECT payload FROM events WHERE kind = 'tester_held'").all() as Row[];

test("--hold puts hold in a new Tester's wish and in its member_requested event", async () => {
  const r = seed();
  expect((await request(r.s.root, ["tester", "--suffix", "h1", "--hold"])).code).toBe(0);
  const m = tester(r, "h1");
  expect(JSON.parse(String(m.want_payload))).toMatchObject({ hold: true });
  expect(heldTester(m)).toBe(true);
  const ev = r.s.db.query("SELECT payload FROM events WHERE kind = 'member_requested' ORDER BY id DESC").get() as Row;
  expect(JSON.parse(String(ev.payload))).toMatchObject({ hold: true });
});

test("--hold on a Tester already wished running patches its payload once, without a new start", async () => {
  const r = seed();
  expect((await request(r.s.root, ["tester", "--suffix", "h2"])).code).toBe(0);
  const before = tester(r, "h2");
  expect(heldTester(before)).toBe(false);
  r.s.db.run("UPDATE members SET want_result = 'done', status = 'running' WHERE id = ?", [before.id]);   // it started
  expect((await request(r.s.root, ["tester", "--suffix", "h2", "--hold"])).code).toBe(0);
  const after = tester(r, "h2");
  expect(after.id).toBe(before.id);
  expect(after.want_result).toBe("done");   // a changed wish would have cleared it: a new start
  expect(heldTester(after)).toBe(true);
  expect((await request(r.s.root, ["tester", "--suffix", "h2", "--hold"])).code).toBe(0);
  expect(facts(r)).toHaveLength(1);
  expect(JSON.parse(String(facts(r)[0].payload))).toMatchObject({ id: Number(before.id), suffix: "h2", by: "test" });
});

test("--hold on a Tester already being closed exits 1 and leaves it unheld", async () => {
  const r = seed();
  expect((await request(r.s.root, ["tester", "--suffix", "h3"])).code).toBe(0);
  r.s.db.run("UPDATE members SET want = 'gone', status = 'running' WHERE id = ?", [tester(r, "h3").id]);
  const got = await request(r.s.root, ["tester", "--suffix", "h3", "--hold"]);
  expect(got.code).toBe(1);
  expect(got.err).toContain("is being closed");
  expect(heldTester(tester(r, "h3"))).toBe(false);
});

test("--hold on another role (a researcher) is refused and writes nothing", async () => {
  const r = seed();
  const got = await request(r.s.root, ["researcher", "--suffix", "u9", "--hold"]);
  expect(got.code).toBe(2);
  expect(got.err).toContain("--hold keeps a tester up");
  expect(r.s.db.query("SELECT 1 FROM members WHERE suffix = 'u9'").get()).toBeNull();
});
