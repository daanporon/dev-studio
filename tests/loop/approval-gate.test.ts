// approval-gate.test.ts — feedback-fixes-plan U1: a unit marked for a person's approval (squad/approval.ts) is
// neither merged nor armed until a person approved its PR's current head: an APPROVED review on that head from a
// person with write access who is not the PR's author, or the operator's Approve on the loop's PR question. An
// auto-merge armed before the mark is turned off; a merge emitted before it is dropped by fulfil/merge.ts stale().
// Real ticks over a hermetic state root holding one squad (lc), as afk-merge-hold.test.ts does; the CLI cases run
// bin/role/squad-state.sh on a temp state root. No Orca and no network.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import type { Exec } from "../../bin/loop/core/actuator.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import merge from "../../bin/loop/fulfil/merge.ts";
import mergeDisarm from "../../bin/loop/fulfil/merge-disarm.ts";
import answerFulfiller from "../../bin/loop/fulfil/answer.ts";
import { DONE_GATES } from "../../bin/loop/squad/pr-ready.ts";
import { APPROVAL_GATE, APPROVAL_EP, APPROVE } from "../../bin/loop/squad/approval.ts";
import { since } from "../../bin/loop/core/events.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const SS = join(ROOT, "bin", "role", "squad-state.sh");
const T = 1_800_000_000;
const LEAD = "wt-lead::/ws/ds-lead-lc", B1 = "wt-b1::/ws/ds-builder-u1-lc", B2 = "wt-b2::/ws/ds-builder-u2-lc", B3 = "wt-b3::/ws/ds-builder-u3-lc";
const NWO = "o/r";
const MARK = { why: "the project's rules want a person to approve a change to the release flow", by: "plan" };

const temps: string[] = [], stores: Store[] = [];
const savedAutoMerge = process.env.DS_LOOP_AUTO_MERGE, savedGh = process.env.DS_GH;
afterEach(() => {
  if (savedGh === undefined) delete process.env.DS_GH;
  else process.env.DS_GH = savedGh;
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (savedAutoMerge === undefined) delete process.env.DS_LOOP_AUTO_MERGE;
  else process.env.DS_LOOP_AUTO_MERGE = savedAutoMerge;
});

type Review = { state: string; login: string; type?: string; assoc?: string; oid: string };
const review = (r: Review) => ({ state: r.state, author: { login: r.login, __typename: r.type ?? "User" }, authorAssociation: r.assoc ?? "MEMBER", commit: { oid: r.oid }, submittedAt: "2027-01-15T00:00:00Z", body: "" });

// A root with one squad, lc: an idle Lead, and Builders on u1 (PR 7, marked unless `marked` is false) and u2 (PR 8,
// unmarked), both merge-ready with a finished head and auto_merge squash. With `alias`, a third unmarked unit u3 records
// u1's PR 7 and has finished its head too.
function squad(marked = true, alias = false): Store {
  delete process.env.DS_LOOP_AUTO_MERGE;
  const root = mkdtempSync(join(tmpdir(), "zzapproval-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  const unit = (n: number, wt: string) => ({ slug: `u${n}`, pr: String(n + 6), status: "dispatched", builder_wt: wt, deps: [], hold: false,
    ...(n === 1 && marked ? { merge_approval: MARK } : {}) });
  const doc = {
    type: "feature", status: "running", repo: "path:/x/repo", lead_wt: LEAD,
    members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "builder", suffix: "u1", wt: B1 }, { role: "builder", suffix: "u2", wt: B2 },
      ...(alias ? [{ role: "builder", suffix: "u3", wt: B3 }] : [])],
    units: [unit(1, B1), unit(2, B2), ...(alias ? [{ ...unit(3, B3), pr: "7" }] : [])], leftovers: [],
  };
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify(doc, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  importConfig(s);
  s.upsert("config", { project: "fx", file: "github", key: "repo:path:/x/repo" }, { value: NWO, observed_at: T });
  s.upsert("config", { project: "fx", file: "github", key: `default_branch:${NWO}` }, { value: "main", observed_at: T });
  s.upsert("config", { project: "fx", file: "limits.conf", key: "auto_merge" }, { value: "squash", observed_at: T });
  for (const wt of [B1, B2, LEAD]) s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: null, observed_at: T });
  for (const n of [1, 2]) {
    s.upsert("observed_worktrees", { project: "fx", wt: n === 1 ? B1 : B2 }, { path: `/ws/ds-builder-u${n}-lc`, branch: `feat-u${n}`, observed_at: T });
    pr(s, n, `h${n}`);
    finished(s, n, `h${n}`);
  }
  if (alias) {
    s.upsert("observed_workers", { project: "fx", wt: B3 }, { state: "idle", since: null, observed_at: T });
    s.upsert("observed_worktrees", { project: "fx", wt: B3 }, { path: "/ws/ds-builder-u3-lc", branch: "feat-u1", observed_at: T });
    finished(s, 3, "h1");
  }
  return s;
}
// PR 6+n, merge-ready at `head`, opened by `op`, with these reviews and (when `armed`) GitHub's auto-merge armed;
// `last` is the head commit as the observer reads it (its parents and signature).
function pr(s: Store, n: number, head: string, reviews: Review[] = [], armed = false, at = T, last: Row | null = null) {
  s.upsert("observed_prs", { project: "fx", ref: `${NWO}#${n + 6}` }, { pr: n + 6, repo: NWO, head: `feat-u${n}`, state: "OPEN", verdict: "ready",
    base: "main", mergeable: "MERGEABLE", since: T, reasons: JSON.stringify(""), url: `https://github.com/${NWO}/pull/${n + 6}`,
    doc: JSON.stringify({ headRefOid: head, author: { login: "op" }, autoMergeRequest: armed ? { enabledAt: "2027-01-15T00:00:00Z" } : null, reviews: { nodes: reviews.map(review) },
      ...(last ? { commits: { nodes: [{ commit: last }] } } : {}) }),
    observed_at: at });
}
const finished = (s: Store, n: number, head: string) =>
  s.db.query("INSERT OR IGNORE INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES (?, 'fx', 'lc', ?, ?, NULL, 'ok', 'PR', ?)")
    .run(`finish-unit:fx/lc/u${n}@${head}:ok`, `fx/lc/builder-u${n}`, `u${n}`, T);
function loop(s: Store) {
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act() { /* record only */ } } as Actuator, { projects: () => ["fx"] });
  l.boot(T);
  return async (at: number) => (await l.tick(at)).actions;
}
// The head commit `oid` with these parents, signed by GitHub or not.
const commit = (oid: string, parents: string[], github = true): Row => ({ oid, parents: { nodes: parents.map((p) => ({ oid: p })) }, signature: github ? { wasSignedByGitHub: true } : null });
const merged = (a: Action[]) => a.filter((x) => x.kind === "merge").map((x) => String((x.payload as Row).unit)).sort();
const disarms = (a: Action[]) => a.filter((x) => x.kind === "merge-disarm");
const openQs = (s: Store) => s.db.query("SELECT * FROM questions WHERE project = 'fx' AND squad = 'lc' AND status = 'open'").all() as Row[];
const entry = (q: Row) => JSON.parse(String(q.doc)) as Row;
const released = (s: Store) => s.get("episodes", { project: "fx", subject: "lc/u1", kind: APPROVAL_EP });
const setDoc = (s: Store, patch: (d: Row) => Row) => {
  const u = s.get("units", { project: "fx", squad: "lc", slug: "u1" })!;
  s.db.run("UPDATE units SET doc = ? WHERE rowid = ?", [JSON.stringify(patch(JSON.parse(String(u.doc)) as Row)), Number(u.rowid ?? u.id)]);
};

// The board's answer to question pr-7, through the answer fulfiller (the board marks the open asking answered first
// and files the request with its seq, as operator-writes.ts answerCore does).
async function answer(s: Store, ans: string, via = "board") {
  const seq = Number((s.db.query("SELECT seq FROM questions WHERE id = 'pr-7' AND status = 'open' ORDER BY seq DESC LIMIT 1").get() as Row | null)?.seq);
  s.db.run("UPDATE questions SET status = 'answered', answer = ?, answered_via = ? WHERE id = 'pr-7' AND status = 'open'", [ans, via]);
  const { row } = s.request("answer", { id: "pr-7", answer: ans, seq, via }, { project: "fx", squad: "lc", member: LEAD });
  const a: Action = { project: "fx", squad: "lc", member: LEAD, subject: `req:${row.id}`, kind: "answer", episode: `req:${row.id}`, payload: { id: "pr-7", answer: ans, seq, via, request: Number(row.id) } };
  const poked: string[] = [];
  const x = { store: s, project: "fx", now: T + 100, poked: new Set<string>(),
    act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }), driver: () => ({ poke: async (m: Row) => { poked.push(String(m.wt)); return "sent"; } }) } };
  return { res: await answerFulfiller.exec(a, x as never), poked };
}

describe("the loop holds a marked unit's PR", () => {
  test("a marked merge-ready PR gets no merge, the unmarked one does, and the operator is asked with Approve", async () => {
    const s = squad();
    expect(merged(await loop(s)(T))).toEqual(["u2"]);
    const q = openQs(s).find((x) => x.id === "pr-7");
    expect(q).toBeDefined();
    expect(entry(q!).gates).toEqual([APPROVAL_GATE]);
    expect(entry(q!).head).toBe("h1");
    expect(entry(q!).options).toEqual([APPROVE, DONE_GATES, "Send back to the Builder"]);
    expect(String(entry(q!).question)).toContain(MARK.why);
  });

  test("the Builder's ready poke says the PR waits on a person's approval; the unmarked one's does not", async () => {
    const s = squad();
    for (const n of [1, 2]) s.db.run("UPDATE observed_prs SET detail = 'full' WHERE pr = ?", [n + 6]);
    const texts = (await loop(s)(T)).filter((a) => a.kind === "poke").map((a) => String((a.payload as Row).text));
    const of = (n: number) => texts.find((x) => x.includes(`PR #${n} for your unit`)) ?? "";
    expect(of(7)).toContain("is merge-ready");
    expect(of(7)).toContain("the PR waits on a person");
    expect(of(8)).toContain("is merge-ready");
    expect(of(8)).not.toContain("waits on a person");
  });

  test("a running hold set and lifted still leaves the marked PR unmerged", async () => {
    const s = squad();
    setDoc(s, (d) => ({ ...d, running_hold: { why: "an outside ticket" } }));
    const tick = loop(s);
    expect(merged(await tick(T))).toEqual(["u2"]);
    setDoc(s, (d) => { const n = { ...d }; delete n.running_hold; return n; });
    expect(merged(await tick(T + 60))).toEqual([]);
  });

  test("an approval on the head from a person with write access who did not open the PR releases it", async () => {
    const s = squad();
    pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }]);
    expect(merged(await loop(s)(T))).toEqual(["u1", "u2"]);
    expect(released(s)).toMatchObject({ episode_key: "h1", state: "released" });
    expect(JSON.parse(String(released(s)!.result))).toMatchObject({ by: "rev", how: "github" });
  });

  for (const [name, r] of [
    ["the PR author's own", { state: "APPROVED", login: "op", oid: "h1" }],
    ["a bot's", { state: "APPROVED", login: "rev-bot", type: "Bot", oid: "h1" }],
    ["an outsider's (NONE)", { state: "APPROVED", login: "rev", assoc: "NONE", oid: "h1" }],
    ["a contributor's", { state: "APPROVED", login: "rev", assoc: "CONTRIBUTOR", oid: "h1" }],
    ["an older head's", { state: "APPROVED", login: "rev", oid: "h0" }],
  ] as [string, Review][]) {
    test(`${name} approval releases nothing`, async () => {
      const s = squad();
      pr(s, 1, "h1", [r]);
      expect(merged(await loop(s)(T))).toEqual(["u2"]);
      expect(released(s)).toBeNull();
    });
  }

  test("a later CHANGES_REQUESTED from the same reviewer takes the approval back", async () => {
    const s = squad();
    pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }, { state: "CHANGES_REQUESTED", login: "rev", oid: "h1" }]);
    expect(merged(await loop(s)(T))).toEqual(["u2"]);
  });

  test("the Builder's push after an approval asks again; the loop's own base update does not", async () => {
    const s = squad();
    pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }]);
    const tick = loop(s);
    expect(merged(await tick(T))).toEqual(["u1", "u2"]);
    // A push by the Builder: the review stays on h1, so h2 waits on a person again.
    pr(s, 1, "h2", [{ state: "APPROVED", login: "rev", oid: "h1" }], false, T + 60);
    finished(s, 1, "h2");
    expect(merged(await tick(T + 60))).toEqual([]);
    await tick(T + 120);
    const q = openQs(s).find((x) => x.id === "pr-7");
    expect(q && entry(q).head).toBe("h2");
    expect(q && entry(q).gates).toEqual([APPROVAL_GATE]);

    // The loop merging the base in (fulfil/update-branch.ts) carries the release of the head it updated, to GitHub's
    // own merge of the base into that head.
    const t = squad();
    pr(t, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }]);
    const tick2 = loop(t);
    expect(merged(await tick2(T))).toEqual(["u1", "u2"]);
    t.event("pr_branch_updated", { project: "fx", squad: "lc", unit: "u1", payload: { pr: 7, repo: NWO, base: "main", head: "h1", out: null } });
    pr(t, 1, "h1u", [{ state: "APPROVED", login: "rev", oid: "h1" }], false, T + 60, commit("h1u", ["h1", "m9"]));
    expect(merged(await tick2(T + 60))).toEqual(["u1"]);
    expect(released(t)?.episode_key).toBe("h1u");
  });

  test("the release does not carry to a head that is not GitHub's merge of the base into the approved one", async () => {
    // After the loop's update from h1, three heads nobody approved: GitHub's merge into a Builder push h2 that landed
    // first, the Builder's own merge of the base on h1 (not signed by GitHub), and a Builder push on top of the update.
    for (const last of [commit("h3", ["h2", "m9"]), commit("h3", ["h1", "m9"], false), commit("h3", ["h1u"])]) {
      const s = squad();
      pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }]);
      const tick = loop(s);
      expect(merged(await tick(T))).toEqual(["u1", "u2"]);
      s.event("pr_branch_updated", { project: "fx", squad: "lc", unit: "u1", payload: { pr: 7, repo: NWO, base: "main", head: "h1", out: null } });
      pr(s, 1, "h3", [{ state: "APPROVED", login: "rev", oid: "h1" }], false, T + 60, last);
      finished(s, 1, "h3");
      expect(merged(await tick(T + 60))).toEqual([]);
      expect(released(s)?.episode_key).toBe("h1");
    }
  });

  test("a second unit pointed at the marked unit's PR is held too, until the approval", async () => {
    const s = squad(true, true);
    expect(merged(await loop(s)(T))).toEqual(["u2"]);
    const x = { store: s, now: T } as unknown as Exec;
    const viaAlias: Action = { project: "fx", squad: "lc", member: LEAD, subject: LEAD, kind: "merge", episode: `merge-ready:${NWO}#7|h1`,
      payload: { n: 7, repo: NWO, method: "squash", unit: "u3", topic: "lc", base: "main", ref: `${NWO}#7`, head: "h1", ep: `${NWO}#7|h1` } };
    expect(String(merge.stale!(viaAlias, x))).toBe(`approval hold: ${MARK.why}`);
    pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }], false, T + 60);
    expect(merge.stale!(viaAlias, x)).toBe(false);
  });
});

describe("the operator's answer", () => {
  test("Approve on the board releases the asked head and the loop merges", async () => {
    const s = squad();
    const tick = loop(s);
    await tick(T);
    const { res, poked } = await answer(s, APPROVE);
    expect(res).toMatchObject({ done: true, result: "loop" });
    expect(poked).toEqual([]);
    expect(released(s)).toMatchObject({ episode_key: "h1", state: "released" });
    expect(JSON.parse(String(released(s)!.result))).toMatchObject({ by: "operator", how: "board" });
    expect(merged(await tick(T + 200))).toEqual(["u1"]);
  });

  test("Approve releases the head the loop asked about, not one written into the question", async () => {
    const s = squad();
    const tick = loop(s);
    await tick(T);
    s.db.run("UPDATE questions SET doc = json_set(doc, '$.head', 'hX') WHERE id = 'pr-7' AND status = 'open'");
    expect((await answer(s, APPROVE)).res).toMatchObject({ done: true, result: "loop" });
    expect(released(s)).toMatchObject({ episode_key: "h1", state: "released" });
  });

  test("Approve on a question the loop no longer asks releases nothing", async () => {
    const s = squad();
    const tick = loop(s);
    await tick(T);
    s.db.run("UPDATE episodes SET state = 'done-wait' WHERE project = 'fx' AND subject = 'lc/u1' AND kind = 'lifecycle:pr-question'");
    await answer(s, APPROVE);
    expect(released(s)).toBeNull();
    expect(merged(await tick(T + 200))).toEqual([]);
  });

  test("Done on the board releases nothing", async () => {
    const s = squad();
    const tick = loop(s);
    await tick(T);
    expect((await answer(s, DONE_GATES)).res).toMatchObject({ done: true, result: "loop" });
    expect(released(s)).toBeNull();
    expect(merged(await tick(T + 200))).toEqual([]);
  });

  test("an Approve answered in a terminal releases nothing and pokes no one", async () => {
    const s = squad();
    const tick = loop(s);
    await tick(T);
    s.db.run("UPDATE questions SET status = 'answered', answer = ?, answered_via = 'terminal', answered_at = ? WHERE id = 'pr-7' AND status = 'open'", [APPROVE, T + 30]);
    const got = await tick(T + 60);
    expect(released(s)).toBeNull();
    expect(merged(got)).toEqual([]);
    expect(got.filter((a) => a.kind === "poke" && a.member === B1)).toEqual([]);
  });

  test("a question asked before the mark is withdrawn and asked again with Approve", async () => {
    const s = squad(false);
    // A human gate keeps the unmarked PR waiting on the operator.
    s.upsert("config", { project: "fx", file: "github", key: "human_checks" }, { value: "Deploy hold", observed_at: T });
    s.upsert("observed_prs", { project: "fx", ref: `${NWO}#7` }, { verdict: "waiting", reasons: JSON.stringify("required:Deploy hold") });
    const tick = loop(s);
    await tick(T);
    expect(entry(openQs(s).find((x) => x.id === "pr-7")!).options).not.toContain(APPROVE);
    setDoc(s, (d) => ({ ...d, merge_approval: MARK }));
    await tick(T + 60);
    expect(openQs(s).find((x) => x.id === "pr-7")).toBeUndefined();
    await tick(T + 120);
    const q = openQs(s).find((x) => x.id === "pr-7");
    expect(q && entry(q).options).toContain(APPROVE);
    expect(q && entry(q).gates).toContain(APPROVAL_GATE);
  });
});

describe("a merge or auto-merge from before the mark", () => {
  test("an auto-merge armed before the mark is turned off, and nothing merges", async () => {
    const s = squad();
    pr(s, 1, "h1", [], true);
    const got = await loop(s)(T);
    expect(merged(got)).toEqual(["u2"]);
    expect(disarms(got).map((a) => (a.payload as Row).n)).toEqual([7]);
    const x = { store: s, now: T } as unknown as Exec;
    expect(mergeDisarm.stale!(disarms(got)[0], x)).toBe(false);
    // An approval that lands first leaves the disarm stale.
    pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }], true);
    expect(mergeDisarm.stale!(disarms(got)[0], x)).toBe(true);
  });

  test("the disarm turns auto-merge off with gh; a refusal is recorded, a rate limit waits", async () => {
    const s = squad();
    pr(s, 1, "h1", [], true);
    const a = disarms(await loop(s)(T))[0];
    const dir = mkdtempSync(join(tmpdir(), "zzapprovalgh-")); temps.push(dir);
    const gh = (code: number, err: string) => {
      const f = join(dir, `gh-${code}-${err.length}.sh`);
      writeFileSync(f, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${join(dir, "gh.log")}"\n${err ? `printf '%s\\n' ${JSON.stringify(err)} >&2` : ":"}\nexit ${code}\n`);
      chmodSync(f, 0o755);
      return f;
    };
    const run = (at: number) => mergeDisarm.exec(a, { store: s, now: at } as unknown as Exec) as Promise<Row>;
    process.env.DS_GH = gh(0, "");
    expect(await run(T)).toMatchObject({ done: true, result: "disarmed" });
    expect(readFileSync(join(dir, "gh.log"), "utf8").trim()).toBe(`pr merge 7 -R ${NWO} --disable-auto`);
    expect(since(s, 0, { kinds: ["auto_merge_disarmed"] })).toHaveLength(1);
    process.env.DS_GH = gh(1, "GraphQL: Pull request is in clean status (disablePullRequestAutoMerge)");
    expect(await run(T + 1)).toMatchObject({ done: true, result: expect.stringContaining("failed:") });
    expect(since(s, 0, { kinds: ["auto_merge_disarm_failed"] })).toHaveLength(1);
    process.env.DS_GH = gh(1, "GraphQL: API rate limit already exceeded for user ID 71901.");
    expect(await run(T + 2)).toMatchObject({ wait: expect.stringContaining("rate limit") });
  });

  test("a PR still armed after a settled disarm gets the next round, up to three back to back, then one a gap", async () => {
    const s = squad();
    pr(s, 1, "h1", [], true);
    const tick = loop(s);
    const base = `merge-disarm:${NWO}#7|h1`;
    expect(disarms(await tick(T)).map((a) => a.episode)).toEqual([base]);
    let at = T;
    for (const [settled, next] of [[base, `${base}#r2`], [`${base}#r2`, `${base}#r3`], [`${base}#r3`, null]] as const) {
      s.upsert("episodes", { project: "fx", subject: `${NWO}#7`, kind: "action:merge-disarm" },
        { squad: "lc", episode_key: settled, state: "done", source: "loop", started_at: at, observed_at: at + 1, ended_at: at + 1 });
      at += 60;
      pr(s, 1, "h1", [], true, at);
      expect(disarms(await tick(at)).map((a) => a.episode)).toEqual(next ? [next] : []);
    }
    pr(s, 1, "h1", [], true, at + 15 * 60);
    expect(disarms(await tick(at + 15 * 60)).map((a) => a.episode)).toEqual([`${base}#r4`]);
  });

  test("stale() drops a merge emitted before the mark; once approved on the same head it goes out next round", async () => {
    const s = squad(false);
    const tick = loop(s);
    const got = (await tick(T)).filter((a) => a.kind === "merge" && (a.payload as Row).unit === "u1");
    expect(got).toHaveLength(1);
    const x = { store: s } as unknown as Exec;
    expect(merge.stale!(got[0], x)).toBe(false);
    setDoc(s, (d) => ({ ...d, merge_approval: MARK }));
    const why = merge.stale!(got[0], x);
    expect(String(why)).toBe(`approval hold: ${MARK.why}`);
    s.upsert("episodes", { project: "fx", subject: `${NWO}#7`, kind: "action:merge" },
      { squad: "lc", episode_key: got[0].episode, state: "dropped", result: `stale: ${why}`, source: "loop", started_at: T, observed_at: T + 1, ended_at: T + 1 });
    expect(merged(await tick(T + 60))).toEqual([]);
    pr(s, 1, "h1", [{ state: "APPROVED", login: "rev", oid: "h1" }], false, T + 90);
    // The open question asked for that approval holds the merge one tick: the loop closes it, then merges.
    expect(openQs(s).find((x) => x.id === "pr-7")).toBeDefined();
    expect(merged(await tick(T + 120))).toEqual([]);
    expect(openQs(s).find((x) => x.id === "pr-7")).toBeUndefined();
    const again = (await tick(T + 180)).filter((a) => a.kind === "merge");
    expect(again.map((a) => a.episode)).toContain(`${got[0].episode}#r2`);
  });
});

describe("squad-state.sh", () => {
  function root(): { root: string; file: string; plan: string } {
    const r = mkdtempSync(join(tmpdir(), "zzapprovalss-")); temps.push(r);
    mkdirSync(join(r, "p", "squads"), { recursive: true });
    writeFileSync(join(r, ".loop-migrated"), "");
    const plan = join(r, "p", "squads", "s-x-plan.md");
    writeFileSync(plan, "## Units\n\n- U1 — release flow — deps: none — Tier: standard\n- U2 — docs — deps: none — Tier: standard — Merge: person\n");
    return { root: r, file: join(r, "p", "squads", "s.json"), plan };
  }
  function ss(r: string, env: Record<string, string>, ...args: string[]) {
    const p = Bun.spawnSync([SS, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, DS_STATE_ROOT: r, BACKEND: "true", ...env } });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  }
  const unit = (file: string, slug: string) => (JSON.parse(readFileSync(file, "utf8")).units as Row[]).find((u) => u.slug === slug)!;

  test("Merge: person marks at register-plan; set-unit-approval marks; a re-run keeps both", () => {
    const { root: r, file, plan } = root();
    const op = { DS_MEMBER: "" };
    let res = ss(r, op, file, "register-plan", plan);
    expect(res.code, res.err).toBe(0);
    expect(unit(file, "u1-release-flow").merge_approval).toBeUndefined();
    expect(unit(file, "u2-docs").merge_approval).toMatchObject({ by: "plan" });
    res = ss(r, op, file, "set-unit-approval", "u1-release-flow", "--why", "the rules want a person");
    expect(res.code, res.err).toBe(0);
    expect(unit(file, "u1-release-flow").merge_approval).toMatchObject({ why: "the rules want a person" });
    res = ss(r, op, file, "register-plan", plan);
    expect(res.code, res.err).toBe(0);
    expect(unit(file, "u1-release-flow").merge_approval).toMatchObject({ why: "the rules want a person" });
    expect(unit(file, "u2-docs").merge_approval).toMatchObject({ by: "plan" });
  });

  test("set-unit-approval has no remove form and wants a reason", () => {
    const { root: r, file, plan } = root();
    expect(ss(r, {}, file, "register-plan", plan).code).toBe(0);
    expect(ss(r, {}, file, "set-unit-approval", "u1-release-flow", "off").code).toBe(2);
    expect(ss(r, {}, file, "set-unit-approval", "u1-release-flow").code).toBe(2);
    expect(ss(r, {}, file, "set-unit-approval", "u1-release-flow", "--why", "x", "--off").code).toBe(2);
    expect(ss(r, {}, file, "set-unit-approval", "nope", "--why", "x").code).toBe(1);
  });

  test("a role's resolve-question pr-<n> is refused and releases nothing; the Studio's is not", () => {
    const { root: r, file, plan } = root();
    expect(ss(r, {}, file, "register-plan", plan).code).toBe(0);
    const s = open(r); stores.push(s);
    s.db.run("INSERT INTO questions (project, squad, id, asker, question, status, doc) VALUES ('p', 's', 'pr-7', '\"loop\"', '\"q\"', 'open', ?)",
      [JSON.stringify({ id: "pr-7", asker: "loop", pr: 7, unit: "u2-docs", gates: [APPROVAL_GATE], head: "h1" })]);
    for (const who of ["p/s/lead", "p/s/thinker", "p/s/builder-u2"]) {
      const res = ss(r, { DS_MEMBER: who }, file, "resolve-question", "pr-7", "--answer", "done");
      expect(res.code, who).toBe(1);
      expect(res.err).toContain("only the operator answers it on the board");
    }
    expect((s.db.query("SELECT status FROM questions WHERE id = 'pr-7'").get() as Row).status).toBe("open");
    expect(s.get("episodes", { project: "p", subject: "s/u2-docs", kind: APPROVAL_EP })).toBeNull();
    expect(ss(r, { DS_MEMBER: "p/_studio/studio" }, file, "resolve-question", "pr-7", "--answer", "done").code).toBe(0);
  });

  test("a role cannot write the loop's PR question, and a picker cannot name the asker, the gates or the head", () => {
    const { root: r, file, plan } = root();
    expect(ss(r, {}, file, "register-plan", plan).code).toBe(0);
    for (const [id, asker] of [["pr-7", "lead"], ["q-1", "loop"]]) {
      for (const cmd of ["enqueue-question", "decide-question"]) {
        const res = ss(r, { DS_MEMBER: "p/s/builder-u2" }, file, cmd, id, asker, "false", "q");
        expect(res.code, `${cmd} ${id} ${asker}`).toBe(1);
        expect(res.err).toContain("only the loop asks it");
      }
    }
    const picker = JSON.stringify({ asker: "loop", gates: [APPROVAL_GATE], head: "hX", unit: "u2-docs" });
    const res = ss(r, { DS_MEMBER: "p/s/lead" }, file, "enqueue-question", "q-2", "lead", "false", "q", "", "", "", "", "", "[]", picker);
    expect(res.code, res.err).toBe(0);
    const s = open(r); stores.push(s);
    const q = JSON.parse(String((s.db.query("SELECT doc FROM questions WHERE id = 'q-2'").get() as Row).doc)) as Row;
    expect(q).toMatchObject({ asker: "lead", unit: "u2-docs" });
    expect(q.gates).toBeUndefined();
    expect(q.head).toBeUndefined();
  });

  test("a squad role can neither serve an MCP client nor add one; the operator can", () => {
    const { root: r } = root();
    const ds = (env: Record<string, string>, ...args: string[]) => {
      const p = Bun.spawnSync([join(ROOT, "bin", "ds"), "mcp", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, DS_STATE_ROOT: r, ...env } });
      return { code: p.exitCode, err: p.stderr.toString() };
    };
    expect(ds({ DS_MEMBER: "" }, "client", "add", "phone").code).toBe(0);
    for (const args of [["client", "add", "laptop"], ["client", "rotate", "phone"], ["--client", "phone"]]) {
      const res = ds({ DS_MEMBER: "p/s/builder-u2" }, ...args);
      expect(res.code, args.join(" ")).toBe(1);
      expect(res.err).toContain("is a squad role");
    }
  });
});
