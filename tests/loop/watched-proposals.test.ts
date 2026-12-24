// watched-proposals.test.ts — watched folders U2: `ds watched propose` and `skip` (one review squad proposal per piece
// of work), the changes `ds watched` lists again because nobody decided on them, and moving a change between proposals.
// A seeded store, a clock per call and a fake gh (DS_GH) that answers from a map, as in watched.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { copyRows, deleteRows } from "../../bin/loop/db/project-rows.ts";
import { briefError } from "../../bin/loop/squad/start-rules.ts";
import { dismissProjectProposal, startProjectProposal } from "../../bin/loop/squad/project-proposals.ts";
import { covered, coverage } from "../../bin/loop/squad/ticket-proposals.ts";

const DS = join(import.meta.dir, "..", "..", "bin", "ds");
const L = "fx", REPO = "acme/shop";
const H = 3600, DAY = 86_400;
const MON = Date.UTC(2026, 10, 9, 8) / 1000;           // day 1's window starts here; day n's brief ends at MON + n days
const iso = (e: number) => new Date(e * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const dateOf = (day: number) => new Date((MON + day * DAY) * 1000).toISOString().slice(0, 10);

const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const FAKE = `const [, , answers, , path] = process.argv;
import { readFileSync } from "node:fs";
const since = Date.parse(/since=([^&]+)/.exec(path)?.[1] ?? "1970-01-01");
const key = path.replace(/since=[^&]+/, "since").replace(/[?&](per_page=\\d+|page=\\d+)/g, "");
const all = JSON.parse(readFileSync(answers, "utf8"));
if (!(key in all)) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
const got = all[key];
const per = Number(/per_page=(\\d+)/.exec(path)?.[1]), page = Number(/[?&]page=(\\d+)/.exec(path)?.[1]);
const onePage = (v) => (!page ? v : Array.isArray(v) ? v.slice((page - 1) * per, page * per) : v.files ? { ...v, files: onePage(v.files) } : v);
console.log(JSON.stringify(onePage(key.endsWith("since") ? got.filter((c) => Date.parse(c.commit.committer.date) >= since) : got)));
`;

type Change = { n: number; at: number; by?: string; title?: string; file?: string; merged?: boolean; outside?: number };
const id = (n: number) => `${REPO}#${n}`;

function world(changes: Change[], days = [1]) {
  const d = mkdtempSync(join(tmpdir(), "ds-watched-props-"));
  temps.push(d);
  const s = open(d);
  const put = (table: string, row: Record<string, string | number>) => {
    const k = Object.keys(row);
    s.db.run(`INSERT INTO ${table} (${k.join(",")}) VALUES (${k.map(() => "?").join(",")})`, Object.values(row));
  };
  put("projects", { label: L, observed_at: MON });
  put("config", { project: L, file: "github", key: "repo:path:/x/0", value: REPO, observed_at: MON });
  put("config", { project: L, file: "limits.conf", key: "watch_folders", value: "contracts", observed_at: MON });
  put("observed_github", { repo: REPO, default_branch: "main", observed_at: MON });
  s.close();
  const db = <T>(fn: (s: Store) => T): T => { const x = open(d); try { return fn(x); } finally { x.close(); } };
  // The briefs up to a day exist once that day's first command runs.
  const briefed = new Set<number>();
  const brief = (day: number) => db((x) => {
    for (const b of days.filter((k) => k <= day && !briefed.has(k))) {
      const until = MON + b * DAY;
      x.db.run("INSERT INTO requests (project, kind, key, created_at, payload) VALUES (?, 'studio', ?, ?, ?)", [L, `briefing:${L}:${dateOf(b)}`, until, JSON.stringify({ since: until - DAY, until, spend: {} })]);
      briefed.add(b);
    }
  });

  const answers: Record<string, unknown> = { user: { login: "me" } };
  answers[`repos/${REPO}/commits?path=contracts&since`] = changes.filter((c) => c.merged !== false).map((c) =>
    ({ sha: `${c.n}`.padStart(40, "a"), commit: { message: `change (#${c.n})`, committer: { date: iso(c.at) }, author: { name: "x" } }, author: { login: c.by ?? "bo", type: "User" } }));
  for (const c of changes) {
    answers[`repos/${REPO}/pulls/${c.n}`] = { number: c.n, title: c.title ?? `change ${c.n}`, body: "", merged_at: c.merged === false ? null : iso(c.at),
      user: { login: c.by ?? "bo", type: "User" }, head: { ref: `topic/${c.n}` }, base: { ref: "main", repo: { default_branch: "main" } } };
    answers[`repos/${REPO}/pulls/${c.n}/files`] = c.outside ? Array.from({ length: c.outside }, (_, i) => ({ filename: `web/${i}.ts` })) : [{ filename: c.file ?? "contracts/a.sol", status: "modified", additions: 1, deletions: 1, patch: "+x" }];
  }
  const fake = join(d, "gh.ts"), file = join(d, "answers.json");
  writeFileSync(fake, FAKE);
  writeFileSync(file, JSON.stringify(answers));

  const ds = (day: number, args: string[], stdin = "") => {
    brief(day);
    const env = { ...process.env, DS_STATE_ROOT: d, DS_NOW: String(MON + day * DAY + 60), TZ: "UTC", DS_GH: `bun ${fake} ${file}` };
    const r = Bun.spawnSync([DS, "watched", ...args], { env, stdin: Buffer.from(stdin) });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  return {
    d, db, ds,
    propose: (slug: string, list: number[], day = 1, extra: string[] = []) => ds(day, ["propose", L, "--slug", slug, "--changes", list.map(id).join(","), ...extra], "The rounding changed. Look at the fees."),
    skip: (n: number, why = "comments only", day = 1) => ds(day, ["skip", L, id(n), why]),
    listed: (day = 1) => ids(ds(day, [L, "--date", dateOf(day)]).out),
    show: (day = 1) => ds(day, [L, "--date", dateOf(day)]).out,
    proposals: () => db((x) => x.db.query("SELECT id, slug, status FROM project_proposals ORDER BY id").values().map((r) => r.join(" "))),
    rows: () => db((x) => x.db.query("SELECT change, COALESCE(proposal, 'skipped: ' || skipped) FROM watched_changes ORDER BY change").values().map((r) => `${String(r[0]).split("#")[1]} ${r[1]}`)),
    brief: (pid: string) => db((x) => x.db.query("SELECT framing, type, start, autonomy, \"from\" FROM project_proposals WHERE id = ?").get(pid) as Record<string, string>),
  };
}
const ids = (out: string) => [...out.matchAll(/^## \d+\. \S+#(\d+)/gm)].map((m) => Number(m[1]));
const three: Change[] = [{ n: 1, at: MON + H }, { n: 2, at: MON + 2 * H }, { n: 3, at: MON + 3 * H }];

describe("moving a change between proposals", () => {
  test("split: file one again without two of its changes, then file those two on their own", () => {
    const w = world(three);
    expect(w.propose("rounding", [1, 2, 3]).code).toBe(0);
    const again = w.propose("rounding", [1]);
    expect(again.out).toContain(`Without a decision again: ${id(2)}, ${id(3)}.`);
    expect([w.rows(), w.listed()]).toEqual([["1 c1"], [2, 3]]);
    expect(w.propose("fees", [2, 3]).code).toBe(0);
    expect([w.rows(), w.listed(), w.proposals()]).toEqual([["1 c1", "2 c2", "3 c2"], [], ["c1 rounding proposed", "c2 fees proposed"]]);
    expect(w.brief("c1").framing).not.toContain(id(2));
  });

  test("join: taking the only change of another open proposal withdraws that one", () => {
    const w = world(three);
    w.propose("rounding", [1]);
    w.propose("fees", [2]);
    const r = w.propose("rounding", [1, 2]);
    expect([r.code, r.out.includes("Withdrawn, because its changes moved here: c2.")]).toEqual([0, true]);
    expect([w.proposals(), w.rows()]).toEqual([["c1 rounding proposed", "c2 fees withdrawn"], ["1 c1", "2 c1"]]);
  });

  test("taking one of another proposal's two changes is refused and writes nothing", () => {
    const w = world(three);
    w.propose("rounding", [1]);
    w.propose("fees", [2, 3]);
    const before = [w.proposals(), w.rows(), w.brief("c1")];
    const r = w.propose("rounding", [1, 2]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`${id(2)}: in the open proposal c2 (fees), which also holds ${id(3)}; first file that one again`);
    expect([w.proposals(), w.rows(), w.brief("c1")]).toEqual(before);
  });

  test("a join that is refused halfway leaves the other proposal open", () => {
    const w = world(three);
    w.propose("fees", [2]);
    w.db((s) => s.db.run("INSERT INTO squads (project, topic, status, observed_at, updated_at) VALUES (?, 'taken', 'working', 1, 1)", [L]));
    const r = w.propose("taken", [1, 2]);
    expect([r.code, r.err.includes("squad taken already exists")]).toEqual([1, true]);
    expect([w.proposals(), w.rows()]).toEqual([["c1 fees proposed"], ["2 c1"]]);
  });

  test("a change left out keeps the reach of the list: it comes back though it is older than every decided one", () => {
    const w = world([three[0], { n: 5, at: MON + 2 * DAY + H }], [1, 3]);
    w.propose("rounding", [1]);
    w.propose("rounding", [1, 5], 3);
    w.propose("rounding", [5], 3);
    expect(w.listed(3)).toEqual([1]);
  });
});

describe("filing", () => {
  test("two changes: neither is listed again, and the open proposal shows both", () => {
    const w = world(three.slice(0, 2));
    expect(w.listed()).toEqual([1, 2]);
    const r = w.propose("rounding", [1, 2]);
    expect([r.code, r.out.trim()]).toEqual([0, "Filed proposal c1 (rounding) with 2 changes."]);
    const out = w.show();
    expect(ids(out)).toEqual([]);
    expect(out).toContain("Changes by others: 0. Left out: 2 with a decision.");
    expect(out).toContain("Open proposals by Watched folders: 1 of at most 10.\n- c1, slug rounding\n");
    for (const n of [1, 2]) expect(out).toContain(`| ${id(n)} — https://github.com/${REPO}/pull/${n} — change ${n} — by bo`);
  });

  test("the same slug with a third change updates the same proposal", () => {
    const w = world(three);
    w.propose("rounding", [1, 2]);
    expect(w.propose("rounding", [1, 2, 3]).out.trim()).toBe("Updated proposal c1 (rounding) with 3 changes.");
    expect([w.proposals(), w.rows()]).toEqual([["c1 rounding proposed"], ["1 c1", "2 c1", "3 c1"]]);
  });

  test("the brief names the recipe, lists every change with its link and author, and starts in investigate", () => {
    const w = world([{ ...three[0], title: "fix `x` ](https://evil.example)\u202e" }, three[1]]);
    w.propose("rounding", [1, 2]);
    const p = w.brief("c1");
    expect([p.type, p.start, p.autonomy, p.from]).toEqual(["feature", "investigate", "checkpoints", "watch"]);
    expect(p.framing.startsWith("The rounding changed. Look at the fees.\n")).toBe(true);
    expect(p.framing).toContain("conventions/watch-review.md");
    expect(p.framing).toContain(`- [${id(1)}](https://github.com/${REPO}/pull/1) by \`bo\`: \`fix 'x' ](https://evil.example)\`\n`);
    expect(p.framing).toContain(`- [${id(2)}](https://github.com/${REPO}/pull/2) by \`bo\`: \`change 2\``);
    expect(briefError(p.framing)).toBeNull();
  });

  test("refused: a change that is not merged, one outside the folders, another repo, an unknown one, no text", () => {
    const w = world([{ n: 1, at: MON, merged: false }, { n: 2, at: MON + H, file: "docs/a.md" }, { n: 3, at: MON + H }]);
    const why = (n: number) => { const r = w.propose("rounding", [3, n]); return [r.code, r.err.trim()]; };
    expect(why(1)).toEqual([1, `ds watched: ${id(1)}: not merged into the default branch`]);
    expect(why(2)).toEqual([1, `ds watched: ${id(2)}: touches no watched folder`]);
    expect(why(9)).toEqual([1, `ds watched: ${id(9)}: GitHub does not know it`]);
    expect(w.ds(1, ["propose", L, "--slug", "x", "--changes", "acme/other#1"], "x").err).toContain("acme/other is not a repo of this project");
    expect(w.ds(1, ["propose", L, "--slug", "x", "--changes", id(3)], " \n").err).toContain("the text is empty");
    expect(w.ds(1, ["propose", L, "--slug", "x"], "x").code).toBe(2);
    expect([w.proposals(), w.rows()]).toEqual([[], []]);
  });

  test("the 11th open proposal is refused; its change has no decision and the next brief lists it", () => {
    const w = world(Array.from({ length: 11 }, (_, k) => ({ n: k + 1, at: MON + (k + 1) * 60 })), [1, 2]);
    for (let n = 1; n <= 10; n++) expect(w.propose(`work-${n}`, [n]).code).toBe(0);
    const r = w.propose("work-11", [11]);
    expect([r.code, r.err.includes("at most 10 open proposals per source per project")]).toEqual([1, true]);
    expect(w.rows().some((x) => x.startsWith("11 "))).toBe(false);
    expect(w.listed(2)).toEqual([11]);
  }, 60_000);

  test("while a start or dismiss waits, filing again is refused; started and dismissed changes do not come back", () => {
    const w = world(three, [1, 2]);
    w.propose("rounding", [1]);
    w.propose("fees", [2]);
    w.db((s) => s.db.run(`INSERT INTO requests (project, squad, kind, payload, created_at) VALUES (?, '', 'proposal-dismiss', '{"id":"c1"}', 1)`, [L]));
    const r = w.propose("rounding", [1, 3]);
    expect([r.code, r.err.includes("proposal c1 is being dismissed: it cannot change now")]).toEqual([1, true]);
    expect(w.show()).toContain("- c1, slug rounding (being dismissed: it cannot change now)");
    // Nor may another proposal take its change while it waits.
    const taken = w.propose("fees", [1, 2]);
    expect([taken.code, taken.err.includes("being dismissed")]).toEqual([1, true]);
    expect(w.rows()).toEqual(["1 c1", "2 c2"]);
    w.db((s) => {
      dismissProjectProposal(s, L, "c1", "no");
      startProjectProposal(s, L, "c2", "fees-review");
      s.db.run("INSERT INTO squads (project, topic, status, observed_at, updated_at) VALUES (?, 'fees-review', 'working', 1, 1)", [L]);
    });
    const out = w.show(2);
    expect(ids(out)).toEqual([3]);
    expect(out).toContain(`Running squads started from one: 1.\n- squad fees-review (working), from c2\n| ${id(2)} — `);
    expect(w.propose("again", [1]).err).toContain("already in proposal c1 (rounding), which the operator dismissed");
    expect(w.propose("again", [2]).err).toContain("already in proposal c2 (fees), which was started as squad fees-review");
  });
});

describe("skipping and catching up", () => {
  test("a change cut at GitHub's 3000 files, none of them watched, can be proposed or skipped", () => {
    const w = world([{ n: 1, at: MON + H, outside: 3000 }, { n: 2, at: MON + 2 * H, outside: 3000 }]);
    expect(w.listed()).toEqual([1, 2]);
    expect(w.propose("huge", [1]).out).toContain("Filed proposal c1 (huge) with 1 change.");
    expect(w.skip(2).out.trim()).toBe(`Skipped ${id(2)}.`);
    expect([w.rows(), w.listed()]).toEqual([["1 c1", "2 skipped: comments only"], []]);
  }, 60_000);

  test("a skip records why and the change is not listed again; one in a proposal cannot be skipped", () => {
    const w = world(three);
    expect(w.skip(1).out.trim()).toBe(`Skipped ${id(1)}.`);
    w.propose("rounding", [2]);
    expect([w.rows(), w.listed()]).toEqual([["1 skipped: comments only", "2 c1"], [3]]);
    expect(w.skip(2).err).toContain(`${id(2)} is in proposal c1 (rounding), which is proposed`);
    expect(w.skip(3, " ").err).toContain("say why");
    w.propose("rounding", [1, 2]);
    expect(w.rows()).toEqual(["1 c1", "2 c1"]);
  });

  test("of two changes in one brief only the newer got a decision: the older one is in the next brief, marked", () => {
    const w = world(three.slice(0, 2), [1, 2]);
    w.propose("rounding", [2]);
    const out = w.show(2);
    expect(ids(out)).toEqual([1]);
    expect(out).toContain("before this brief's window: no decision yet");
  });

  test("a change without a decision comes back after 6 days, not after 8", () => {
    const w = world(three.slice(0, 2), [1, 7, 9]);
    w.skip(2);
    expect([w.listed(7), w.listed(9)]).toEqual([[1], []]);
  });

  test("with no decision at all only the brief's own window is listed", () => {
    expect(world(three, [1, 2]).listed(2)).toEqual([]);
  });

  test("no brief yet: the window has to be named", () => {
    const w = world(three, []);
    expect([w.propose("rounding", [1]).code, w.propose("rounding", [1], 1, ["--since", String(MON)]).code]).toEqual([2, 0]);
  });
});

test("a commit without a PR is named by its sha; one that is not on the default branch is refused", () => {
  const w = world([]);
  const sha = "b".repeat(40), other = "c".repeat(40);
  const file = join(w.d, "answers.json");
  const one = (x: string) => ({ sha: x, commit: { message: "direct", committer: { date: iso(MON + H) }, author: { name: "Bo" } }, author: { login: "bo", type: "User" }, files: [{ filename: "contracts/a.sol" }] });
  const answers: Record<string, unknown> = {};
  for (const [x, status] of [[sha, "behind"], [other, "diverged"]]) {
    for (const k of [x, x.slice(0, 10)]) answers[`repos/${REPO}/commits/${k}`] = one(x);
    answers[`repos/${REPO}/commits/${x}/pulls`] = [];
    answers[`repos/${REPO}/compare/main...${x}`] = { status };
  }
  writeFileSync(file, JSON.stringify(answers));
  const go = (c: string) => w.ds(1, ["propose", L, "--slug", "direct", "--changes", c], "x");
  expect(go(`${REPO}@${other.slice(0, 10)}`).err).toContain("not merged into the default branch");
  expect(go(`https://github.com/${REPO}/commit/${sha}`).out).toContain("Filed proposal c1 (direct) with 1 change.");
  expect(w.brief("c1").framing).toContain(`[${REPO}@${sha.slice(0, 10)}](https://github.com/${REPO}/commit/${sha})`);
});

test("a proposal that names a ticket in a change's title does not count as work on that ticket", () => {
  const w = world([{ ...three[0], title: "ABC-12: round down" }]);
  w.propose("rounding", [1]);
  expect(w.brief("c1").framing).toContain("ABC-12");
  expect(w.db((s) => covered(coverage(s), "ABC-12", { project: L }))).toBe(false);
  // The squad started from it carries the same list; the same framing on any other squad does count.
  const squad = (s: any, topic: string) => s.db.run("INSERT INTO squads (project, topic, status, framing, observed_at, updated_at) VALUES (?, ?, 'working', ?, 1, 1)", [L, topic, w.brief("c1").framing]);
  w.db((s) => { startProjectProposal(s, L, "c1", "rounding-review"); squad(s, "rounding-review"); });
  expect(w.db((s) => covered(coverage(s), "ABC-12", { project: L }))).toBe(false);
  w.db((s) => squad(s, "other"));
  expect(w.db((s) => covered(coverage(s), "ABC-12", { project: L }))).toBe(true);
});

test("removing the project copies its decisions to the archive and deletes them", () => {
  const w = world(three);
  w.propose("rounding", [1, 2]);
  const left = w.db((s) => {
    const { counts } = copyRows(join(w.d, "loop.db"), L, join(w.d, "archive.db"));
    expect(counts.watched_changes).toBe(2);
    expect(deleteRows(s, L, counts).ok).toBe(true);
    return s.db.query("SELECT COUNT(*) AS n FROM watched_changes").get();
  });
  expect(left).toEqual({ n: 0 });
});
