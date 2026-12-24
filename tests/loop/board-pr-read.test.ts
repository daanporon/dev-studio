// The board reads a project's PR list once per build, however many squads, open or closed, ask for it.
import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { open } from "../../bin/loop/core/store.ts";

test("one PR list query per build, and every squad still shows its PR", () => {
  const root = mkdtempSync(join(tmpdir(), "boardprread-"));
  try {
    const s = open(root);
    s.upsert("projects", { label: "p" }, { observed_at: 1 });
    s.upsert("config", { project: "p", file: "github", key: "repo:path:/x/app" }, { value: "acme/app", observed_at: 1 });
    const squad = (topic: string, path: string, pr: number) => {
      const doc = JSON.stringify({ topic, repo: "path:/x/app", status: "running", framing: `see #${pr}`, members: [], units: [] });
      if (path.includes("/archive/")) s.upsert("documents", { project: "p", path }, { mtime: 1, observed_at: 1, body: doc });
      else s.upsert("squads", { project: "p", topic }, { status: "running", repo: "path:/x/app", framing: `see #${pr}`, doc, observed_at: 1, updated_at: 1 });
      s.upsert("observed_prs", { project: "p", ref: `acme/app#${pr}` }, { repo: "acme/app", pr, state: "OPEN", observed_at: 1 });
    };
    for (const n of [11, 12, 13]) squad(`open${n}`, `p/squads/open${n}.json`, n);
    for (const n of [14, 15]) squad(`shut${n}`, `p/archive/shut${n}.json`, n);
    s.close();

    const query = Database.prototype.query;
    const lists: string[] = [];
    const spy = spyOn(Database.prototype, "query").mockImplementation(function (this: Database, sql: string) {
      if (/FROM observed_prs WHERE project = \? AND repo = \? AND pr IS NOT NULL/.test(sql)) lists.push(sql);
      return query.call(this, sql);
    } as typeof query);
    let b: any;
    try { b = buildBoard("p", "", root); } finally { spy.mockRestore(); }

    expect(lists.length).toBe(1);
    const shown = [...b.squads, ...b.archived].map((x: any) => `${x.topic}:${x.prs.map((p: any) => p.num).join(",")}`).sort();
    expect(shown).toEqual(["open11:11", "open12:12", "open13:13", "shut14:14", "shut15:15"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
