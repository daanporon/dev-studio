// plan-self-start.test.ts — a small plan starts by itself only when every condition holds (squad/self-start.ts), whoever calls;
// else the same call asks the operator. Nothing waits for OK; after Stop it nothing of the plan starts or merges until the
// operator approves it again or its units are cancelled. Real scripts, fulfillers and ticks over a made-up squad; no network.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Exec } from "../../bin/loop/core/actuator.ts";
import disarm from "../../bin/loop/fulfil/merge-disarm.ts";
import { limitsJson } from "../../bin/board/board-data.ts";
import { callTool } from "../../bin/mcp/tools.ts";
import { afkSeen, heldUnits } from "../../bin/loop/squad/afk.ts";
import { LINE, planText, ROOT, selfStartRig, T, UNITS, type PlanParts, type Rig } from "./self-start-fixture.ts";

const rigs: Rig[] = [];
afterEach(() => { for (const r of rigs.splice(0)) { r.s.close(); rmSync(r.root, { recursive: true, force: true }); } });
const rig = (o: Parameters<typeof selfStartRig>[0] = {}): Rig => { const r = selfStartRig(o); rigs.push(r); return r; };

// Asked the normal way, with the reason; nothing approved, no decision row beyond `rows`.
function asked(f: Rig, r: { code: number; out: string; err: string }, why: string, { id = "plan-note", rows = 0 } = {}) {
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(r.out).toContain(`Not started by itself: ${why}`);
  expect(r.out).not.toContain("STARTED BY ITSELF");
  expect(f.question(id)).toMatchObject({ status: "open", answered_via: null });
  expect(JSON.parse(String(f.question(id)!.doc)).self_start_refused).toContain(why);
  expect(f.decisions()).toHaveLength(rows);
  expect(f.approved()).toHaveLength(rows);
}
// The plan started, registered and queued: both units have a Builder wish.
async function started(o: Parameters<typeof selfStartRig>[0] = {}) {
  const f = rig(o);
  f.pick("q-dir");
  expect(f.start().out).toContain("STARTED BY ITSELF: plan-note");
  expect(f.register().code).toBe(0);
  await f.tick(T + 10);
  expect(f.builders().map((b) => b.want)).toEqual(["running", "running"]);
  return f;
}
async function stopped(f: Rig, at = T + 100) {
  const result = f.press(f.cards()[0]!, "Stop it");
  await f.tick(at);
  expect(result()).toMatchObject({ ok: true });
  expect(f.decisions()[0]).toMatchObject({ verdict: "change", settled_at: null });
}
const [U1, U2] = ["u1-add-the-note", "u2-show-the-note"];
// The store's own check, called straight: refused with this reason, and nothing written.
const call = (f: Rig, { direction = "q-dir", member = "thinker", id = "plan-note", plan = f.plan } = {}) => f.ss(["self-start-plan", id, "thinker", "true", "Approve?", "", "approved", "small", "approved|changes", "Approve?", "[]",
  '{"plan_approval":true}', "", plan, JSON.stringify({ line: LINE, direction, plan })], member);
function refused(f: Rig, why: string, o: Parameters<typeof call>[1] = {}, rows = 0) {
  const r = call(f, o);
  expect(r.err).toContain(`self-start-plan: ${why}`);
  expect(r.code).toBe(1);
  expect(f.decisions()).toHaveLength(rows);
}
// The operator approves the plan again on the board, and the Thinker hands it over.
function approveAgain(f: Rig, at: number) {
  expect(f.approval([], { at }).out).not.toContain("STARTED BY ITSELF");
  f.s.db.run("UPDATE questions SET status = 'answered', answer = 'approved', answered_via = 'board', answered_at = ? WHERE id = 'plan-note' AND status = 'open'", [at]);
  return f.ss(["approve-plan", f.plan], "thinker", at + 1);
}

test("every condition holds: approved via self, one self-start row, and the handoff never says the operator approved it", () => {
  const f = rig();
  f.pick("q-dir");
  expect(f.start().out).toContain("STARTED BY ITSELF: plan-note");
  expect(f.question("plan-note")).toMatchObject({ status: "answered", answer: "approved", answered_via: "self" });
  expect(f.approved()).toEqual([f.plan]);
  expect(f.decisions()).toEqual([expect.objectContaining({ kind: "self-start", question: "plan-note", why: LINE, verdict: null, plan: "shop/squads/feat-note-plan.md" })]);
  expect(f.handoff().code).toBe(0);
  const framing = JSON.parse(f.ss(["get"]).out).framing;
  for (const text of [f.sent(), framing]) {
    expect(text).toContain("started by itself");
    expect(text).toContain('"Where does the note go?: on the page" (q-dir)');
    expect(text).not.toMatch(/operator approved/i);
  }
});

test("an answer through an MCP client is the operator's too", () => {
  const f = rig();
  f.pick("q-dir", "mcp:phone");
  expect(f.start().out).toContain("STARTED BY ITSELF");
});

test("the setting is off as shipped, and off by name: the same call asks the operator and saves why", () => {
  for (const setting of [null, "off"] as const) {
    const f = rig({ setting });
    f.pick("q-dir");
    asked(f, f.start(), "plan_self_start is off for shop");
  }
});

test("the setting has no environment override: a Thinker's own shell cannot switch it on", () => {
  const f = rig({ setting: "off" }), env = { DS_LIMIT_PLAN_SELF_START: "on" };
  f.pick("q-dir");
  expect(f.ds(["config", "get", "shop", "limits.conf", "plan_self_start"], "thinker", env).out).not.toMatch(/\bon\b/);
  // The operator's own views say what the store reads, not what a shell says.
  const shown = f.ds(["limits-ts", "show", "--json", "shop"], "", env);
  expect(shown.out).toContain('"plan_self_start"');
  expect(JSON.parse(shown.out).limits.find((l: { key: string }) => l.key === "plan_self_start")).toMatchObject({ value: "off", source: "override" });
  f.s.db.run("INSERT INTO config (project, file, key, value, observed_at) VALUES ('', 'limits.conf', 'plan_self_start', 'off', 1)");
  process.env.DS_LIMIT_PLAN_SELF_START = "on";
  try {
    expect(limitsJson("shop", f.root)!.limits.find((l) => l.key === "plan_self_start")).toMatchObject({ value: "off", source: "override" });
  } finally { delete process.env.DS_LIMIT_PLAN_SELF_START; }
  asked(f, f.start("q-dir", { env }), "plan_self_start is off for shop");
});

const FOUR = [1, 2, 3, 4].map((n) => `U${n} — Step ${n} — deps: none — Tier: standard`);
test("a plan that is not small, plain and new is not started", () => {
  const plans: [PlanParts, string][] = [
    [{ units: FOUR }, "the plan has 4 units, more than 3"],
    [{ units: [UNITS[0]!, "U2 — Show it — deps: none — Tier: hard"] }, "U2 is a hard unit"],
    [{ units: ["U1 — Add it — deps: none — Tier: standard — Merge: person"] }, "U1 needs a person's approval to merge"],
    [{ units: ["U1 — Add it — deps: none — Tier: easy"] }, "the plan does not parse: "],
    [{ units: [] }, "the plan has no unit lines"],
    [{ risky: "the old notes go. Else nothing." }, "the plan's \"Risky or can't be undone\" line does not begin with \"nothing\""],
    [{ risky: "nothingness aside, the old notes go." }, "the plan's \"Risky or can't be undone\" line does not begin with \"nothing\""],
    [{ extra: "## Revisions\n\n### Rev 2 — 2027-01-15 — one more page" }, "the plan has a \"## Revisions\" section"],
  ];
  const f = rig();
  f.pick("q-dir");
  for (const [parts, why] of plans) { writeFileSync(f.plan, planText(parts)); refused(f, why); }
  expect(f.approved()).toEqual([]);
  writeFileSync(f.plan, planText({ units: FOUR.slice(0, 3) }));   // three standard units is still small
  expect(call(f).code).toBe(0);
  expect(f.approved()).toEqual([f.plan]);
});

test("a direction the operator did not answer on the board starts nothing", () => {
  const f = rig();
  for (const via of ["afk", "terminal", "picker", "reality", "self"] as const) {
    f.pick(`q-${via}`, via);
    refused(f, `the operator did not answer 'q-${via}' on the board (it was closed via ${via})`, { direction: `q-${via}` });
  }
  f.pick("q-open", null);
  refused(f, "the direction question 'q-open' is not answered", { direction: "q-open" });
  refused(f, "there is no answered question 'q-none' in this squad", { direction: "q-none" });
  f.pick("plan-other", "board", { plan_approval: true, doc_path: "shop/squads/feat-other-plan.md" });
  refused(f, "'plan-other' is itself a plan approval", { direction: "plan-other" });
});

test("a direction starts one plan, and a started plan does not start twice", () => {
  const f = rig();
  f.pick("q-dir"); f.pick("q-two");
  expect(call(f).code).toBe(0);
  const plan = f.plan.replace("feat-note", "feat-more");
  writeFileSync(plan, planText());
  refused(f, "'q-dir' already started another plan", { id: "plan-more", plan }, 1);
  refused(f, "the plan was approved before", { direction: "q-two" }, 1);
});

test("a plan the operator was already asked about is asked again, not started", () => {
  const f = rig();
  f.pick("q-dir");
  expect(f.approval([]).code).toBe(0);
  asked(f, f.start(), "the operator was already asked to approve this plan");
});

test("an lfg squad and AFK keep their own rules, and only the squad's Thinker starts a plan", () => {
  const f = rig();
  f.pick("q-dir");
  for (const member of ["lead", "builder-u1", ""]) refused(f, "only the feat Thinker starts its own plan", { member });
  expect(f.ds(["afk", "shop", "on"]).code).toBe(0);
  refused(f, "AFK is on, which has its own rules");
  const g = rig({ autonomy: "lfg" });
  g.pick("q-dir");
  refused(g, "the squad runs in lfg");
});

test("no role writes the operator's board answer", () => {
  const f = rig();
  f.pick("q-dir", null);
  const r = f.ss(["resolve-question", "q-dir", "--answer", "on the page", "--via", "board"], "thinker");
  expect(r.code).toBe(1);
  expect(r.err).toContain("--via board is the operator's own answer");
  expect(f.question("q-dir")).toMatchObject({ status: "open" });
});

test("--self-start and --direction go together, on a plan approval only", () => {
  const f = rig();
  f.pick("q-dir");
  expect(f.approval(["--self-start", LINE]).code).toBe(2);
  expect(f.approval(["--direction", "q-dir"]).code).toBe(2);
  const notes = f.plan.replace("-plan.md", ".md");
  writeFileSync(notes, "# Notes\n");
  expect(f.approval(["--self-start", LINE, "--direction", "q-dir"], { id: "q-other", doc: notes }).err).toContain("--self-start goes with a plan approval");
  expect(f.decisions()).toEqual([]);
});

test("nothing waits for OK: both PRs merge while the card is unanswered", async () => {
  const f = await started();
  f.pr(U1, 7); f.pr(U2, 8);
  expect(f.decisions()[0]!.verdict).toBeNull();
  expect(await f.prActions(T + 20)).toEqual([`merge ${U1}`, `merge ${U2}`]);
});

test("OK, Dismiss and a closed card release nothing and stop nothing", async () => {
  for (const said of ["OK", "dismiss"]) {
    const f = await started();
    f.press(f.cards()[0]!, said);
    await f.tick(T + 100);
    expect(f.decisions()[0]).toMatchObject({ verdict: "keep" });
    expect(f.cards()).toEqual([]);
    expect(f.approved()).toEqual([f.plan]);
    expect(f.builders().map((b) => b.want)).toEqual(["running", "running"]);
  }
});

test("Stop it: queued Builders are dropped and never start; the approval is gone; Lead and Thinker are told", async () => {
  const f = await started();
  await stopped(f);
  expect(f.approved()).toEqual([]);
  // Taken back by the press itself, not by the retry of a failed one.
  expect(f.s.db.query("SELECT count(*) AS n FROM requests WHERE kind = 'plan-revoke'").get()).toEqual({ n: 0 });
  for (const at of [T + 200, T + 4000]) {
    await f.tick(at);
    expect(f.builders().map((b) => b.want)).toEqual(["gone", "gone"]);
  }
  const mail = f.s.db.query("SELECT to_role, subject, body FROM messages WHERE to_role IN ('lead', 'thinker') ORDER BY to_role").all() as { to_role: string; subject: string; body: string }[];
  expect(mail.map((m) => m.to_role)).toEqual(["lead", "thinker"]);
  expect(mail[0]!.subject).toContain("Plan approval taken back: feat-note-plan.md");
  expect(mail[1]!.body).toContain("The operator stopped feat-note-plan.md, which started by itself");
  expect(mail[1]!.body).not.toContain("afk settled");
});

test("Stop it pauses a running Builder with its work kept and holds the open PRs, in lfg and after ds afk settled too", async () => {
  const f = await started();
  f.pr(U1, 7); f.pr(U2, 8, { armed: true });
  await stopped(f);
  expect(f.pauses()).toEqual([U1, U2]);
  expect(f.builders().map((b) => [b.want, b.status])).toEqual([["running", "running"], ["running", "running"]]);
  // The PR armed before the stop gets its switch-off; neither merges.
  expect(await f.prActions(T + 120)).toEqual([`disarm ${U2}`]);
  const settled = f.ds(["afk", "settled", "shop", "feat", "plan-note"], "thinker");
  expect(settled.code).not.toBe(0);
  expect(settled.err).toContain("is a plan that started by itself, not an AFK decision");
  expect(f.decisions()[0]!.settled_at).toBeNull();
  f.s.db.run("UPDATE squads SET autonomy = 'lfg', doc = json_set(doc, '$.autonomy', 'lfg') WHERE project = 'shop' AND topic = 'feat'");
  expect(JSON.parse(f.ss(["get"]).out).autonomy).toBe("lfg");
  expect((await f.prActions(T + 240)).filter((a) => a.startsWith("merge"))).toEqual([]);
  expect(heldUnits(f.s, "shop").map((h) => h.slug)).toEqual([U1, U2]);
});

test("the switch-off is not dropped as stale while the stop stands, and is once it ended", async () => {
  const f = await started();
  f.pr(U2, 8, { armed: true });
  await stopped(f);
  const [a] = await f.prTick(T + 120);
  expect(a).toMatchObject({ kind: "merge-disarm", payload: { unit: U2 } });
  const stale = () => disarm.stale!(a!, { store: f.s, now: T + 400 } as unknown as Exec);
  expect(stale()).toBe(false);
  expect(approveAgain(f, T + 300).code).toBe(0);
  expect(stale()).toBe(true);
});

test("after a stop no role approves the plan again; the operator's approval on the board releases it", async () => {
  const f = await started();
  f.pr(U1, 7); f.pr(U2, 8);
  await stopped(f);
  for (const member of ["lead", "thinker"]) {
    const r = f.ss(["approve-plan", f.plan], member, T + 200);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the operator stopped this plan");
  }
  expect(f.approved()).toEqual([]);
  expect(approveAgain(f, T + 300).code).toBe(0);
  expect(f.decisions()[0]).toMatchObject({ verdict: "change", settled_at: T + 301 });
  await f.tick(T + 400);
  expect(f.pauses()).toEqual([]);
  expect(await f.prActions(T + 420)).toEqual([`merge ${U1}`, `merge ${U2}`]);
});

test("a self-started plan whose file changed needs the operator's approval", () => {
  const f = rig();
  f.pick("q-dir");
  expect(f.start().code).toBe(0);
  expect(f.ss(["approve-plan", f.plan], "thinker").code).toBe(0);   // unchanged: the handoff's own call
  writeFileSync(f.plan, planText({ units: FOUR }));
  const r = f.ss(["approve-plan", f.plan], "thinker");
  expect(r.code).toBe(1);
  expect(r.err).toContain("its file changed since");
  expect(readFileSync(f.plan.replace(/\.md$/, ".approved.md"), "utf8")).toBe(planText());
});

test("Seen on the AFK list never hides a stopped plan", async () => {
  const f = await started();
  await stopped(f);
  afkSeen(f.s, "shop", Number(f.decisions()[0]!.id), T + 200);
  expect(f.decisions()[0]!.seen_at).toBeNull();
  await f.tick(T + 210);
  expect(f.cards().map((c) => c.kind)).toEqual(["plan_stopped"]);
});

const board = (f: Rig, at: number, answer = "approved", via = "board") => {
  f.approval([], { at });
  f.s.db.run("UPDATE questions SET status = 'answered', answer = ?, answered_via = ?, answered_at = ? WHERE id = 'plan-note' AND status = 'open'", [answer, via, at]);
};
test("a self-started plan whose approval was taken back on the board waits for the operator, edited or not", async () => {
  for (const edited of [false, true]) {
    const f = await started();
    f.s.request("plan-revoke", { plan: basename(f.plan), why: "wait" }, { project: "shop", squad: "feat", by: "board" });
    await f.tick(T + 100);
    expect(f.approved()).toEqual([]);
    if (edited) writeFileSync(f.plan, planText({ units: FOUR }));
    for (const member of ["lead", "thinker"]) {
      const r = f.ss(["approve-plan", f.plan], member, T + 200);
      expect(r.err).toContain("its approval was taken back");
      expect(r.code).toBe(1);
    }
    expect(f.approved()).toEqual([]);
    board(f, T + 300);
    expect(f.ss(["approve-plan", f.plan], "thinker", T + 301).code).toBe(0);
    expect(f.approved()).toEqual([f.plan]);
  }
});

test("only the operator's own \"approved\" releases a stopped plan", async () => {
  const f = await started();
  await stopped(f);
  let at = T + 200;
  for (const [answer, via] of [["changes", "board"], ["approved", "terminal"], ["approved", "afk"], ["approved", "self"]] as const) {
    board(f, at += 10, answer, via);
    const r = f.ss(["approve-plan", f.plan], "thinker", at + 1);
    expect(r.err).toContain("the operator stopped this plan");
    expect(r.code).toBe(1);
  }
  expect(f.decisions()[0]!.settled_at).toBeNull();
});

test("while AFK is on a Thinker cannot decide a stopped plan's approval itself", async () => {
  const f = await started();
  await stopped(f);
  expect(f.approval([], { at: T + 200 }).code).toBe(0);
  expect(f.ds(["afk", "shop", "on"]).code).toBe(0);
  const r = f.approval(["--afk-risk", "medium", "--risk-why", "one page"], { at: T + 300 });
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("the operator stopped this plan");
  expect(f.approved()).toEqual([]);
});

test("an edited self-started plan does not register past the size limits", () => {
  const f = rig();
  f.pick("q-dir");
  expect(f.start().code).toBe(0);
  writeFileSync(f.plan, planText({ units: FOUR }));
  const r = f.register();
  expect(r.err).toContain("its file changed since");
  expect(r.code).toBe(1);
  expect(f.slugs()).toEqual([]);
});

test("the plan that starts is the one the question links", () => {
  const f = rig();
  f.pick("q-dir");
  const other = f.plan.replace("feat-note", "feat-other");
  writeFileSync(other, planText());
  const r = f.ss(["self-start-plan", "plan-note", "thinker", "true", "Approve?", "", "approved", "small", "approved|changes", "Approve?", "[]",
    '{"plan_approval":true}', "", other, JSON.stringify({ line: LINE, direction: "q-dir", plan: f.plan })], "thinker");
  expect(r.err).toContain("the question's plan file is not the plan to start");
  expect(f.approved()).toEqual([]);
});

test("Stop it tells the Lead who stopped it, and not to approve it", async () => {
  const f = await started();
  await stopped(f);
  const { body } = f.s.db.query("SELECT body FROM messages WHERE to_role = 'lead'").get() as { body: string };
  expect(body).toContain("the operator stopped this plan, which had started by itself");
  expect(body).not.toContain("approve-plan");
});

test("a stop holds its own plan's PRs only", async () => {
  const f = await started();
  f.pr(U1, 7); f.pr(U2, 8);
  f.s.db.run("UPDATE units SET plan = 'shop/squads/feat-other-plan.md' WHERE slug = ?", [U2]);
  await stopped(f);
  expect(heldUnits(f.s, "shop").map((h) => h.slug)).toEqual([U1]);
  expect(await f.prActions(T + 120)).toEqual([`merge ${U2}`]);
});

test("a take-back that failed runs again until the plan is no longer approved", async () => {
  const f = await started();
  f.s.db.run("CREATE TRIGGER no_take_back BEFORE UPDATE ON squads WHEN NEW.doc LIKE '%revoked_plans%' BEGIN SELECT RAISE(ABORT, 'not now'); END");
  f.press(f.cards()[0]!, "Stop it");
  await f.tick(T + 100);
  expect(f.approved()).toEqual([f.plan]);
  f.s.db.run("DROP TRIGGER no_take_back");
  for (const at of [T + 400, T + 1200, T + 4000]) await f.tick(at);
  expect(f.approved()).toEqual([]);
  expect(f.builders().map((b) => b.want)).toEqual(["gone", "gone"]);
  // Approved again by the operator, it stays approved.
  expect(approveAgain(f, T + 5000).code).toBe(0);
  await f.tick(T + 5100);
  expect(f.approved()).toEqual([f.plan]);
});

test("no squad role answers the card or switches the setting on; the operator does both", async () => {
  const f = await started();
  const id = String(f.cards()[0]!.id);
  const press = ["nudge", "dismiss", "--project", "shop", "--json", JSON.stringify({ id, answer: "OK" })];
  for (const member of ["lead", "thinker"]) {
    const r = f.ds(press, member);
    expect(r.err).toContain("a squad role cannot answer the card of a plan that started by itself");
    expect(r.code).toBe(2);
  }
  const row = () => (f.s.db.query("SELECT value FROM config WHERE project = 'shop' AND key = 'plan_self_start'").get() as { value: string } | null)?.value;
  for (const args of [["config", "set", "shop", "limits.conf", "plan_self_start", "off"], ["config", "rm", "shop", "limits.conf", "plan_self_start"], ["config", "reset", "shop", "limits.conf"],
    ["nudge", "limits", "--project", "shop", "--json", '{"action":"set","key":"plan_self_start","value":"off"}']]) {
    const r = f.ds(args, "thinker");
    expect(r.err).toContain("a squad role");
    expect(r.code).toBe(2);
    expect(row()).toBe("on");
  }
  expect(f.run([join(ROOT, "bin", "commands", "limits.sh"), "set", "shop", "plan_self_start", "off"], "thinker").code).toBe(2);
  expect(f.ds(["config", "set", "shop", "limits.conf", "auto_merge", "off"], "thinker").code).toBe(0);
  expect(row()).toBe("on");
  expect(f.ds(["config", "set", "shop", "limits.conf", "plan_self_start", "off"]).code).toBe(0);
  expect(row()).toBe("off");
});

test("a held PR whose row GitHub no longer lists as open holds the Stopped card no longer", async () => {
  const f = await started();
  f.pr(U1, 7);
  await stopped(f);
  expect(f.cards()[0]!.options).toEqual([]);
  f.s.db.run("UPDATE observed_prs SET gone_at = ? WHERE pr = 7", [T + 200]);
  await f.tick(T + 210);
  expect(f.cards()[0]!.options).toEqual(["OK"]);
});

test("an MCP client answers a card with its own words only", async () => {
  const f = await started();
  f.pr(U1, 7);
  const answer = (said: string) => callTool("answer", { project: "shop", squad: "_studio", id: String(f.cards()[0]!.id), answer: said }, { via: "mcp:phone", readOnly: false, root: f.root }) as { isError?: boolean; content: unknown };
  const filed = () => (f.s.db.query("SELECT count(*) AS n FROM requests WHERE kind = 'dismiss'").get() as { n: number }).n;
  for (const said of ["stop", "please stop it", "ok?"]) {
    const r = answer(said);
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain("answer OK or Stop it");
  }
  expect(filed()).toBe(0);
  // The same words from anywhere else leave the card up too.
  const typed = f.press(f.cards()[0]!, "please stop it");
  await f.tick(T + 50);
  expect(typed()).toMatchObject({ spend_refused: "answer OK or Stop it" });
  expect(f.decisions()[0]!.verdict).toBeNull();
  expect(answer(" stop IT ").isError).toBeFalsy();
  await f.tick(T + 100);
  expect(f.decisions()[0]!.verdict).toBe("change");
  const held = answer("OK");
  expect(held.isError).toBe(true);
  expect(JSON.stringify(held.content)).toContain("a PR of the stopped plan is still held");
});
