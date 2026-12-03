// project-proposals.test.ts — squad-proposal-handoff U10: a proposal that belongs to the project (an MCP client's),
// its row in `project_proposals` (bin/loop/squad/project-proposals.ts): filing, replacing, the cap, the field checks,
// the cleaning, start and dismiss, and the two readers.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import {
  PROJECT_PROPOSALS_OPEN_MAX, cleanFraming, clientProposals, dismissProjectProposal, fileProjectProposal, openProjectProposals, projectProposal,
  proposalTarget, proposerName, squadSource, startProjectProposal,
} from "../../bin/loop/squad/project-proposals.ts";
import { proposalOf, startProposal } from "../../bin/loop/squad/proposals.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close?.();
  for (const p of temps.splice(0)) rmSync(p, { recursive: true, force: true });
  delete process.env.DS_NOW;
});
function store(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzprojprop-")); temps.push(d);
  const s = open(d); stores.push(s);
  s.upsert("projects", { label: "realp" }, { home_repo: "path:/fake", observed_at: 1 });
  return s;
}
const HERMES = "mcp:hermes";
const ok = (r: unknown) => { expect(r).not.toHaveProperty("error"); return r as { id: string; replaced: boolean }; };

test("files a proposal as c1, c2 … per project, open, with the defaults", () => {
  const s = store();
  expect(fileProjectProposal(s, "realp", { framing: "Look at the banner", slug: "banner" }, HERMES)).toEqual({ id: "c1", status: "proposed", replaced: false });
  expect(ok(fileProjectProposal(s, "realp", { framing: "Look at the logs", type: "testing" }, HERMES)).id).toBe("c2");
  expect(projectProposal(s.db, "realp", "c1")).toMatchObject({ project: "realp", id: "c1", from: HERMES, slug: "banner", framing: "Look at the banner",
    type: "feature", start: null, autonomy: "checkpoints", status: "proposed", spawned_as: null, why: null });
  expect(projectProposal(s.db, "realp", "c2")).toMatchObject({ slug: null, type: "testing" });
});

test("the same client and slug replace the open proposal under its id; two slug-less proposals are both kept", () => {
  const s = store();
  ok(fileProjectProposal(s, "realp", { framing: "first", slug: "banner" }, HERMES));
  expect(fileProjectProposal(s, "realp", { framing: "second", slug: "banner", start: "fix" }, HERMES)).toEqual({ id: "c1", status: "proposed", replaced: true });
  expect(projectProposal(s.db, "realp", "c1")).toMatchObject({ framing: "second", start: "fix" });
  // Another client's proposal with the same slug is its own.
  expect(ok(fileProjectProposal(s, "realp", { framing: "theirs", slug: "banner" }, "mcp:other")).id).toBe("c2");
  expect(ok(fileProjectProposal(s, "realp", { framing: "a" }, HERMES)).id).toBe("c3");
  expect(ok(fileProjectProposal(s, "realp", { framing: "a" }, HERMES)).id).toBe("c4");
  expect(openProjectProposals(s.db, "realp").map((p) => p.id)).toEqual(["c1", "c2", "c3", "c4"]);
  // A slug whose proposal was dismissed is filed as new; a replace waits while a start or dismiss is pending.
  dismissProjectProposal(s, "realp", "c1", "no");
  expect(ok(fileProjectProposal(s, "realp", { framing: "third", slug: "banner" }, HERMES)).id).toBe("c5");
  s.requestAny("proposal-dismiss", { id: "c5", why: "" }, { project: "realp", squad: "", by: "board" });
  expect(fileProjectProposal(s, "realp", { framing: "fourth", slug: "banner" }, HERMES)).toEqual({ error: "proposal c5 is being dismissed: it cannot change now" });
});

test("a client has at most 10 open proposals per project; the 11th is refused, naming the cap", () => {
  const s = store();
  for (let i = 0; i < PROJECT_PROPOSALS_OPEN_MAX; i++) ok(fileProjectProposal(s, "realp", { framing: `p${i}` }, HERMES));
  const r = fileProjectProposal(s, "realp", { framing: "one more" }, HERMES) as { error: string };
  expect(r.error).toStartWith("at most 10 open proposals per client per project; c1, c2,");
  // A replace is not a new one, another client has its own cap, and a closed proposal frees a place.
  ok(fileProjectProposal(s, "realp", { framing: "x" }, "mcp:other"));
  dismissProjectProposal(s, "realp", "c1", "no");
  expect(ok(fileProjectProposal(s, "realp", { framing: "now it fits" }, HERMES)).id).toBe("c12");
});

test("each field refusal, as propose-squad gives it", () => {
  const s = store();
  const err = (f: Record<string, unknown>, from = HERMES) => (fileProjectProposal(s, "realp", { framing: "x", ...f } as never, from) as { error?: string }).error;
  expect(err({ slug: "has space" })).toBe("topic slug may only use letters, digits, . _ - and must not start with . (got 'has space')");
  expect(err({ type: "bugfix" })).toBe("type must be one of feature, testing (got 'bugfix')");
  expect(err({ start: "auto" })).toBe("start must be one of plan, brainstorm, ask, investigate, fix (got 'auto')");
  expect(err({ start: "plan", type: "testing" })).toBe("start: a testing squad has no start");
  expect(err({ autonomy: "lfg" })).toBe("autonomy must be one of checkpoints (got 'lfg')");
  expect(err({ framing: "  \n " })).toBe("say what the squad should do: the text is empty");
  expect(err({ framing: "x".repeat(32 * 1024 + 1) })).toBe("the text is 32769 bytes; the limit is 32 KiB (32768 bytes)");
  expect(err({ framing: "ok\nbad\x07" })).toBe("the text has a control character on line 2");
  expect(err({}, "board")).toBe("a project-level proposal is filed by an MCP client (mcp:<client>) or a squad role (squad:<project>/<topic>:<role>), not 'board'");
  expect((fileProjectProposal(s, "nope", { framing: "x" }, HERMES) as { error: string }).error).toBe("no project nope");
  s.requestAny("remove-project", { label: "realp" }, { by: "operator" });
  expect(err({})).toStartWith("'realp' is being removed (request ");
  expect(openProjectProposals(s.db, "realp")).toEqual([]);
});

test("a slug that names a squad of the project is refused, new or replacing; a free one and another project's are accepted", () => {
  const s = store();
  s.upsert("projects", { label: "other" }, { home_repo: "path:/fake", observed_at: 1 });
  const file = (project: string, slug: string) => fileProjectProposal(s, project, { framing: "x", slug }, HERMES);
  expect(ok(file("realp", "later")).id).toBe("c1");
  for (const topic of ["banner", "later"]) s.upsert("squads", { project: "realp", topic }, { observed_at: 1, updated_at: 1 });
  const taken = (slug: string) => ({ error: `squad ${slug} already exists in realp; pick another name, or leave it blank` });
  expect(file("realp", "banner")).toEqual(taken("banner"));
  expect(file("realp", "later")).toEqual(taken("later"));
  expect(ok(file("realp", "banner-2")).id).toBe("c2");
  expect(ok(file("other", "banner")).id).toBe("c1");
  expect(openProjectProposals(s.db, "realp").map((p) => p.slug)).toEqual(["later", "banner-2"]);
});
test("invisible characters are removed, CRLF becomes LF, and a secret is redacted", () => {
  const s = store();
  const hidden = "Fix​ the⁠ ban﻿ner‮⁦\r\nnow\u{E0041}\u{E0062}";
  const { id } = ok(fileProjectProposal(s, "realp", { framing: `${hidden}\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789` }, HERMES));
  const framing = projectProposal(s.db, "realp", id)!.framing;
  expect(framing.split("\n").slice(0, 2)).toEqual(["Fix the banner", "now"]);
  expect(framing).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(framing).toContain("[redacted]");
});

// U13: one probe per character the hand list missed, then both ends of every range it had.
test("every invisible character is removed from a briefing: the ones the old list missed and each of its ranges", () => {
  const missed = [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x180b, 0x180e, 0x180f, 0x3164];
  const old = [0xe0000, 0xe007f, 0x200b, 0x200f, 0x2060, 0x2064, 0xfeff, 0x202a, 0x202e, 0x2066, 0x2069];
  for (const c of [...missed, ...old]) {
    const ch = String.fromCodePoint(c);
    expect([c.toString(16), cleanFraming(`ban${ch}${ch}ner`)]).toEqual([c.toString(16), "banner"]);
  }
});

test("a briefing of only invisible characters is refused as empty; ordinary text is kept, an emoji without its U+FE0F", () => {
  const s = store();
  expect(fileProjectProposal(s, "realp", { framing: "️\u{e0100}­ㅤ᠎ \nᅟ" }, HERMES))
    .toEqual({ error: "say what the squad should do: the text is empty" });
  const text = "Fix the café banner, naïve façade — 日本語 한글\n\n  - keep 🚀 and ✅\n  - warn ";
  const { id } = ok(fileProjectProposal(s, "realp", { framing: `${text}⚠️` }, HERMES));
  expect(projectProposal(s.db, "realp", id)!.framing).toBe(`${text}⚠`);
});

test("start marks it spawned as the topic, once; dismiss marks it dismissed with the why; a spawned one is never dismissed", () => {
  const s = store();
  ok(fileProjectProposal(s, "realp", { framing: "one" }, HERMES));
  ok(fileProjectProposal(s, "realp", { framing: "two" }, HERMES));
  expect(startProjectProposal(s, "realp", "c1", "fix-banner")).toEqual({ cards: [] });
  expect(projectProposal(s.db, "realp", "c1")).toMatchObject({ status: "spawned", spawned_as: "fix-banner" });
  expect(startProjectProposal(s, "realp", "c1", "again")).toEqual({ error: "proposal c1 is already spawned" });
  expect(dismissProjectProposal(s, "realp", "c1", "late")).toEqual({ error: "proposal c1 is already spawned as fix-banner" });
  expect(dismissProjectProposal(s, "realp", "c2", "not now")).toEqual({ dismissed: true });
  expect(projectProposal(s.db, "realp", "c2")).toMatchObject({ status: "dismissed", why: "not now" });
  expect(dismissProjectProposal(s, "realp", "c2", "again")).toEqual({ already: true });
  expect(projectProposal(s.db, "realp", "c2")!.why).toBe("not now");
  expect(startProjectProposal(s, "realp", "c2", "x")).toEqual({ error: "proposal c2 is already dismissed" });
  expect(startProjectProposal(s, "realp", "c9", "x")).toEqual({ error: "project realp has no proposal c9" });
  expect(dismissProjectProposal(s, "realp", "c9", "x")).toEqual({ error: "project realp has no proposal c9" });
});

test("the ref {topic: \"\", id} reads and starts the row through proposals.ts", () => {
  const s = store();
  ok(fileProjectProposal(s, "realp", { framing: "one", slug: "banner", start: "fix" }, HERMES));
  expect(proposalOf(s, "realp", "", "c1")).toEqual({ squad: null, proposal: { id: "c1", topic: "banner", framing: "one", status: "proposed", type: "feature",
    start: "fix", autonomy: "checkpoints", from: HERMES, spawned_as: null, why: null } });
  expect(proposalOf(s, "realp", "", "c9")).toEqual({ squad: null, proposal: null });
  expect(proposalOf(s, "nope", "", "c1")).toBeNull();
  expect(startProposal(s, "realp", { topic: "", id: "c1" }, "banner", "board")).toEqual({ cards: [] });
  expect(projectProposal(s.db, "realp", "c1")!.status).toBe("spawned");
});

test("the readers: open ones for the board; a client's own open ones and those closed since `since`", () => {
  const s = store();
  process.env.DS_NOW = "1000";
  for (const f of ["a", "b", "c", "d"]) ok(fileProjectProposal(s, "realp", { framing: f }, HERMES));
  ok(fileProjectProposal(s, "realp", { framing: "theirs" }, "mcp:other"));
  startProjectProposal(s, "realp", "c1", "old-start");
  process.env.DS_NOW = "2000";
  startProjectProposal(s, "realp", "c2", "new-start");
  dismissProjectProposal(s, "realp", "c3", "no");
  expect(openProjectProposals(s.db, "realp").map((p) => p.id)).toEqual(["c4", "c5"]);
  expect(clientProposals(s.db, "realp", HERMES, 1500).map((p) => [p.id, p.status])).toEqual([["c2", "spawned"], ["c3", "dismissed"], ["c4", "proposed"]]);
  expect(clientProposals(s.db, "realp", HERMES, 0).map((p) => p.id)).toEqual(["c1", "c2", "c3", "c4"]);
  expect(clientProposals(s.db, "other", HERMES, 0)).toEqual([]);
});

// proposal-home U2: a squad role of another project is a source too.
test("a squad source is accepted and named `<project>/<topic> <role>`; a bad shape is refused", () => {
  const s = store(), from = "squad:other/sq-1:thinker-2";
  expect(ok(fileProjectProposal(s, "realp", { framing: "Look", slug: "fix" }, from)).id).toBe("c1");
  expect(projectProposal(s.db, "realp", "c1")!.from).toBe(from);
  expect(ok(fileProjectProposal(s, "realp", { framing: "Look again", slug: "fix" }, from))).toMatchObject({ id: "c1", replaced: true });
  expect(ok(fileProjectProposal(s, "realp", { framing: "Look", slug: "fix" }, "squad:other/sq-1:lead")).id).toBe("c2");
  expect(squadSource(from)).toEqual({ project: "other", topic: "sq-1", role: "thinker-2" });
  expect([proposerName(from), proposerName(HERMES), squadSource(HERMES)]).toEqual(["other/sq-1 thinker-2", "hermes", null]);
  for (const bad of ["squad:other/sq-1", "squad:other:lead", "squad:other/sq-1:builder", "squad:other/a/b:lead", "squad:/sq:lead", "squad:other/sq:lead "])
    expect(fileProjectProposal(s, "realp", { framing: "x" }, bad)).toHaveProperty("error");
});

test("proposalTarget: the project whose home repo it is, unless the filing one's; --project takes only '-' or that home repo", () => {
  const s = store();
  for (const [label, home] of [["here", "path:/here"], ["twin-a", "path:/twin"], ["twin-b", "/twin/"], ["bare", null]])
    s.upsert("projects", { label: label! }, { home_repo: home, observed_at: 1 });
  const to = (repo: string, own = "here") => proposalTarget(s.db, own, repo);
  expect(to("/fake/")).toEqual({ project: "realp" });
  expect([to("path:/here"), to("path:/nobody"), to(""), to("path:/twin", "twin-a")]).toEqual([null, null, null, null]);
  expect(to("/twin")).toEqual({ error: "/twin is the home repo of twin-a and twin-b: say which with --project <label>" });
  const named = (project: string, given: string) => proposalTarget(s.db, "here", given, { project, given });
  expect([named("realp", "-"), named("realp", "/fake"), named("bare", "-")]).toEqual([{ project: "realp" }, { project: "realp" }, { project: "bare" }]);
  expect((named("realp", "path:/other") as { error: string }).error).toContain("realp's home repo (path:/fake), not 'path:/other'");
  expect((named("bare", "path:/other") as { error: string }).error).toContain("none recorded");
  expect(named("nope", "-")).toEqual({ error: "--project: no project nope" });
});
