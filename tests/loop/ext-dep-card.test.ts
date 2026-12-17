// ext-dep-card.test.ts — U46: one Studio card per waiting unit whose ext dep will not get done by itself: no such
// unit, or a GitHub PR that was closed without merging or is not found (extDepCards in
// bin/loop/reconcilers/ready.ts); it closes when the ref resolves or is dropped. The PR cases run the GitHub
// observer's targets() too, because a PR nobody asks about again can never release its unit.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { alertId } from "../../bin/loop/core/actuator.ts";
import { extDepCards } from "../../bin/loop/reconcilers/ready.ts";
import { alias, apply, poll, targets, type Gh } from "../../bin/loop/observers/github.ts";
import { extDone, extProblem, parseExtRef, prRefUrl } from "../../bin/loop/squad/ext-ref.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const SUBJECT = "extdep.missing|demo/u11-card";
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function setup(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzext-dep-card-")); temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d); stores.push(s); importJson(s, d, () => {});
  // The fixture's own unit with a dangling ref is not under test here.
  s.db.run("UPDATE units SET ext_deps = '[]' WHERE project = 'fx'");
  s.db.run("INSERT INTO units (project, squad, slug, status, deps, ext_deps, observed_at, updated_at) VALUES ('fx', 'demo', 'u11-card', 'planned', '[]', ?, 1, 1)", [JSON.stringify(["nope/u1-x"])]);
  return s;
}
// What the actuator records when it sends an action.
const settle = (s: Store, subject: string, kind: string, episode: string) =>
  s.upsert("episodes", { project: "fx", subject, kind: `action:${kind}` }, { episode_key: episode, started_at: 1, state: "sent", source: "loop", observed_at: 1 });

const text = (a: { payload: unknown }) => String((a.payload as { text: string }).text);
const title = (a: { payload: unknown }) => String((a.payload as { title: string }).title);

describe("parseExtRef", () => {
  test("a PR in either form is stored as owner/repo#n; a unit keeps its <squad>/<slug>", () => {
    for (const v of ["acme/app#12", "https://github.com/acme/app/pull/12", " https://github.com/acme/app/pull/12/ "])
      expect(parseExtRef(v)).toEqual({ kind: "pr", ref: "acme/app#12", text: "acme/app#12" });
    expect(parseExtRef("other/u1-x")).toEqual({ kind: "unit", squad: "other", slug: "u1-x", text: "other/u1-x" });
    expect(prRefUrl("acme/app#12")).toBe("https://github.com/acme/app/pull/12");
  });
  test("anything else is refused", () => {
    for (const v of ["", "nope", "a/b/c", "#12", "app#12", "acme/app#", "acme/app#x", "https://github.com/acme/app/pull/12/files", "https://github.com/acme/app/issues/12", "https://example.com/acme/app/pull/12"])
      expect([v, parseExtRef(v)]).toEqual([v, null]);
  });
});

describe("extDepCards", () => {
  test("a missing ref raises one card naming the unit and the ref, and not again once sent", () => {
    const s = setup();
    const a = extDepCards(s, "fx");
    expect(a.length).toBe(1);
    expect(a[0].kind).toBe("alert");
    expect(a[0].subject).toBe(SUBJECT);
    expect(String((a[0].payload as { text: string }).text)).toContain("u11-card");
    expect(String((a[0].payload as { text: string }).text)).toContain("nope/u1-x");
    settle(s, SUBJECT, "alert", a[0].episode);
    expect(extDepCards(s, "fx")).toEqual([]);
  });
  test("dropping the ref clears the card; a peer unit that appears clears it too", () => {
    const s = setup();
    const ep = extDepCards(s, "fx", 5)[0].episode;
    settle(s, SUBJECT, "alert", ep);
    s.db.run("UPDATE units SET ext_deps = '[]' WHERE slug = 'u11-card'");
    const c = extDepCards(s, "fx");
    expect(c.map((x) => x.kind)).toEqual(["alert-clear"]);
    expect((c[0].payload as { id: string }).id).toBe(alertId(SUBJECT, ep));
    settle(s, SUBJECT, "alert-clear", c[0].episode);
    expect(extDepCards(s, "fx")).toEqual([]);

    s.db.run("UPDATE units SET ext_deps = ? WHERE slug = 'u11-card'", [JSON.stringify(["nope/u1-x"])]);
    const again = extDepCards(s, "fx");
    expect(again.map((x) => x.kind)).toEqual(["alert"]);   // a new episode after the clear
    expect(extDepCards(s, "fx", 99)[0].episode).not.toBe(ep);
  });
  test("a ref that resolves to a live unit raises nothing", () => {
    const s = setup();
    s.db.run("INSERT INTO units (project, squad, slug, status, deps, ext_deps, observed_at, updated_at) VALUES ('fx', 'nope', 'u1-x', 'planned', '[]', '[]', 1, 1)");
    expect(extDepCards(s, "fx")).toEqual([]);
  });
});

// GitHub as the observer sees it: `pr` is acme/app#12's state, null when there is no such PR, "no repo" when
// there is no such repo, "no access" when this host may not read it; `unread` fails the call.
type World = { pr: "OPEN" | "MERGED" | "CLOSED" | null | "no repo" | "no access" | "unread" };
function prSetup(status = "planned") {
  const s = setup(), world: World = { pr: "OPEN" };
  s.db.run("UPDATE units SET ext_deps = ?, status = ? WHERE slug = 'u11-card'", [JSON.stringify(["acme/app#12"]), status]);
  const key = alias("acme/app");
  const gh: Gh = async (query) => {
    if (world.pr === "unread") return { code: 1, stdout: "", stderr: "connect: timed out" };
    if (world.pr === "no repo" || world.pr === "no access") return { code: 1, stderr: "", stdout: JSON.stringify({ data: { [key]: null }, errors: [{ type: world.pr === "no repo" ? "NOT_FOUND" : "FORBIDDEN", path: [key], message: "Could not resolve to a Repository" }] }) };
    const node = world.pr === null ? null : { number: 12, state: world.pr, isDraft: false, mergedAt: world.pr === "MERGED" ? "2026-11-06T00:00:00Z" : null };
    const looked = query.includes("pr12:");
    return { code: 0, stderr: "", stdout: JSON.stringify({
      data: { [key]: { pullRequests: { nodes: world.pr === "OPEN" ? [node] : [], pageInfo: { hasNextPage: false } }, ...(looked ? { pr12: node } : {}) } },
      ...(looked && !node ? { errors: [{ type: "NOT_FOUND", path: [key, "pr12"], message: "Could not resolve to a PullRequest" }] } : {}),
    }) };
  };
  let now = 1_800_000_000;
  // One read of GitHub: what targets() asks about, then the answer written.
  const look = async () => {
    const t = targets(s, (now += 60), () => null);
    const repos = [...t.repos.keys()].filter((r) => r === "acme/app");
    // A read that fails as a whole writes nothing (the observer catches it).
    const got = repos.length ? await poll(gh, repos, t.tracked).catch(() => null) : null;
    if (got) apply(s, t, got, now);
    return t;
  };
  const until = async (n = 3) => { for (let i = 0; i < n; i++) await look(); };
  return { s, world, look, until, done: () => extDone(s, "fx", "acme/app#12"), problem: () => extProblem(s, "fx", "acme/app#12") };
}

describe("a unit that waits on a GitHub PR", () => {
  test("not read yet, then open: the observer watches it, no card, not done; merged: done, no card", async () => {
    const t = prSetup();
    const first = targets(t.s, 1, () => null);
    expect(first.repos.get("acme/app")?.has("fx")).toBe(true);
    expect([t.done(), t.problem(), extDepCards(t.s, "fx")]).toEqual([false, null, []]);
    t.world.pr = "unread"; await t.until();
    expect([t.done(), t.problem(), extDepCards(t.s, "fx")]).toEqual([false, null, []]);
    t.world.pr = "OPEN"; await t.until();
    expect([t.done(), t.problem(), extDepCards(t.s, "fx")]).toEqual([false, null, []]);
    t.world.pr = "MERGED"; await t.until();
    expect([t.done(), t.problem(), extDepCards(t.s, "fx")]).toEqual([true, null, []]);
    // Merged is final: nothing is asked any more.
    expect(targets(t.s, 1_800_009_000, () => null).lookup.has("fx|acme/app#12")).toBe(false);
  });

  test("closed raises one card and stays asked about; reopened clears it, then merged still releases the unit", async () => {
    const t = prSetup();
    await t.until(); t.world.pr = "CLOSED"; await t.until();
    expect([t.done(), t.problem()]).toEqual([false, "closed"]);
    const [card, ...more] = extDepCards(t.s, "fx");
    expect(more).toEqual([]);
    expect(title(card)).toBe("demo/u11-card waits on a PR that was closed without merging");
    expect(text(card)).toContain("acme/app#12, which was closed without merging");
    settle(t.s, SUBJECT, "alert", card.episode);
    expect(extDepCards(t.s, "fx")).toEqual([]);

    expect((await t.look()).tracked.get("acme/app")).toEqual([12]);   // a closed PR is still looked up
    t.world.pr = "OPEN"; await t.until();
    const cleared = extDepCards(t.s, "fx");
    expect([t.done(), t.problem(), cleared.map((c) => c.kind)]).toEqual([false, null, ["alert-clear"]]);
    settle(t.s, SUBJECT, "alert-clear", cleared[0].episode);
    t.world.pr = "MERGED"; await t.until();
    expect([t.done(), extDepCards(t.s, "fx")]).toEqual([true, []]);
  });

  test("a repo that turns unreadable keeps the PR's last reading", async () => {
    const t = prSetup();
    await t.until();
    const state = () => t.s.get("observed_prs", { project: "fx", ref: "acme/app#12" })?.state;
    expect(state()).toBe("OPEN");
    t.world.pr = "no access"; await t.until();
    expect([state(), t.problem(), extDepCards(t.s, "fx")]).toEqual(["OPEN", null, []]);
  });

  test.each([[null, "no such PR"], ["no repo", "no such repo"], ["no access", "a repo this host may not read"]] as const)("missing (%p, %s) raises one card and stays asked about; once it shows up the card goes", async (pr) => {
    const t = prSetup();
    t.world.pr = pr; await t.until();
    expect([t.done(), t.problem()]).toEqual([false, "missing"]);
    const [card, ...more] = extDepCards(t.s, "fx");
    expect(more).toEqual([]);
    expect(title(card)).toBe("demo/u11-card waits on a PR that GitHub does not find");
    expect(text(card)).toContain("acme/app#12, which GitHub does not find");
    settle(t.s, SUBJECT, "alert", card.episode);
    // Still asked about: the PR itself, or, as long as GitHub finds no such repo, the repo.
    const again = await t.look();
    expect(again.repos.has("acme/app")).toBe(true);
    if (pr === null) expect(again.tracked.get("acme/app")).toEqual([12]);
    t.world.pr = "MERGED"; await t.until();
    expect([t.done(), extDepCards(t.s, "fx").map((c) => c.kind)]).toEqual([true, ["alert-clear"]]);
  });

  test("dropping the PR clears the card and ends the look-ups", async () => {
    const t = prSetup();
    await t.until(); t.world.pr = "CLOSED"; await t.until();
    settle(t.s, SUBJECT, "alert", extDepCards(t.s, "fx")[0].episode);
    t.s.db.run("UPDATE units SET ext_deps = '[]' WHERE slug = 'u11-card'");
    expect(extDepCards(t.s, "fx").map((c) => c.kind)).toEqual(["alert-clear"]);
    expect(targets(t.s, 1_800_009_000, () => null).repos.has("acme/app")).toBe(false);
  });

  test("a started unit's closed PR raises the card too; a done unit's, or a closed squad's, does not", async () => {
    const t = prSetup("dispatched");
    await t.until(); t.world.pr = "CLOSED"; await t.until();
    expect(extDepCards(t.s, "fx").map((c) => c.subject)).toEqual([SUBJECT]);
    t.s.db.run("UPDATE units SET status = 'done' WHERE slug = 'u11-card'");
    expect(extDepCards(t.s, "fx")).toEqual([]);
    t.s.db.run("UPDATE units SET status = 'planned' WHERE slug = 'u11-card'");
    expect(extDepCards(t.s, "fx")).toHaveLength(1);
    t.s.db.run("UPDATE squads SET status = 'closed' WHERE project = 'fx' AND topic = 'demo'");
    expect(extDepCards(t.s, "fx")).toEqual([]);
    expect(targets(t.s, 1_800_009_000, () => null).repos.has("acme/app")).toBe(false);
  });

  test("a missing unit and a closed PR on one unit share one card that names both", async () => {
    const t = prSetup();
    t.s.db.run("UPDATE units SET ext_deps = ? WHERE slug = 'u11-card'", [JSON.stringify(["nope/u1-x", "acme/app#12"])]);
    await t.until(); t.world.pr = "CLOSED"; await t.until();
    const cards = extDepCards(t.s, "fx");
    expect(cards).toHaveLength(1);
    expect(title(cards[0])).toBe("demo/u11-card waits on work that will not finish");
    expect(text(cards[0])).toContain("nope/u1-x, which no squad has");
    expect(text(cards[0])).toContain("acme/app#12, which was closed without merging");
  });
});
