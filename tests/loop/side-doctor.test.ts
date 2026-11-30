// side-doctor.test.ts — ds-doctor U4: the real side loop answers a `doctor` request (its actuator once threw "nothing acts on
// 'doctor'", so a `ds doctor` or the end of `ds join` on a side host never got an answer).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSideActuator } from "../../bin/loop/core/side-actuator.ts";
import { open } from "../../bin/loop/core/store.ts";

const root = mkdtempSync(join(tmpdir(), "side-doctor-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a doctor action is answered into its request row with this host's block and its link", async () => {
  const s = open(root);
  const id = Number(s.request("doctor", { by: "test" }, { by: "test" }).row.id);
  const act = makeSideActuator();
  const a = { project: "", squad: null, member: null, subject: `req:${id}`, kind: "doctor", episode: `req:${id}`, payload: { by: "test", request: id } };
  await act.act(a as never, { store: s, now: Math.floor(Date.now() / 1000) } as never);
  for (let i = 0; i < 300; i++) {
    if ((s.db.query("SELECT done_at FROM requests WHERE id = ?").get(id) as { done_at: number | null }).done_at != null) break;
    await Bun.sleep(100);
  }
  const row = s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as { result: string };
  const res = JSON.parse(row.result) as { ok: boolean; hosts: { host: string; checks: { check: string }[] }[] };
  expect(res.ok).toBe(true);
  expect(res.hosts).toHaveLength(1);
  expect(res.hosts[0]!.checks.map((c) => c.check)).toContain("link");
  s.close();
}, 40_000);
