// main-health.test.ts — the default branch's health and its card: what observers/main-health.ts keeps of made-up runs,
// when reconcilers/main-red.ts raises the card and whom it tells, what each answer does, and when the card goes.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { parseRuns, type BranchRun } from "../../bin/loop/observers/github.ts";
import { mainHealthObserver } from "../../bin/loop/observers/main-health.ts";
import { answerMain, mainCardOf, mainOf } from "../../bin/loop/squad/main-health.ts";
import { HOUR, mainRedFixture, MIN, NIGHTLY, run, T, TESTS } from "./main-red-fixture.ts";

const REPO = "acme/shop";
const open: ReturnType<typeof mainRedFixture>[] = [];
afterEach(() => { for (const f of open.splice(0)) { f.s.close(); rmSync(f.dir, { recursive: true, force: true }); } });
const fixture = (squads = [{ project: "shop", topic: "feat", repo: REPO }]) => { const f = mainRedFixture(squads); open.push(f); return f; };
const health = (f: ReturnType<typeof mainRedFixture>, workflow = TESTS) => mainOf(f.s, `${REPO}|${workflow}`)!.health;
const GREEN = run(1, "success", T - HOUR), RED = run(2, "failure", T - MIN), RED2 = run(3, "failure", T);

/** Main red by two failed runs, its first card up. */
async function red(squads?: Parameters<typeof mainRedFixture>[0]) {
  const f = fixture(squads);
  f.set(REPO, [RED2, RED, GREEN]);
  await f.tick(T);
  return f;
}

/** A squad on the repo that comes up later, with its Lead. */
function lead(f: ReturnType<typeof mainRedFixture>, topic: string, member = {}, squad = {}) {
  f.s.upsert("squads", { project: "shop", topic }, { status: "running", repo: `path:/${REPO}`, doc: "{}", observed_at: T, updated_at: T, ...squad });
  f.s.upsert("members", { project: "shop", wt: `wt-${topic}` }, { squad: topic, role: "lead", suffix: "", status: "active", observed_at: T, updated_at: T, ...member });
}

describe("when the card comes", () => {
  test("two failed runs in a row raise one card, and more polls and failures no second one", async () => {
    const f = await red();
    expect(f.cards("shop")).toHaveLength(1);
    const [card] = f.cards("shop");
    expect(card).toMatchObject({ kind: "main_red", title: "Main is red: tests", options: ["Start a fix", "Someone else has it", "Ignore until green"], acts_on_answer: true });
    expect(String(card!.question)).toContain("failed twice in a row. First bad commit: c0ffee2. Run: https://github.com/acme/shop/actions/runs/3");
    await f.tick(T + 5 * MIN);
    f.set(REPO, [run(4, "failure", T + 9 * MIN), RED2, RED, GREEN]);
    await f.tick(T + 10 * MIN);
    await f.tick(T + 30 * HOUR);
    expect(f.cards("shop").map((c) => c.id)).toEqual([card!.id]);
  });

  test("one failed run raises it once it was the newest for 45 minutes", async () => {
    const f = fixture();
    f.set(REPO, [RED, GREEN]);
    await f.tick(T);
    await f.tick(T + 43 * MIN);
    expect(f.cards("shop")).toHaveLength(0);
    await f.tick(T + 48 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
    expect(String(f.cards("shop")[0]!.question)).toContain("no run has passed for 45 minutes");
  });

  test("a failed read does not let the 45 minutes pass, and keeps what was read", async () => {
    const f = fixture();
    f.set(REPO, [RED, GREEN]);
    await f.tick(T);
    f.set(REPO, null);
    await f.tick(T + 2 * HOUR);
    expect(f.cards("shop")).toHaveLength(0);
    expect(health(f).spell?.run).toBe(2);
    expect(f.s.get("episodes", { project: "", subject: REPO, kind: "main-read" })).toMatchObject({ count: 1, observed_at: T });
  });

  test("a workflow never seen green raises none", async () => {
    const f = fixture();
    f.set(REPO, [RED2, RED]);
    await f.tick(T);
    await f.tick(T + 2 * HOUR);
    expect(health(f)).toMatchObject({ seen: false, last: { id: 3, ok: false } });
    expect(f.cards("shop")).toHaveLength(0);
    expect(f.told()).toEqual([]);
  });

  test("runs by hand, cancelled and skipped runs count for nothing, a scheduled one does", async () => {
    const f = fixture();
    f.set(REPO, [run(6, "failure", T, { event: "workflow_dispatch" }), run(5, "cancelled", T), run(4, "skipped", T), RED, GREEN]);
    await f.tick(T);
    expect(health(f)).toMatchObject({ last: { id: 2 }, spell: { twice: false } });
    expect(f.cards("shop")).toHaveLength(0);
    f.set(REPO, [run(8, "timed_out", T, { event: "schedule" }), RED, GREEN]);
    await f.tick(T + 5 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
  });

  test("each workflow has its own card, on the first project by label with an open squad in the repo", async () => {
    const f = fixture([{ project: "aaa", topic: "old", repo: REPO, status: "closed" }, { project: "shop", topic: "feat", repo: REPO }, { project: "site", topic: "feat", repo: REPO }]);
    const nightly = { name: "nightly", workflow: NIGHTLY, event: "schedule" };
    f.set(REPO, [run(13, "failure", T, nightly), run(12, "failure", T, nightly), run(11, "success", T, nightly), RED2, RED, GREEN]);
    await f.tick(T);
    expect(f.cards("shop").map((c) => c.title).sort()).toEqual(["Main is red: nightly", "Main is red: tests"]);
    expect([f.cards("aaa"), f.cards("site")]).toEqual([[], []]);
    expect(f.reads).toEqual(["acme/shop@main"]);
  });
});

describe("when the card goes", () => {
  test("a green run clears it, and the next break is a new spell with its own card", async () => {
    const f = await red(), first = f.cards("shop")[0]!.id;
    f.set(REPO, [run(4, "success", T + MIN), RED2, RED, GREEN]);
    await f.tick(T + 5 * MIN);
    expect(f.cards("shop")).toHaveLength(0);
    f.set(REPO, [run(6, "failure", T + 9 * MIN), run(5, "failure", T + 8 * MIN), run(4, "success", T + MIN)]);
    await f.tick(T + 10 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
    expect(f.cards("shop")[0]!.id).not.toBe(first);
  });

  test("a green and a new break between two reads start a new spell", async () => {
    const f = await red();
    f.set(REPO, [run(5, "failure", T + 4 * MIN), run(4, "success", T + MIN), RED2, RED, GREEN]);
    await f.tick(T + 5 * MIN);
    expect(health(f).spell).toMatchObject({ run: 5, sha: "c0ffee5", twice: false });
    expect(f.cards("shop")).toHaveLength(0);
  });

  test("the newest run going again ends nothing until it is over; passing then ends the spell", async () => {
    const f = await red();
    f.set(REPO, [RED, GREEN]);
    await f.tick(T + 5 * MIN);
    expect(health(f).last.id).toBe(3);
    expect(f.cards("shop")).toHaveLength(1);
    f.set(REPO, [run(3, "success", T + 9 * MIN), RED, GREEN]);
    await f.tick(T + 10 * MIN);
    expect(f.cards("shop")).toHaveLength(0);
  });

  test("a failed re-run of the newest run does not restart its 45 minutes", async () => {
    const f = fixture();
    f.set(REPO, [RED, GREEN]);
    await f.tick(T);
    f.set(REPO, [{ ...RED, at: T + 40 * MIN, attempt: 2 }, GREEN]);
    await f.tick(T + 48 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
  });
});

describe("what is kept between reads", () => {
  test("a green run that fails when it is run again starts a spell with that run", async () => {
    const f = fixture();
    f.set(REPO, [run(3, "success", T), RED, GREEN]);
    await f.tick(T);
    f.set(REPO, [run(3, "failure", T + 4 * MIN, { attempt: 2 }), RED, GREEN]);
    await f.tick(T + 5 * MIN);
    expect(health(f).spell).toMatchObject({ run: 3, twice: false });
    expect(f.cards("shop")).toHaveLength(0);
    await f.tick(T + 50 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
  });

  test("a green run that fails when it is run again is the first failure, also with a newer one read at once", async () => {
    const f = fixture();
    f.set(REPO, [run(3, "success", T), RED, GREEN]);
    await f.tick(T);
    f.set(REPO, [run(4, "failure", T + 4 * MIN), run(3, "failure", T + 3 * MIN, { attempt: 2 }), RED, GREEN]);
    await f.tick(T + 5 * MIN);
    expect(health(f).spell).toMatchObject({ run: 3, twice: true });
    expect(f.cards("shop")).toHaveLength(1);
  });

  test("a workflow stays known as seen green when its green run is no longer among the runs read", async () => {
    const f = fixture();
    f.set(REPO, [GREEN]);
    await f.tick(T);
    f.set(REPO, [RED2, RED]);
    await f.tick(T + 5 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
  });

  test("failures from before a green run that dropped out do not count", async () => {
    const f = fixture(), older = [run(3, "failure", T - 2 * MIN), run(2, "failure", T - 3 * MIN)];
    f.set(REPO, [run(5, "success", T), ...older]);
    await f.tick(T);
    f.set(REPO, [run(6, "failure", T + 4 * MIN), ...older]);
    await f.tick(T + 5 * MIN);
    expect(health(f).spell).toMatchObject({ run: 6, twice: false });
  });

  test("a second failure counts when the first is no longer among the runs read", async () => {
    const f = fixture();
    f.set(REPO, [RED, GREEN]);
    await f.tick(T);
    f.set(REPO, [RED2]);
    await f.tick(T + 5 * MIN);
    expect(f.cards("shop")).toHaveLength(1);
  });

  test("a repo that cannot be settled counts as a failed read and does not hold up another", async () => {
    const f = fixture([{ project: "aaa", topic: "feat", repo: "acme/aaa" }, { project: "shop", topic: "feat", repo: REPO }]);
    f.set("acme/aaa", [null as never]);
    f.set(REPO, [RED2, RED, GREEN]);
    await f.tick(T);
    expect(f.cards("shop")).toHaveLength(1);
    expect(f.s.get("episodes", { project: "", subject: "acme/aaa", kind: "main-read" })).toMatchObject({ count: 1, next_at: T + 5 * MIN });
    expect(f.reads).toHaveLength(2);
  });

  test("a slow read is applied on a later tick, as of when it was asked", async () => {
    const f = fixture();
    let land = (_: BranchRun[]) => {}, reads = 0;
    const slow = mainHealthObserver({ runs: () => { reads++; return new Promise((r) => { land = r; }); }, budgetMs: 5 });
    const observe = (now: number) => slow.run({ store: f.s, now, project: "", exec: null as never } as never);
    await observe(T);
    await observe(T + 5);
    expect([reads, mainOf(f.s, `${REPO}|${TESTS}`)]).toEqual([1, null]);
    land([GREEN]);
    await Bun.sleep(5);
    await observe(T + 10);
    expect(mainOf(f.s, `${REPO}|${TESTS}`)?.read).toBe(T);
  });

  test("a spell's card moves to the next project when its own has no squad in the repo any more", async () => {
    const f = await red([{ project: "shop", topic: "feat", repo: REPO }, { project: "site", topic: "feat", repo: REPO }]);
    expect(f.cards("site")).toHaveLength(0);
    f.s.db.run("DELETE FROM squads WHERE project = 'shop'");
    await f.tick(T + 5 * MIN);
    expect(f.cards("site")).toHaveLength(1);
  });
});

describe("the answers", () => {
  test("Start a fix files one squad with the workflow, the run and the first bad commit, and no more cards", async () => {
    const f = await red();
    f.answer("shop", f.cards("shop")[0]!.id, "Start a fix");
    await f.tick(T + MIN);
    await f.tick(T + 30 * HOUR);
    expect(f.starts()).toHaveLength(1);
    expect(f.starts()[0]).toMatchObject({ project: "shop", slug: "fix-main-tests", type: "feature", start: "fix" });
    for (const said of ['the workflow "tests" fails on main of acme/shop', "First bad commit: c0ffee2\n", "First failed run: https://github.com/acme/shop/actions/runs/2\n", "Newest failed run: https://github.com/acme/shop/actions/runs/3\n"])
      expect(f.starts()[0].framing).toContain(said);
    expect(f.cards("shop")).toHaveLength(0);
  });

  test("an answer handled twice starts one squad, and the fix of a later spell gets a name of its own", async () => {
    const f = await red(), first = String(f.cards("shop")[0]!.id), card = mainCardOf(f.cards("shop")[0]!)!;
    expect(answerMain(f.s, "shop", card, "start a fix", T, "board")).toMatchObject({ main: "fix", squad: "fix-main-tests" });
    expect(answerMain(f.s, "shop", card, "start a fix", T, "board")).toEqual({ main: "it was answered" });
    expect(f.starts()).toHaveLength(1);
    f.s.upsert("squads", { project: "shop", topic: "fix-main-tests" }, { status: "running", doc: "{}", observed_at: T, updated_at: T });
    f.set(REPO, [run(6, "failure", T + 9 * MIN), run(5, "failure", T + 8 * MIN), run(4, "success", T + MIN)]);
    await f.tick(T + 10 * MIN);
    expect(f.cards("shop").map((c) => c.id === first)).toEqual([false]);
    f.answer("shop", f.cards("shop")[0]!.id, "Start a fix");
    await f.tick(T + 11 * MIN);
    expect(f.starts().map((q) => q.slug)).toEqual(["fix-main-tests", "fix-main-tests-2"]);
  });

  for (const said of ["Someone else has it", ""]) {
    test(`${said || "Dismiss"}: no card for 24 hours, then one reminder, and nothing more this spell`, async () => {
      const f = await red();
      f.answer("shop", f.cards("shop")[0]!.id, said);
      await f.tick(T + MIN);
      f.set(REPO, [run(4, "failure", T + HOUR), RED2, RED, GREEN]);
      await f.tick(T + 23 * HOUR);
      expect(f.cards("shop")).toHaveLength(0);
      await f.tick(T + 25 * HOUR);
      expect(f.cards("shop").map((c) => c.title)).toEqual(["Main is still red: tests"]);
      expect(f.cards("shop")[0]).toMatchObject({ kind: "main_red", options: ["Start a fix", "Someone else has it", "Ignore until green"] });
      f.answer("shop", f.cards("shop")[0]!.id, said);
      await f.tick(T + 26 * HOUR);
      await f.tick(T + 60 * HOUR);
      expect(f.cards("shop")).toHaveLength(0);
      expect(f.starts()).toEqual([]);
    });
  }

  test("no reminder once main is green, and an open reminder goes with a green run", async () => {
    const passed = await red();
    passed.answer("shop", passed.cards("shop")[0]!.id, "Someone else has it");
    await passed.tick(T + MIN);
    passed.set(REPO, [run(4, "success", T + HOUR), RED2, RED]);
    await passed.tick(T + 25 * HOUR);
    expect(passed.cards("shop")).toHaveLength(0);

    const f = await red();
    f.answer("shop", f.cards("shop")[0]!.id, "Someone else has it");
    await f.tick(T + MIN);
    await f.tick(T + 25 * HOUR);
    expect(f.cards("shop")).toHaveLength(1);
    f.set(REPO, [run(4, "success", T + 25 * HOUR), RED2, RED]);
    await f.tick(T + 26 * HOUR);
    expect(f.cards("shop")).toHaveLength(0);
  });

  test("the reminder's Start a fix still starts a squad", async () => {
    const f = await red();
    f.answer("shop", f.cards("shop")[0]!.id, "Someone else has it");
    await f.tick(T + MIN);
    await f.tick(T + 25 * HOUR);
    f.answer("shop", f.cards("shop")[0]!.id, "Start a fix");
    await f.tick(T + 26 * HOUR);
    expect(f.starts()).toHaveLength(1);
  });

  test("Ignore until green: no card, no reminder, until the workflow was green and broke again", async () => {
    const f = await red();
    f.answer("shop", f.cards("shop")[0]!.id, "Ignore until green");
    await f.tick(T + MIN);
    await f.tick(T + 30 * HOUR);
    expect(f.cards("shop")).toHaveLength(0);
    expect(health(f).spell?.stage).toBe("ignore");
    lead(f, "late");
    await f.tick(T + 30 * HOUR + 10 * MIN);
    expect(f.told()).toEqual(["shop/feat", "shop/late"]);
    f.set(REPO, [run(4, "success", T + 31 * HOUR), RED2]);
    await f.tick(T + 31 * HOUR);
    f.set(REPO, [run(6, "failure", T + 32 * HOUR), run(5, "failure", T + 32 * HOUR), run(4, "success", T + 31 * HOUR)]);
    await f.tick(T + 32 * HOUR);
    expect(f.cards("shop")).toHaveLength(1);
  });

  test("an answer that comes after the green run starts nothing", async () => {
    const f = await red(), id = f.cards("shop")[0]!.id;
    f.set(REPO, [run(4, "success", T + MIN), RED2, RED]);
    f.s.upsert("episodes", { project: "", subject: REPO, kind: "main-read" }, { next_at: T });
    f.answer("shop", id, "Start a fix");
    await f.tick(T + 2 * MIN);
    const { result } = f.s.db.query("SELECT result FROM requests WHERE kind = 'dismiss'").get() as { result: string };
    expect(result).toContain("main is green again");
    expect(f.starts()).toEqual([]);
    expect(f.cards("shop")).toHaveLength(0);
  });
});

describe("the Leads", () => {
  test("each live Lead in the repo is told once per spell, in any project; another repo's and a closed squad's are not", async () => {
    const f = await red([{ project: "shop", topic: "feat", repo: REPO }, { project: "shop", topic: "done", repo: REPO, status: "closed" },
      { project: "site", topic: "shop-page", repo: REPO }, { project: "site", topic: "blog", repo: "acme/blog" }]);
    expect(f.told().sort()).toEqual(["shop/feat", "site/shop-page"]);
    await f.tick(T + 10 * MIN);
    expect(f.told()).toHaveLength(2);
    const { body } = f.s.db.query("SELECT body FROM messages LIMIT 1").get() as { body: string };
    expect(body).toContain("Do not ask the operator about it and do not start a fix.");
  });

  test("the squad that Start a fix started is not told, a squad that comes up during the spell is", async () => {
    const f = await red();
    f.answer("shop", f.cards("shop")[0]!.id, "Start a fix");
    await f.tick(T + MIN);
    lead(f, f.starts()[0].slug);
    lead(f, "late");
    lead(f, "gone", { status: "gone" });
    lead(f, "leaving", {}, { want: "gone" });
    await f.tick(T + 10 * MIN);
    expect(f.told()).toEqual(["shop/feat", "shop/late"]);
  });
});

test("parseRuns reads when a run finished", () => {
  const [r] = parseRuns(JSON.stringify({ workflow_runs: [{ id: 5, updated_at: "2027-01-15T08:00:00Z" }] }))!;
  expect(r!.at).toBe(T);
});
