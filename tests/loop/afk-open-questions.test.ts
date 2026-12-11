// afk-open-questions: one poke per member per AFK spell for the cards already open when it started, on a fixture store.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import second from "../../bin/loop/reconcilers/afk-open-questions.ts";
import { open as ask } from "../../bin/loop/messages/questions.ts";
import { afkOff, afkOn } from "../../bin/loop/squad/afk.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";

const ASKED = "2026-12-10T10:00:00Z", T = Date.parse(ASKED) / 1000, ON = T + 600;
let root: string, store: Store, tickNo = 0;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zzafkq-"));
  store = open(root);
  store.upsert("projects", { label: "p" }, { observed_at: T });
  squad("t");
  member("t", "lead", "wtLead");
  member("t", "thinker", "wtThink");
});
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

const squad = (topic: string, autonomy = "checkpoints") =>
  store.upsert("squads", { project: "p", topic }, { status: "running", doc: JSON.stringify({ autonomy }), updated_at: T, observed_at: T });
const idle = (wt: string, state = "idle") => store.upsert("observed_workers", { project: "p", wt }, { state, observed_at: T });
function member(topic: string, role: string, wt: string) {
  store.db.run("INSERT INTO members (project, squad, role, suffix, wt, handle, status, ord, observed_at, updated_at) VALUES ('p', ?, ?, '', ?, ?, 'live', 0, ?, ?)",
    [topic, role, wt, `h-${wt}`, T, T]);
  idle(wt);
}
const add = (id: string, over: object = {}, topic = "t") =>
  ask(store, "p", topic, { id, asker: "thinker", card_wt: "wtThink", title: `Title ${id}`, question: "Body", since: ASKED, ...over });
const on = (at = ON) => afkOn(store, "p", { until: null, by: "operator" }, at);
const ctx = (): TickCtx => ({ store, project: "p", tick: ++tickNo, now: ON + 60 + tickNo * 600, fired: [], poked: new Set() });
const run = () => second.run(ctx()) as any[];

test("two open cards of one Thinker give one poke, a second tick none, a new spell one again", () => {
  add("a"); add("b");
  expect(run()).toEqual([]); // AFK off
  on();
  const out = run();
  expect(out.map((a) => [a.kind, a.member, a.payload.reason])).toEqual([["poke", "wtThink", "afk-open-questions"]]);
  const line = out[0].payload.text as string;
  expect(line).toContain('a ("Title a"), b ("Title b")');
  expect(line).toContain("conventions/afk.md");
  expect(line).toContain("--afk-risk low|medium");
  expect(line).toContain("Rate what happens if your recommended option is taken");
  expect(line).toContain("when the rules allow, else that work waits");
  expect(line).not.toContain("\n");
  expect(run()).toEqual([]);
  on(ON + 900); // a new end time on the same spell
  expect(run()).toEqual([]);
  afkOff(store, "p", "operator", ON + 1000);
  on(ON + 2000);
  expect(run()).toHaveLength(1);
});

test("a Lead's card goes to the Lead, who passes it to the Thinker", () => {
  add("a", { asker: "lead", card_wt: "wtLead" });
  add("m", { asker: "builder-u1", card_wt: "wtLead" });
  on();
  const out = run();
  expect(out.map((a) => a.member)).toEqual(["wtLead"]);
  expect(out[0].payload.text).toContain('a ("Title a"), m ("Title m")');
  expect(out[0].payload.text).toContain("send-role.sh t thinker");
});

test("a squad with only pickers, permission prompts, PR, loop, sweep or rated cards open gets none", () => {
  add("pick", { source: "picker" });
  add("perm", { source: "picker", picker_kind: "permission" });
  add("pr", { pr: 7 });
  add("loop", { asker: "loop" });
  add("sweep", { asker: "sweep" });
  add("rated", { afk_risk: "high" });
  add("later", { since: new Date((ON + 30) * 1000).toISOString() });
  on();
  expect(run()).toEqual([]);
});

test("an lfg squad gets none", () => {
  squad("t", "lfg"); add("a"); on();
  expect(run()).toEqual([]);
});

test("a busy Thinker gets it once idle", () => {
  add("a"); on(); idle("wtThink", "working");
  expect(run()).toEqual([]);
  idle("wtThink");
  expect(run()).toHaveLength(1);
});
