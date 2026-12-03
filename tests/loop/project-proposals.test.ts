// project-proposals.test.ts — squad-proposal-handoff U10: a proposal that belongs to the project (an MCP client's),
// its row in `project_proposals` (bin/loop/squad/project-proposals.ts): filing, replacing, the cap, the field checks,
// the cleaning, start and dismiss, and the two readers.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import {
  PROJECT_PROPOSALS_OPEN_MAX, clientProposals, dismissProjectProposal, fileProjectProposal, openProjectProposals, projectProposal,
  startProjectProposal,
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
  expect(err({ framing: "x".repeat(32 * 1024 + 1) })).toBe("the text is 32.0 KiB; the limit is 32 KiB");
  expect(err({ framing: "ok\nbad\x07" })).toBe("the text has a control character on line 2");
  expect(err({}, "board")).toBe("a project-level proposal is filed by an MCP client (mcp:<client>), not 'board'");
  expect((fileProjectProposal(s, "nope", { framing: "x" }, HERMES) as { error: string }).error).toBe("no project nope");
  s.requestAny("remove-project", { label: "realp" }, { by: "operator" });
  expect(err({})).toStartWith("'realp' is being removed (request ");
  expect(openProjectProposals(s.db, "realp")).toEqual([]);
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
