// messages-closed-receiver.test.ts — a message to a member that is meant to be gone tells its sender once that the
// receiver is closed; one to a paused, suspended, restarting or crashed member just waits.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";
import messages from "../../bin/loop/reconcilers/messages.ts";
import { sendMessage } from "../../bin/loop/messages/messages.ts";

const T = 1_800_000_000;
const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const slot = { project: "p", squad: "one", role: "builder", suffix: "x" };
function rig(member: Row | null) {
  const root = mkdtempSync(join(tmpdir(), "zzclosedrcv-")); roots.push(root);
  const s = open(root); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  for (const topic of ["one", "two"]) s.upsert("squads", { project: "p", topic }, { repo: "path:/fake", status: "running", observed_at: 1, updated_at: 1 });
  s.upsert("members", { project: "p", squad: "one", role: "lead", suffix: "" }, { wt: "wt_lead", want: "running", status: "running", observed_at: 1, updated_at: 1 });
  if (member) s.upsert("members", slot, { wt: "wt_x", want: "running", status: "running", observed_at: 1, updated_at: 1, ...member });
  return s;
}
const lead = { project: "p", squad: "one", role: "lead", suffix: "", member: "wt_lead" };
const tick = (s: Store, now = T) => messages.run({ store: s, project: "p", now, poked: new Set() } as unknown as TickCtx);
const send = (s: Store, from: typeof lead = lead) => sendMessage(s, { to: slot, from, subject: "rebase", body: "please rebase" }, T - 60).message.id;
const notices = (s: Store) => s.db.query("SELECT * FROM messages WHERE from_role = 'loop' ORDER BY id").all() as Row[];

describe("a message to a member that is meant to be gone", () => {
  test("the sender hears once that the receiver is closed, and the message stays unread", () => {
    const s = rig({ want: "gone", status: "gone" }), id = send(s);
    tick(s); tick(s, T + 60);
    const n = notices(s);
    expect(n.length).toBe(1);
    expect(n[0]).toMatchObject({ squad: "one", to_role: "lead", subject: "one/builder-x is closed" });
    expect(String(n[0].body)).toContain(`"rebase" (#${id})`);
    expect(String(n[0].body)).toContain("the receiver is closed");
    expect((s.get("messages", { id }) as Row).read_at).toBeNull();
  });

  test("a closed squad's member counts as closed, and a sender in another squad hears it", () => {
    const s = rig({ status: "gone" });
    s.db.run("UPDATE squads SET want = 'gone', status = 'closed' WHERE topic = 'one'");
    send(s, { ...lead, squad: "two", member: "wt_two" });
    tick(s);
    expect(notices(s).map((m) => `${m.squad}/${m.to_role}`)).toEqual(["two/lead"]);
  });

  test("a closed sender gets no notice, and a notice to a closed member is never answered with another", () => {
    const s = rig({ want: "gone", status: "gone" });
    send(s);
    s.db.run("UPDATE members SET want = 'gone', status = 'gone' WHERE role = 'lead'");
    tick(s); tick(s, T + 60);
    expect(notices(s).length).toBe(0);
  });

  test("a sender already told that the receiver finished is not told again once it is closed", () => {
    const s = rig({ want: "gone", status: "gone" }), id = send(s);
    sendMessage(s, { to: lead, from: { project: "p", squad: "one", role: "loop", suffix: "", member: null }, subject: "finished", body: "finished", key: `finished-receiver:${id}` }, T - 30);
    tick(s);
    expect(notices(s).map((m) => m.subject)).toEqual(["finished"]);
  });
});

describe("a receiver that comes back: the message just waits", () => {
  const waits = (s: Store, from = lead) => { send(s, from); tick(s); tick(s, T + 60); expect(notices(s).length).toBe(0); };

  test("paused", () => {
    const s = rig({});
    s.pause({ scope: "member", ...slot }, { by: "operator" });
    waits(s);
  });
  test("suspended squad", () => {
    const s = rig({ status: "suspended" });
    s.db.run("UPDATE squads SET want = 'suspended', status = 'suspended' WHERE topic = 'one'");
    waits(s, { ...lead, squad: "two", member: "wt_two" }); // a sender that runs, so only the receiver's state decides
  });
  test("restarting, and crashed with its wish still running", () => {
    waits(rig({ restart_at: T - 120, restart_mode: "idle", restart_by: "lead" }));
    waits(rig({ status: "gone" }));
  });
  test("a fresh member in the seat of a closed one, and a seat nobody held yet", () => {
    const s = rig({ want: "gone", status: "gone" });
    s.db.run("INSERT INTO members (project, squad, role, suffix, want, status, observed_at, updated_at) VALUES ('p', 'one', 'builder', 'x', 'running', 'wanted', 1, 1)");
    waits(s);
    waits(rig(null));
  });
});
