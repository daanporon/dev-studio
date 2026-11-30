// mcp-fixture.ts — a temp state root for the MCP tests (hermes-dev-studio-mcp U3): project demo with a Studio and
// one squad `sq` (Lead, Thinker, a Builder; two units), an open blocking question, a terminal-picker safety-check
// prompt, a Studio-less second project, and one message whose body holds a secret.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { open as ask } from "../../bin/loop/messages/questions.ts";

export const WT = "0a1b2c3d-0000-4000-8000-00000000e1a0::/w";
export const LEAD = `${WT}/ds-demo-lead`, THINKER = `${WT}/ds-demo-thinker`, BUILDER = `${WT}/ds-demo-builder-a`, STUDIO = `${WT}/ds-demo-studio`;
export const SINCE = "2026-11-30T10:00:00Z";
// A made-up key of a shape redact() knows (an Anthropic key); never a real one.
export const SECRET = "sk-ant-api03-" + "x".repeat(40);

const temps: string[] = [];
export function cleanTemps() { for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); }

export function fixture(): { root: string; s: Store } {
  const root = mkdtempSync(join(tmpdir(), "zzmcptools-")); temps.push(root);
  const s = open(root);
  s.upsert("projects", { label: "demo" }, { home_repo: "path:/fake", observed_at: 1 });
  s.upsert("projects", { label: "other" }, { home_repo: "path:/fake2", observed_at: 1 });
  const member = (squad: string, wt: string, role: string, suffix = "") =>
    s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, observed_at, updated_at) VALUES ('demo', ?, ?, ?, ?, 'claude', 'running', 1, 1)", [squad, wt, role, suffix]);
  member("_studio", STUDIO, "studio");
  member("sq", LEAD, "lead"); member("sq", THINKER, "thinker"); member("sq", BUILDER, "builder", "a");
  const units = [
    { slug: "u1-core", status: "done", tier: "hard", title: "the core", pr: "11" },
    { slug: "u2-front", status: "dispatched", tier: "standard", title: "the front", deps: ["u1-core"], builder_wt: BUILDER },
  ];
  s.db.run("INSERT INTO squads (project, topic, status, lead_wt, observed_at, updated_at, doc) VALUES ('demo', 'sq', 'running', ?, 1, 1, ?)",
    [LEAD, JSON.stringify({ status: "running", type: "feature", autonomy: "checkpoints", lead_wt: LEAD })]);
  units.forEach((u, i) => s.db.run(`INSERT INTO units (project, squad, slug, ord, status, pr, tier, builder_wt, deps, doc, observed_at, updated_at)
    VALUES ('demo', 'sq', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`, [u.slug, i, u.status, u.pr ?? null, u.tier, u.builder_wt ?? null, JSON.stringify(u.deps ?? []), JSON.stringify(u)]));
  ask(s, "demo", "sq", { id: "plan-x", asker: "thinker", title: "Approve plan x?", question: `Approve the plan? token ${SECRET}`, since: SINCE,
    blocking: true, options: ["approved", "changes"], suggestion: "approved" });
  ask(s, "demo", "sq", { id: "perm-1", asker: "builder-a", question: "Run rm?", since: SINCE, card_wt: BUILDER, source: "picker",
    picker_kind: "permission", picker_answerable: true, choices: [{ label: "Yes" }, { label: "No" }], transcript_path: "/fake/t.jsonl", tool_use_id: "toolu_1" });
  s.db.run("INSERT INTO observed_pickers (project, squad, id, doc, observed_at) VALUES ('demo', 'sq', 'perm-1', ?, 1)", [JSON.stringify({ closed: false })]);
  s.db.run(`INSERT INTO messages (key, project, squad, from_role, from_suffix, to_role, to_suffix, kind, subject, body, sent_at)
    VALUES ('m1', 'demo', 'sq', 'builder', 'a', 'lead', '', 'message', 'status', ?, 1)`, [`pushed with ${SECRET}`]);
  return { root, s };
}
