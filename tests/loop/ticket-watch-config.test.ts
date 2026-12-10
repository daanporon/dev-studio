// ticket-watch-config.test.ts — ticket-watch U1: the ticket watch's settings
// (bin/loop/squad/ticket-watch-config.ts). The two values' checks (limitValueProblem), their parsing, watchConfig and
// watching, migration 0076 (each project's `linear_watch` row becomes `ticket_watch linear:<teams>`, with history),
// and an old export's `linear_watch` row read by import, its dry run and the board's planImport.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MIGRATIONS, migrate, open, type Store } from "../../bin/loop/core/store.ts";
import { limitValueProblem } from "../../bin/lib/operator.ts";
import { importText, planImport, previewText } from "../../bin/loop/settings/settings.ts";
import { parseEvents, parseWatch, retireLinearWatch, watchConfig, watching } from "../../bin/loop/squad/ticket-watch-config.ts";
import { confText } from "../../bin/loop/db/import-config.ts";
import { tempRoot } from "./temp-roots.ts";

const T = 1_800_000_000;
const REPO = join(import.meta.dir, "..", "..");
const ENV = ["DS_LIMIT_TICKET_WATCH", "DS_LIMIT_TICKET_WATCH_EVENTS"] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => { for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; } });
afterAll(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const stores: Store[] = [];
afterEach(() => { for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } } });

function root(projects: string[]): { s: Store; o: { conventions: string; now: number } } {
  const r = join(tempRoot("zztwatch-"), "state"), conventions = tempRoot("zztwatch-conv-");
  for (const p of projects) mkdirSync(join(r, p, "squads"), { recursive: true });
  cpSync(join(REPO, "conventions"), conventions, { recursive: true });
  const s = open(r);
  stores.push(s);
  for (const p of projects) s.upsert("projects", { label: p }, { observed_at: T });
  return { s, o: { conventions, now: T } };
}
const limit = (s: Store, project: string, key: string, value: string) =>
  s.upsert("config", { project, file: "limits.conf", key }, { value, comment: null, observed_at: T });
const value = (s: Store | Database, project: string, key: string) =>
  ((("db" in s ? s.db : s) as Database).query("SELECT value FROM config WHERE project = ? AND file = 'limits.conf' AND key = ?").get(project, key) as { value: string } | null)?.value ?? null;

describe("values", () => {
  test("ticket_watch: <provider>:<scope> entries, or -", () => {
    for (const ok of ["linear:PRD", "linear:PRD,OPS", "linear:prd linear:OPS2", "-"]) expect(limitValueProblem("ticket_watch", ok)).toBe("");
    expect(limitValueProblem("ticket_watch", "jira:X")).toContain("unknown provider 'jira'");
    expect(limitValueProblem("ticket_watch", "constructor:X")).toContain("unknown provider 'constructor'");
    expect(limitValueProblem("ticket_watch", "linear:prd-1")).toContain("Linear team keys");
    expect(limitValueProblem("ticket_watch", "linear:PRD,")).toContain("Linear team keys");
    expect(limitValueProblem("ticket_watch", "linear:")).toContain("Linear team keys");
    expect(limitValueProblem("ticket_watch", "PRD")).toContain("<provider>:<scope>");
    expect(limitValueProblem("ticket_watch", "")).toContain("ticket_watch");
  });
  test("ticket_watch_events: a comma list of assigned, comments, mentions", () => {
    for (const ok of ["assigned", "assigned,comments", "comments,mentions", "assigned,comments,mentions"]) expect(limitValueProblem("ticket_watch_events", ok)).toBe("");
    for (const bad of ["foo", "-", "", "assigned,", "assigned comments", "Assigned"]) expect(limitValueProblem("ticket_watch_events", bad)).toContain("ticket_watch_events");
  });
  test("parseWatch: providers merged, team keys upper case, a bad entry skipped", () => {
    expect([...parseWatch("linear:prd,OPS linear:PRD,ops2 jira:X linear:bad-1")]).toEqual([["linear", ["PRD", "OPS", "OPS2"]]]);
    expect(parseWatch("-").size).toBe(0);
    expect(parseWatch("toString:PRD").size).toBe(0);
    expect(parseWatch(null).size).toBe(0);
  });
  test("parseEvents: unset (or nothing known) is assigned", () => {
    expect([...parseEvents(null)]).toEqual(["assigned"]);
    expect([...parseEvents("comments, mentions")]).toEqual(["comments", "mentions"]);
    expect([...parseEvents("nonsense")]).toEqual(["assigned"]);
  });
});

describe("watchConfig", () => {
  test("per watching project: its sources and events, assigned when ticket_watch_events is unset", () => {
    const { s } = root(["pa", "pb", "pc", "zzx"]);
    limit(s, "pa", "ticket_watch", "linear:PRD");
    limit(s, "pb", "ticket_watch", "linear:ops,PRD");
    limit(s, "pb", "ticket_watch_events", "comments,mentions");
    limit(s, "pc", "ticket_watch", "-");
    limit(s, "zzx", "ticket_watch", "linear:PRD");
    const c = watchConfig(s);
    expect([...c.keys()]).toEqual(["pa", "pb"]);
    expect([...c.get("pa")!.events]).toEqual(["assigned"]);
    expect([...c.get("pb")!.sources]).toEqual([["linear", ["OPS", "PRD"]]]);
    expect([...c.get("pb")!.events]).toEqual(["comments", "mentions"]);
    expect([...watching(s, "linear", "assigned")]).toEqual([["pa", ["PRD"]]]);
    expect([...watching(s, "linear", "mentions")]).toEqual([["pb", ["OPS", "PRD"]]]);
    expect(watching(s, "github", "assigned").size).toBe(0);
  });
  test("the env var wins, as for every limit", () => {
    const { s } = root(["pa"]);
    process.env.DS_LIMIT_TICKET_WATCH = "linear:OPS";
    try { expect([...watching(s, "linear", "assigned")]).toEqual([["pa", ["OPS"]]]); }
    finally { delete process.env.DS_LIMIT_TICKET_WATCH; }
  });
});

describe("migration 0076", () => {
  test("each project's linear_watch becomes ticket_watch linear:<teams>, with history; - and the project '' row add none", () => {
    const dir = tempRoot("zztwatch-mig-");
    for (const f of readdirSync(MIGRATIONS)) if (f.endsWith(".sql") && f < "0076") copyFileSync(join(MIGRATIONS, f), join(dir, f));
    const db = new Database(join(tempRoot("zztwatch-db-"), "loop.db"));
    try {
      db.run("PRAGMA foreign_keys = ON");
      migrate(db, dir);
      const put = (project: string, key: string, v: string) =>
        db.run("INSERT INTO config (project, file, key, value, comment, observed_at) VALUES (?, 'limits.conf', ?, ?, 'old note', 10)", [project, key, v]);
      put("realp", "linear_watch", "PRD");
      put("realq", "linear_watch", " prd,ops ");
      put("realr", "linear_watch", "-");
      put("reals", "linear_watch", "OPS");
      put("reals", "ticket_watch", "linear:PRD");
      put("", "linear_watch", "-");
      db.run("INSERT INTO config (project, file, key, value, observed_at) VALUES ('realp', 'limits.conf', 'auto_merge', 'squash', 10)");
      expect(migrate(db).applied[0]).toBe("0076-ticket-watch-settings.sql");
      expect(value(db, "realp", "ticket_watch")).toBe("linear:PRD");
      expect(value(db, "realq", "ticket_watch")).toBe("linear:PRD,OPS");
      expect(value(db, "realr", "ticket_watch")).toBeNull();
      expect(value(db, "reals", "ticket_watch")).toBe("linear:PRD");
      expect(value(db, "realp", "auto_merge")).toBe("squash");
      expect(db.query("SELECT project FROM config WHERE file = 'limits.conf' AND key = 'linear_watch'").all()).toEqual([{ project: "" }]);
      expect(db.query("SELECT project, key, old_value, new_value, actor FROM config_history ORDER BY id").all()).toEqual([
        { project: "realp", key: "ticket_watch", old_value: null, new_value: "linear:PRD", actor: "migration" },
        { project: "realq", key: "ticket_watch", old_value: null, new_value: "linear:PRD,OPS", actor: "migration" },
        { project: "realp", key: "linear_watch", old_value: "PRD", new_value: null, actor: "migration" },
        { project: "realq", key: "linear_watch", old_value: " prd,ops ", new_value: null, actor: "migration" },
        { project: "realr", key: "linear_watch", old_value: "-", new_value: null, actor: "migration" },
        { project: "reals", key: "linear_watch", old_value: "OPS", new_value: null, actor: "migration" },
      ]);
    } finally { db.close(); }
  });
});

describe("an old export's linear_watch", () => {
  const OLD = "auto_merge squash\nlinear_watch PRD   # the old key\n";

  test("retireLinearWatch: rewritten in place, dropped for - or next to a ticket_watch", () => {
    const keys = (text: string) => retireLinearWatch(confText("p", "limits.conf", text, 0)).map((r) => [r.key.key, r.set.value, r.set.comment]);
    expect(keys(OLD)).toEqual([["auto_merge", "squash", null], ["ticket_watch", "linear:PRD", null]]);
    expect(keys("linear_watch -\n")).toEqual([]);
    expect(keys("linear_watch OPS\nticket_watch linear:PRD\n")).toEqual([["ticket_watch", "linear:PRD", null]]);
  });

  test("import and its dry run set ticket_watch linear:PRD", () => {
    const { s, o } = root(["dst"]);
    expect(previewText(s, "dst", "limits.conf", OLD, o).map((c) => [c.key, c.new])).toEqual([["auto_merge", "squash"], ["ticket_watch", "linear:PRD"]]);
    importText(s, "dst", "limits.conf", OLD, "ds", o);
    expect(value(s, "dst", "ticket_watch")).toBe("linear:PRD");
    expect(value(s, "dst", "linear_watch")).toBeNull();
  });

  test("the board's planImport plans ticket_watch linear:PRD as project-specific", () => {
    const { s, o } = root(["dst"]);
    const plan = planImport(s, "dst", { text: `#== limits.conf\n${OLD}`, name: "old.export" }, { ...o, board: true });
    const r = plan.find((p) => p.file === "limits.conf" && p.key === "ticket_watch")!;
    expect([r.value, r.action, r.why, r.can_pick]).toEqual(["linear:PRD", "skip", "project-specific", true]);
    expect(plan.some((p) => p.key === "linear_watch")).toBe(false);
  });
});
