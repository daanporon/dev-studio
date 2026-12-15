// side-doctor.test.ts — ds-doctor U4: the real side loop answers a `doctor` request (its actuator once threw "nothing acts on
// 'doctor'", so a `ds doctor` or the end of `ds join` on a side host never got an answer).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askDoctor } from "../../bin/commands/doctor.ts";
import { requestActions } from "../../bin/loop/core/actuator.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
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

const reconciler = { name: "doctor-raise", scope: "host", run: (c: never) => requestActions(c, ["doctor"]) } as never;
const doneAt = (s: ReturnType<typeof open>, id: number) => (s.db.query("SELECT done_at FROM requests WHERE id = ?").get(id) as { done_at: number | null }).done_at;

test("a doctor request whose run died with the loop is answered after the restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "side-doctor-restart-"));
  try {
    const s = open(dir);
    const id = Number(s.request("doctor", { by: "test" }, { by: "test" }).row.id);
    const now = Math.floor(Date.now() / 1000);
    // The first loop acts the request, then dies: its in-memory run is gone, the episode stays `acted` and the request open.
    const lost = new Loop(s, { observers: [], reconcilers: [reconciler] }, { act() {} }, { role: "side", projects: () => [] });
    await lost.tick(now);
    expect((s.db.query("SELECT state FROM episodes WHERE kind = 'action:doctor'").get() as { state: string }).state).toBe("acted");
    await lost.tick(now + 10);
    expect(doneAt(s, id)).toBeNull();

    // The new process: boot puts the lost run back, the next tick answers.
    const act = makeSideActuator();
    act.boot(s, now + 20);
    const next = new Loop(s, { observers: [], reconcilers: [reconciler] }, act, { role: "side", projects: () => [] });
    await next.tick(now + 20);
    for (let i = 0; i < 300 && doneAt(s, id) == null; i++) await Bun.sleep(100);
    expect(doneAt(s, id)).not.toBeNull();
    expect((JSON.parse(String((s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as { result: string }).result)) as { ok: boolean }).ok).toBe(true);

    // A second ask gets an answer, not a timeout.
    const again = askDoctor(s, 30);
    await next.tick(now + 30);
    expect("hosts" in (await again)).toBe(true);
    s.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test("askDoctor does not join an open request older than its wait", async () => {
  const dir = mkdtempSync(join(tmpdir(), "side-doctor-old-"));
  try {
    const s = open(dir);
    const old = Number(s.request("doctor", { by: "test" }, { by: "test" }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [Math.floor(Date.now() / 1000) - 120, old]);
    const r = await askDoctor(s, 1);
    expect("error" in r && r.id).not.toBe(old);
    expect(s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'doctor'").get()).toEqual({ n: 2 });
    s.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
