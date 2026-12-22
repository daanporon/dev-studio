// review-input.test.ts — self-review U1: `ds review-input`, the read-only facts behind a self-review
// round, on a seeded store with a pinned clock (DS_NOW). Project "tool" holds conventions/self-review.md
// (a dev-studio round), project "shop" does not (a project round).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, openReadOnly, type Store } from "../../bin/loop/core/store.ts";
import { collect, debriefParts, fixesOf, mergedOf, render, windowOf, type Facts } from "../../bin/commands/review-input.ts";
import { devStudioReviewer, roundKind } from "../../bin/loop/squad/review-window.ts";
import { auditFacts, auditLines, recordAudit, recordPath, roleModels, type AuditDeps } from "../../bin/loop/squad/audit-record.ts";

const DS = join(import.meta.dir, "..", "..", "bin", "ds");
const H = 3600, DAY = 86_400;
const T = Date.UTC(2026, 10, 20, 9) / 1000;
const PREV = T - 5 * DAY;                              // the previous dev-studio round's --until
const OLDEST = T - 20 * DAY;                           // the oldest event still kept
const EMAIL = "someone@example.com";

let dir = "", saved: { root?: string; now?: string };

function insert(s: Store, table: string, row: Record<string, unknown>) {
  const k = Object.keys(row);
  s.db.run(`INSERT INTO ${table} (${k.join(",")}) VALUES (${k.map(() => "?").join(",")})`, k.map((x) => {
    const v = row[x];
    return v !== null && typeof v === "object" ? JSON.stringify(v) : v as string | number | null;
  }) as never);
}
const iso = (e: number) => new Date(e * 1000).toISOString();
function file(path: string, text: string) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

function seed(s: Store) {
  const ins = (table: string, row: Record<string, unknown>) => insert(s, table, row);
  const at = { observed_at: T, updated_at: T };
  file(join(dir, "repos/tool/conventions/self-review.md"), "recipe\n");
  mkdirSync(join(dir, "repos/shop"), { recursive: true });
  ins("projects", { label: "tool", home_repo: `path:${dir}/repos/tool`, observed_at: T });
  ins("projects", { label: "shop", home_repo: `path:${dir}/repos/shop`, observed_at: T });
  ins("events", { at: OLDEST, kind: "squad_state", project: "tool", payload: {} });

  // Earlier rounds: a dev-studio one (ended PREV), an older one, and a project round of "shop".
  const round = (project: string, topic: string, scope: string, until: number, doc: object = {}) =>
    ins("squads", { project, topic, status: "closed", framing: `Weekly self-review. Facts: bin/ds review-input ${project} --scope ${scope} --since ${until - 7 * DAY} --until ${until}`, doc, ...at });
  round("tool", "self-review-2026-11-08", "dev-studio", PREV - 7 * DAY);
  round("tool", "self-review-2026-11-15", "dev-studio", PREV, { proposed_squads: [{ id: "p1", topic: "fix-pokes", status: "spawned" }, { id: "p2", topic: "trim-logs", status: "proposed" }] });
  round("shop", "self-review-2026-11-17", "project", T - 3 * DAY);
  file(join(dir, "tool/archive/self-review-2026-11-15-findings.md"), "findings\n");
  ins("squads", { project: "tool", topic: "fix-pokes", status: "running", doc: {}, ...at });
  ins("squads", { project: "tool", topic: "alpha", status: "done", ...at,
    doc: { debrief_at: iso(T - DAY), debrief: "1. Set out to do: a thing.\n2. Shipped: #1\n3. **Learned:** pin the clock.\n- and the zone\n**Still open:** the flake.\n5. Cost: small" } });
  ins("squads", { project: "shop", topic: "beta", status: "done", ...at,
    doc: { debrief_at: iso(T - 2 * DAY), debrief: "## 3. Learned\nask early\n## 4. Still open\nnothing\n## 5. Cost\nlow" } });
  ins("squads", { project: "tool", topic: "ancient", status: "closed", doc: { debrief_at: iso(PREV - DAY), debrief: "Learned: old" }, ...at });

  // Feedback notes: two new and one planned in the previous round are listed, a fixed one is not.
  if (!s.columns("feedback_notes").has("planned_in")) {
    // The `planned` state and its column arrive with the triage unit; stand in for them until then.
    s.db.run("DROP TABLE feedback_notes");
    s.db.run("CREATE TABLE feedback_notes (id INTEGER PRIMARY KEY, key TEXT, project TEXT, squad TEXT, role TEXT, member TEXT, wt TEXT, text TEXT, source TEXT, state TEXT, draft_id INTEGER, evidence TEXT, reason TEXT, at INTEGER, updated_at INTEGER, planned_in TEXT)");
  }
  const note = (project: string, state: string, text: string, planned_in: string | null = null) =>
    ins("feedback_notes", { key: text, project, squad: "alpha", role: "builder", text, source: "cli", state, planned_in, at: T - 30 * DAY, updated_at: T });
  note("tool", "new", `watch.sh was silent, ask ${EMAIL}`);
  note("shop", "new", "shop note");
  note("tool", "planned", "planned note", "self-review-2026-11-15");
  note("tool", "fixed", "gone note");

  // Pokes. alpha's lead: 4 all-done pokes while a blocking question was open. 2 pokes are not listed.
  // beta's lead: 3 pokes after its question was answered.
  const poke = (project: string, squad: string, who: string, reason: string, count: number, started: number) =>
    ins("episodes", { project, squad, subject: `r::/w/${who}`, kind: `wake:${reason}`, started_at: started, count, episode_key: `${who}-${reason}`, source: "loop", observed_at: T });
  poke("tool", "alpha", "lead-alpha", "all-done", 4, T - DAY);
  poke("tool", "alpha", "thinker-alpha", "msg", 2, T - DAY);
  poke("shop", "beta", "lead-beta", "msg", 3, T - DAY);
  poke("tool", "alpha", "lead-alpha", "old", 9, PREV - DAY);
  const ask = (project: string, squad: string, id: string, asked: number, answered: number | null, via: string | null, blocking = 1) =>
    ins("questions", { id, project, squad, question: id, doc: id.startsWith("plan-") ? { id, plan_approval: true } : { id }, blocking, asked_at: asked, status: answered ? "answered" : "open", answered_at: answered, answered_via: via });
  ask("tool", "alpha", "plan-alpha", T - DAY - H, T - DAY + H, "board");          // blocking, 2h
  ask("tool", "alpha", "q-open", T - DAY - 100, null, null);
  ask("tool", "alpha", "q-fast", T - 2 * DAY, T - 2 * DAY + 600, "terminal");     // blocking, 10min
  ask("tool", "alpha", "q-swept", T - 2 * DAY, T - H, "sweep");                   // closed by the loop
  ask("shop", "beta", "q-shop", T - 3 * DAY, T - 3 * DAY + H, "board");

  // Refusals group by reason across subjects; failed actions by kind.
  for (const subject of ["r::/w/a", "r::/w/b"]) ins("events", { at: T - H, project: "tool", kind: "refusal", payload: { subject, kind: "poke", class: "transient", count: 1, text: `poke ${subject}: not sent` } });
  ins("events", { at: T - H, project: "shop", kind: "refusal", payload: { subject: "x", kind: "wt-set", class: "permanent", text: "no nesting" } });
  ins("events", { at: T - H, project: "tool", kind: "action_failed", payload: { kind: "rebind" } });
  ins("events", { at: T - H, project: "shop", kind: "action_failed", payload: { kind: "rebind" } });
  ins("events", { at: PREV - DAY, project: "tool", kind: "action_failed", payload: { kind: "before-the-window" } });

  // A runaway card and the units' spend (kept figures: no session logs in a fixture).
  ins("episodes", { project: "tool", squad: "alpha", subject: "unit-tokens.alpha.u1", kind: "runaway-w", started_at: T - H, count: 1, episode_key: "r1", source: "loop", observed_at: T });
  for (const [project, squad, slug, spent] of [["tool", "alpha", "u1", 9_000_000], ["shop", "beta", "s1", 2_000_000]] as const) {
    ins("units", { project, squad, slug, ord: 0, status: "done", tier: "standard", builder_wt: `r::/w/${slug}`, done_at: T - H, ...at });
    ins("episodes", { project, squad, subject: `unit-spent:${squad}/${slug}`, kind: "unit-spent", state: String(spent), episode_key: slug, source: "loop", observed_at: T });
  }
  for (const [slug, cpu] of [["s1", 3600], ["s2", 3600], ["s3", 36_000]] as const)
    ins("unit_cpu", { project: "shop", squad: "beta", slug, cpu_s: cpu, first_at: T - DAY, updated_at: T - H });
  ins("unit_cpu", { project: "tool", squad: "alpha", slug: "u1", cpu_s: 99_000, first_at: T - DAY, updated_at: T - H });

  file(join(dir, "tool/journals/alpha-lead.md"), [`- ${iso(T - H)} [keep] tried a rebase — fails on the lock`, `- ${iso(T - H)} [decision] picked B — simpler`,
    `- ${iso(PREV - H)} [keep] workaround before the window — x`].join("\n") + "\n");
  file(join(dir, "shop/journals/beta-builder-s1.md"), `- ${iso(T - 2 * H)} [decision] the build broke — missing env\n`);
  file(join(dir, "shop/notes/builder.md"), "- seed the db first (slow otherwise)\n");
  file(join(dir, "shop/notes/beta-test-report.md"), "not a role's notes\n");
  file(join(dir, "tool/notes/builder.md"), "- tool only\n");
}

beforeAll(() => {
  saved = { root: process.env.DS_STATE_ROOT, now: process.env.DS_NOW };
  dir = mkdtempSync(join(tmpdir(), "review-input-"));
  const s = open(dir);
  seed(s);
  s.close();
});
afterAll(() => {
  for (const [k, v] of [["DS_STATE_ROOT", saved.root], ["DS_NOW", saved.now]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(dir, { recursive: true, force: true });
});

function facts(label: string, opt: { scope?: string; since?: string; until?: string } = {}): Facts {
  const s = openReadOnly(dir);
  try { return collect(s, windowOf(s, label, opt, T)); } finally { s.close(); }
}
function ds(...args: string[]) {
  const p = Bun.spawnSync([DS, "review-input", ...args], { env: { ...process.env, DS_STATE_ROOT: dir, DS_NOW: String(T) } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe("which project is dev-studio, and which one checks it", () => {
  const ORIGIN = "Example-Org/dev-studio";
  let savedOrigin: string | undefined, root = "", s: Store;
  const add = (label: string, row: Record<string, unknown> = {}, recipe = false) => {
    const repo = join(root, "repos", label);
    mkdirSync(repo, { recursive: true });
    if (recipe) file(join(repo, "conventions/self-review.md"), "recipe\n");
    insert(s, "projects", { label, home_repo: `path:${repo}`, observed_at: T, ...row });
    return repo;
  };
  const config = (project: string, key: string, value: string) => s.upsert("config", { project, file: "limits.conf", key }, { value, observed_at: T });
  beforeEach(() => {
    savedOrigin = process.env.DS_FEEDBACK_ORIGIN;
    process.env.DS_FEEDBACK_ORIGIN = `https://github.com/${ORIGIN}.git`;
    root = mkdtempSync(join(tmpdir(), "review-kind-"));
    s = open(root);
  });
  afterEach(() => {
    s.close();
    rmSync(root, { recursive: true, force: true });
    if (savedOrigin === undefined) delete process.env.DS_FEEDBACK_ORIGIN; else process.env.DS_FEEDBACK_ORIGIN = savedOrigin;
  });

  test("the repo that is this host's dev-studio origin is dev-studio, also without the recipe in its checkout", () => {
    add("behind", { owner: "example-org", name: "Dev-Studio" });
    const repo = add("no-owner");
    Bun.spawnSync(["git", "init", "-q", repo]);
    Bun.spawnSync(["git", "-C", repo, "remote", "add", "origin", `git@github.com:${ORIGIN}.git`]);
    add("other", { owner: "example-org", name: "shop" });
    add("fork", { owner: "someone", name: "dev-studio" }, true);
    expect(["behind", "no-owner", "other", "fork"].map((p) => roundKind(s, p))).toEqual(["dev-studio", "dev-studio", "project", "dev-studio"]);
  });

  test("with no known host origin only the recipe file counts", () => {
    delete process.env.DS_FEEDBACK_ORIGIN;       // a temp state root: the checkout's origin is not read
    add("behind", { owner: "example-org", name: "dev-studio" });
    expect(roundKind(s, "behind")).toBe("project");
  });

  test("auto picks the dev-studio project with Self-review on, the repo before a fork", () => {
    add("a-fork", {}, true);
    add("studio", { owner: "example-org", name: "dev-studio" });
    add("shop", { owner: "example-org", name: "shop" });
    expect(devStudioReviewer(s)).toEqual({ project: null, line: "Nobody checks dev-studio: Self-review is off for studio" });
    config("a-fork", "self_review", "on");
    expect(devStudioReviewer(s).project).toBe("a-fork");
    config("studio", "self_review", "on");
    expect(devStudioReviewer(s)).toEqual({ project: "studio", line: "studio checks dev-studio on this machine and proposes fixes" });
  });

  test("a chosen label, off, and a label that no longer exists", () => {
    add("shop", { owner: "example-org", name: "shop" });
    expect(devStudioReviewer(s).line).toBe("Nobody checks dev-studio: no project here is dev-studio");
    config("", "dev_studio_review", "shop");
    expect(devStudioReviewer(s).line).toBe("Nobody checks dev-studio: Self-review is off for shop");
    config("shop", "self_review", "on");
    expect(devStudioReviewer(s)).toEqual({ project: "shop", line: "shop checks dev-studio on this machine and writes to feedback" });
    expect(render(collect(s, windowOf(s, "shop", {}, T)))).toContain("This project checks how dev-studio worked on this machine.");
    config("", "dev_studio_review", "off");
    expect(devStudioReviewer(s)).toEqual({ project: null, line: "Nobody checks dev-studio on this machine" });
    expect(render(collect(s, windowOf(s, "shop", {}, T)))).not.toContain("This project checks how dev-studio worked on this machine.");
    config("", "dev_studio_review", "gone");
    expect(devStudioReviewer(s).line).toBe("Nobody checks dev-studio: there is no project gone");
  });
});

describe("scope and window", () => {
  test("the project's repo gives the kind of round", () => {
    const s = openReadOnly(dir);
    expect(roundKind(s, "tool")).toBe("dev-studio");
    expect(roundKind(s, "shop")).toBe("project");
    s.close();
    expect(facts("tool").scope).toBe("dev-studio");
    expect(facts("shop").scope).toBe("project");
  });

  test("the window starts at the previous round's --until, of the same kind and scope", () => {
    expect(facts("tool").since).toBe(PREV);
    expect(facts("shop").since).toBe(T - 3 * DAY);
    // A round reading its own window is not its own predecessor.
    expect(facts("tool", { until: String(PREV) }).since).toBe(PREV - 7 * DAY);
    // No earlier round of that scope: 7 days.
    expect(facts("tool", { scope: "project" }).since).toBe(T - 7 * DAY);
  });
});

describe("dev-studio scope", () => {
  test("every section reads all projects, with the right counts", () => {
    const f = facts("tool");
    expect(f.notes.total).toBe(3);
    expect(f.notes.items.map((n) => n.project).sort()).toEqual(["shop", "tool", "tool"]);
    expect(f.pokes.items.map((p) => [p.project, p.member, p.reason, p.count, p.during_question])).toEqual([
      ["tool", "lead-alpha", "all-done", 4, "plan-alpha"], ["shop", "lead-beta", "msg", 3, null]]);
    expect(f.refusals.items.map((r) => [r.project, r.kind, r.count])).toEqual([["tool", "poke", 2], ["shop", "wt-set", 1]]);
    expect(f.action_failed.items).toEqual([{ kind: "rebind", count: 2, projects: ["shop", "tool"] }]);
    expect(f.runaway.items.map((r) => [r.project, r.unit])).toEqual([["tool", "u1"]]);
    expect(f.dearest.items.map((u) => [u.unit, u.tokens, u.partial])).toEqual([["u1", 9_000_000, true], ["s1", 2_000_000, true]]);
    expect(f.questions.items).toEqual([
      { project: "tool", asked: 4, plan_approvals: 1, blocking_answered: 2, median_blocking_answer_s: (2 * H + 600) / 2 },
      { project: "shop", asked: 1, plan_approvals: 0, blocking_answered: 1, median_blocking_answer_s: H }]);
    expect(f.debriefs.items.map((d) => [d.squad, d.learned, d.still_open])).toEqual([
      ["alpha", ["pin the clock.", "- and the zone"], ["the flake."]], ["beta", ["ask early"], ["nothing"]]]);
    expect(f.journals.items.map((j) => j.journal)).toEqual(["tool/journals/alpha-lead.md", "shop/journals/beta-builder-s1.md"]);
    expect(f.previous?.topic).toBe("self-review-2026-11-15");
    expect(f.previous?.findings).toBe(join(dir, "tool/archive/self-review-2026-11-15-findings.md"));
    expect(f.previous?.proposed.items).toEqual([{ topic: "fix-pokes", status: "spawned", squad_status: "running" }, { topic: "trim-logs", status: "proposed", squad_status: null }]);
    expect(f.previous?.planned.items.map((n) => n.text)).toEqual(["planned note"]);
    expect(f.role_notes?.items.map((r) => [r.role, r.total])).toEqual([["builder", 1]]);
    expect(f.heavy_units?.total).toBe(0);
    // `dev_studio_review` names nobody here (Self-review is off), so no host-wide facts.
    expect([f.tokens === undefined, f.steering === undefined, f.posted?.total]).toEqual([true, true, 0]);
  });

  test("the label only picks where earlier findings are looked up", () => {
    const f = facts("shop", { scope: "dev-studio" });
    expect(f.notes.total).toBe(3);
    expect(f.previous?.topic).toBe("self-review-2026-11-15");
  });
});

describe("project scope", () => {
  test("only the label's rows and files, with role notes and heavy units", () => {
    const f = facts("shop");
    expect(f.notes.items.map((n) => n.text)).toEqual(["shop note"]);
    expect(f.pokes.items.map((p) => p.project)).toEqual(["shop"]);
    expect(f.refusals.items.map((r) => r.project)).toEqual(["shop"]);
    expect(f.action_failed.items).toEqual([{ kind: "rebind", count: 1, projects: ["shop"] }]);
    expect(f.runaway.total).toBe(0);
    expect(f.dearest.items.map((u) => u.unit)).toEqual(["s1"]);
    expect(f.questions.items.map((q) => q.project)).toEqual(["shop"]);
    expect(f.debriefs.items.map((d) => d.squad)).toEqual(["beta"]);
    expect(f.journals.items.map((j) => j.journal)).toEqual(["shop/journals/beta-builder-s1.md"]);
    expect(f.previous?.topic).toBe("self-review-2026-11-17");
    expect(f.role_notes?.items.map((r) => [r.role, r.total])).toEqual([["builder", 1]]);
    expect(f.heavy_units?.items.map((u) => [u.unit, u.cpu_h, u.median_cpu_h])).toEqual([["s3", 10, 1]]);
    expect(render(f).join("\n")).toContain("already sent to dev-studio");
    expect(JSON.stringify(f)).not.toContain("tool/");
    expect(JSON.stringify(f)).not.toContain('"project":"tool"');
  });
});

describe("the command", () => {
  test("prints every section headed with its count, and flags the poke during a blocking question", () => {
    const r = ds("tool");
    expect(r.code).toBe(0);
    for (const head of ["## Feedback notes, new or planned (3)", "## Repeated pokes (3 or more) (2)", "## Refusals by reason (2)", "## Failed actions by kind (1)",
      "## Runaway episodes (1)", "## Dearest units by weighted spend (2)", "## Operator questions by project (2)", "## Debriefs written in the window (2)",
      "## Journal lines about failures (2)", "## Previous round", "## Squads it proposed (2)", "## Its notes still planned (1)"]) expect(r.out).toContain(head + "\n");
    expect(r.out).toContain("all-done ×4, from 2026-11-19 09:00Z — FLAG: blocking question 'plan-alpha' was open");
    expect(r.out).not.toContain(EMAIL);
    expect(r.out).not.toContain("events only since");
  });

  test("a --since older than the oldest event marks the events-based headers", () => {
    const r = ds("tool", "--since", String(OLDEST - DAY));
    expect(r.out).toContain("## Refusals by reason (2) — events only since 2026-10-31\n");
    expect(r.out).toContain("## Failed actions by kind (2) — events only since 2026-10-31\n");
    expect(r.out).toContain("## Dearest units by weighted spend (2) — events only since 2026-10-31\n");
    expect(r.out).toContain("## Operator questions by project (2)\n");
  });

  test("--json gives the same data, and nothing is written", () => {
    const before = statSync(join(dir, "loop.db")).mtimeMs;
    const r = ds("tool", "--json");
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out) as Facts;
    const { fixes, audit, merged, ...rest } = j;
    expect(merged?.ref).toBeDefined();
    expect(fixes).toBeDefined();
    expect(audit?.fired).toEqual(["no audit recorded"]);
    expect({ ...rest, notes: j.notes.total }).toEqual({ ...facts("tool"), notes: 3 });
    expect(r.out).not.toContain(EMAIL);
    expect(statSync(join(dir, "loop.db")).mtimeMs).toBe(before);
  });

  test("--help exits 0; a bad call exits 2", () => {
    expect(ds("--help").code).toBe(0);
    expect(ds().code).toBe(2);
    expect(ds("nope").code).toBe(2);
    expect(ds("tool", "--scope", "all").code).toBe(2);
    expect(ds("tool", "--since", "yesterday").code).toBe(2);
    expect(ds("tool", "--since", String(T), "--until", String(T)).code).toBe(2);
  });
});

describe("steering and tokens, for the project that checks dev-studio", () => {
  const since = T - 7 * DAY, before = since - 7 * DAY;
  let root = "", s: Store;
  const ins = (table: string, row: Record<string, unknown>) => insert(s, table, row);
  const request = (project: string | null, kind: string, at: number, payload: object, extra: Record<string, unknown> = {}) =>
    ins("requests", { project, kind, payload, requested_by: "board", created_at: at, ...extra });
  const chat = (project: string, squad: string, who: string, at: number, text: string) => request(project, "chat", at, { text }, { squad, member: `r::/w/${who}` });
  const brief = (date: string, at: number, spent: Record<string, number>) => request("shop", "studio", at, { until: at, spend: spent }, { key: `briefing:shop:${date}`, requested_by: "loop:briefing" });
  const asked = (id: string, at: number, suggestion: string, answer: string, via = "board") =>
    ins("questions", { id, project: "shop", squad: "beta", question: id, title: `title ${id}`, suggestion, answer, doc: {}, blocking: 1, asked_at: at - H, status: "answered", answered_at: at, answered_via: via });
  const usage = (worker: string, role: string, model: string, input: number) => ins("observed_tokens", { worker, model, topic: "beta", role, input, observed_at: T });
  const config = (project: string, key: string, value: string) => s.upsert("config", { project, file: "limits.conf", key }, { value, observed_at: T });
  const read = (label: string) => collect(s, windowOf(s, label, { since: String(since), until: String(T) }, T));

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "review-steering-"));
    s = open(root);
    mkdirSync(join(root, "repos/studio/conventions"), { recursive: true });
    writeFileSync(join(root, "repos/studio/conventions/self-review.md"), "recipe\n");
    ins("projects", { label: "studio", home_repo: `path:${root}/repos/studio`, observed_at: T });
    for (const label of ["shop", "quiet"]) ins("projects", { label, home_repo: `path:${root}/repos/${label}`, observed_at: T });
    config("", "dev_studio_review", "shop");
    config("shop", "self_review", "on");
    config("studio", "self_review", "on");
    ins("members", { project: "shop", squad: "beta", wt: "r::/w/lead", role: "lead", observed_at: T, updated_at: T });
    ins("members", { project: "shop", squad: "alpha", wt: "r::/w/thinker", role: "thinker", observed_at: T, updated_at: T });

    chat("shop", "beta", "lead", since, "why is it stuck");
    chat("shop", "beta", "lead", T, `last one, mail ${EMAIL}`);
    chat("shop", "alpha", "thinker", since + H, "x".repeat(400));
    chat("shop", "beta", "lead", since - 1, "just before the window");
    chat("shop", "beta", "lead", before - 1, "before the window before");
    chat("shop", "beta", "lead", T + 1, "after the window");
    for (let i = 0; i < 205; i++) chat("studio", "gamma", "nobody", since + i, `n${i}`);
    request("shop", "chat", since + H, { text: "typed by a script" }, { requested_by: "cli" });

    asked("q-same", since + H, "Wait", "wait, as you say");
    asked("q-differs", since + H, "Park it", "do it now", "terminal");
    asked("picker-1", since + H, "Park it", "do it now");
    asked("q-mcp", since + H, "Park it", "do it now", "mcp");
    asked("q-early", since - H, "Park it", "do it now");

    request("shop", "dismiss", since + H, { id: "card-bare" }, { result: { ok: true } });
    request("shop", "dismiss", since + H, { id: "card-read", answer: "Mark read" }, { result: { ok: true } });
    request("shop", "dismiss", since + H, { id: "card-refused" }, { result: { ok: false } });
    request("shop", "answer", since + H, { id: "q-same" });
    request("shop", "squad-start", since + H, {});
    request(null, "doctor", since + H, {});

    brief("11-06", before, { beta: 100, alpha: 1000 });
    brief("11-13", since + 60, { beta: 400, alpha: 1500 });
    brief("11-20", T - 60, { beta: 2400, alpha: 1500, fresh: 70 });

    usage("-w-builder", "builder", "opus", 1000);
    usage("-w-builder:review", "review", "sonnet", 300);
    usage("-w-lead", "lead", "<synthetic>", 9999);
    ins("feedback_drafts", { key: "d1", kind: "issue", title: "t", body: "b", state: "filed", repo: "example-org/dev-studio", issue: 12, created_at: T, updated_at: T });
    ins("feedback_drafts", { key: "d3", kind: "add-to", title: "t", body: "b", state: "filed", repo: "example-org/dev-studio", issue: 7, created_at: T, updated_at: T });
    ins("feedback_drafts", { key: "d2", kind: "issue", title: "t", body: "b", state: "review", created_at: T, updated_at: T });
  });
  afterAll(() => { s.close(); rmSync(root, { recursive: true, force: true }); });

  test("board chats: all projects, grouped, clipped, capped, with the window before as counts", () => {
    const c = read("shop").steering!.chats;
    expect([c.total, c.before]).toEqual([208, [{ project: "shop", count: 1 }]]);
    const [shop, studio] = c.projects;
    expect(shop.items.map((i) => [i.squad, i.role, i.text.slice(0, 15)])).toEqual([["alpha", "thinker", "x".repeat(15)], ["beta", "lead", "why is it stuck"], ["beta", "lead", "last one, mail "]]);
    expect(shop.items[0].text.length).toBe(300);
    expect([studio.total, studio.items.length, studio.items[0].text, studio.items[199].text]).toEqual([205, 200, "n5", "n204"]);
    const out = render(read("shop")).join("\n");
    expect(out).toContain("### Board chats (208, showing 203)");
    expect(out).toContain("- beta · lead\n");
    expect(out).not.toContain(EMAIL);
  });

  test("answers that differ, how they were answered, bare dismissals and the other actions", () => {
    const x = read("shop").steering!;
    expect(x.overruled.projects).toEqual([{ project: "shop", total: 1, items: [{ title: "title q-differs", suggestion: "Park it", answer: "do it now" }] }]);
    expect(x.answered).toEqual([{ project: "shop", via: { board: 2, mcp: 1, terminal: 1 } }]);
    expect(x.dismissed).toEqual({ total: 1, projects: [{ project: "shop", total: 1, ids: ["card-bare"] }] });
    expect(x.actions).toEqual([{ project: "(host)", kinds: { doctor: 1 } }, { project: "shop", kinds: { dismiss: 2, "squad-start": 1 } }]);
    const out = render(read("shop"));
    for (const line of ["- title q-differs | suggested: Park it | answered: do it now", "- shop: board ×2, mcp ×1, terminal ×1",
      "- shop (1): card-bare", "- (host): doctor ×1", "- shop: dismiss ×2, squad-start ×1"]) expect(out).toContain(line);
  });

  test("tokens: squads between the briefs nearest each edge, roles and models, and a project without briefs", () => {
    const t = read("shop").tokens!;
    expect(t.projects.find((p) => p.project === "shop")).toEqual({ project: "shop", tokens: 2070, span: { from: "11-13", to: "11-20" },
      before: 800, before_span: { from: "11-06", to: "11-13" }, squads: [{ squad: "beta", tokens: 2000, before: 300 }, { squad: "fresh", tokens: 70, before: 0 }] });
    expect(t.roles).toEqual([{ role: "builder", tokens: 1000 }, { role: "builder review", tokens: 300 }]);
    expect(t.models).toEqual([{ model: "opus", tokens: 1000 }, { model: "sonnet", tokens: 300 }]);
    const out = render(read("shop"));
    for (const line of ["- shop: 2k (11-13 → 11-20); window before: 800 (11-06 → 11-13)", "  - beta: 2k; before: 300",
      "- no snapshot: quiet, studio"]) expect(out).toContain(line);
    // One brief nearest both edges gives no spend, not a spend of 0.
    ins("requests", { project: "quiet", kind: "studio", payload: { until: since, spend: { beta: 5 } }, requested_by: "loop:briefing", created_at: since, key: "briefing:quiet:11-13" });
    expect(read("shop").tokens!.projects.find((p) => p.project === "quiet")).toMatchObject({ tokens: null, span: null });
  });

  test("only the chosen project gets them: a dev-studio one that is not chosen, and any other project round", () => {
    const other = read("studio");
    expect([other.scope, other.tokens === undefined, other.steering === undefined]).toEqual(["dev-studio", true, true]);
    expect(other.posted?.items).toEqual([{ repo: "example-org/dev-studio", issue: 7, comment_only: true }, { repo: "example-org/dev-studio", issue: 12, comment_only: false }]);
    expect(render(other)).toContain("- example-org/dev-studio#12");
    expect(render(other)).toContain("- example-org/dev-studio#7 (comment only, the issue may be another machine's)");
    const quiet = render(read("quiet")).join("\n");
    expect(read("quiet").posted === undefined).toBe(true);
    expect(quiet).not.toMatch(/## (Tokens|Where the operator steered|Merged into dev-studio|Feedback posted)/);
    // The chosen project is not dev-studio: its round stays a project round.
    const shop = render(read("shop")).join("\n");
    expect(read("shop").scope).toBe("project");
    expect(shop).toContain("## Tokens");
    expect(shop).not.toMatch(/## (Merged into dev-studio|Feedback posted)/);
  });

  test("merged into dev-studio: by type and scope against the window before, with this window's titles", async () => {
    const repo = join(root, "merged");
    const git = (at: number, ...a: string[]) => {
      const env = { ...process.env, GIT_AUTHOR_DATE: `@${at} +0000`, GIT_COMMITTER_DATE: `@${at} +0000`, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b.c", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b.c" };
      expect(Bun.spawnSync(["git", "-C", repo, ...a], { env }).exitCode).toBe(0);
    };
    mkdirSync(repo);
    git(T, "init", "-q", "-b", "main");
    for (const [at, title] of [[before + H, "feat(board): old"], [since - H, "fix: older"], [since + H, "feat(board): new page"], [since + 2 * H, "chore: tidy"], [since + 3 * H, "perf(loop)!: faster"]] as const)
      git(at, "commit", "-q", "--allow-empty", "-m", title);
    const m = await mergedOf(repo, since, T);
    expect([m.commits, m.before]).toEqual([3, 2]);
    expect(m.types.map((c) => [c.name, c.now, c.before])).toEqual([["feat", 1, 1], ["chore", 1, 0], ["perf", 1, 0], ["fix", 0, 1]]);
    expect(m.scopes.items.map((c) => [c.name, c.now, c.before])).toEqual([["(none)", 1, 1], ["board", 1, 1], ["loop", 1, 0]]);
    expect(m.titles.items).toEqual(["perf(loop)!: faster", "feat(board): new page"]);
    const out = render({ ...read("studio"), merged: m }).join("\n");
    expect(out).toContain("## Merged into dev-studio (3 commits, 2 in the window before)");
    expect(out).toContain("### feat, fix and perf titles of this window (2)");
    for (const line of ["- feat: 1 (before 1)", "- fix: 0 (before 1)"]) expect(render({ ...read("studio"), merged: m })).toContain(line);
  });
});

describe("fixes in the window", () => {
  const git = (cwd: string, args: string[], at = T) => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_AUTHOR_DATE: `@${at} +0000`, GIT_COMMITTER_DATE: `@${at} +0000` };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete (env as Record<string, string | undefined>)[k];
    const p = Bun.spawnSync(["git", "-C", cwd, ...args], { env });
    if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  };
  function repo(name: string, commits: [string, number, string[]][]) {
    const path = join(dir, "git", name);
    mkdirSync(path, { recursive: true });
    git(path, ["init", "-q", "-b", "main"]);
    commits.forEach(([title, at, files], i) => {
      for (const f of files) file(join(path, f), `${i}\n`);
      git(path, ["add", "--", ...files], at);
      git(path, ["commit", "-q", "-m", title], at);
    });
    return path;
  }

  test("counts on origin/main, past a HEAD that is behind, with the files in order", async () => {
    const path = repo("known", [
      ["fix: before the window", T - 9 * DAY, ["src/old.ts"]],
      ["feat: a thing", T - 6 * DAY, ["src/a.ts", "src/b.ts"]],
      ["fix(board): one", T - 5 * DAY, ["src/b.ts", "src/c.ts", "tests/b.sh", "docs/x.ts", "README.md", "src/b.test.ts"]],
      ["fix!: two", T - 4 * DAY, ["src/b.ts", "src/a.ts"]],
      ["fix: three", T - 2 * DAY, ["src/c.ts", "src/b.ts"]],
    ]);
    git(path, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(path, ["reset", "-q", "--hard", "HEAD~2"]);
    const f = await fixesOf(path, T - 7 * DAY, T);
    expect(f).toEqual({ ref: "origin/main", newest: "2026-11-18", commits: 4, fixes: 3,
      files: { total: 3, items: [{ file: "src/b.ts", fixes: 3 }, { file: "src/c.ts", fixes: 2 }, { file: "src/a.ts", fixes: 1 }] } });
    const out = render({ ...facts("shop"), fixes: f }).join("\n");
    expect(out).toContain("## Fixes in the window (3 of 4 commits titled fix)\n- counted on origin/main, newest commit 2026-11-18\n");
    expect(out).toContain("- src/b.ts: 3\n- src/c.ts: 2\n- src/a.ts: 1\n");
  });

  test("with no remote it reads HEAD, and lists at most ten files", async () => {
    const path = repo("local", [["fix: many", T - DAY, Array.from({ length: 12 }, (_, i) => `f${String(i).padStart(2, "0")}.ts`)]]);
    const f = await fixesOf(path, T - 7 * DAY, T);
    expect([f.ref, f.fixes, f.files.total, f.files.items.length, f.files.items[0].file]).toEqual(["HEAD", 1, 12, 10, "f00.ts"]);
  });

  test("says why nothing was counted", async () => {
    const free = await fixesOf(repo("free", [["Add the thing", T - DAY, ["a.ts"]]]), T - 7 * DAY, T);
    expect([free.commits, free.unavailable]).toEqual([1, "its commit titles follow no `fix:` convention"]);
    for (const path of [join(dir, "no-such-repo"), join(dir, "repos/shop"), ""]) {
      expect((await fixesOf(path, T - 7 * DAY, T)).unavailable).toBe("the repo is not readable on this host");
    }
    const r = ds("shop");
    expect(r.code).toBe(0);
    expect(r.out).toContain("## Fixes in the window\n- not counted: the repo is not readable on this host\n");
  });
});

test("debrief parts: only Learned and Still open, in the heading forms debriefs use", () => {
  expect(debriefParts("Shipped: x\nLearned: a\nStill open:\n- b\nTry it: c")).toEqual({ learned: ["a"], still_open: ["- b"] });
  expect(debriefParts("2. **Shipped:** x\n3. **Learned:** a\nmore\n## 5. Cost\nb")).toEqual({ learned: ["a", "more"], still_open: [] });
});

describe("audit triggers", () => {
  // The real upstream commits: prompt-audit.md on 1 Dec, and after Anthropic's 4 Dec update (#2335).
  const DEC1 = "6e83444ffa", DEC4 = "c82f95bc9d";
  const full = (short: string) => short.padEnd(40, "0");
  let repo = "", findings = "", commit = "", upstream: Record<string, string> = {}, models: Record<string, string> = {};
  let s: Store;
  const deps = (): AuditDeps => ({ checkout: repo, upstream: async (a) => upstream[a], models: () => ({ ...models }) });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
    expect(r.exitCode).toBe(0);
    return r.stdout.toString().trim();
  };
  const numbered = (from: number, n: number) => Array.from({ length: n }, (_, i) => `line ${from + i}\n`).join("");
  // Of the 100 instruction lines at the recorded commit, replace `n`: 2n changed lines, a churn of n%.
  const rewrite = (n: number) => {
    git("reset", "-q", "--hard", commit);
    writeFileSync(join(repo, "AGENTS.md"), numbered(1000, n) + numbered(n, 50 - n));
    writeFileSync(join(repo, "outside.md"), numbered(5000, 500));   // not instruction text
    git("add", "-A");
    git("commit", "-qm", "rewrite");
  };
  const lines = async () => auditLines(await auditFacts(s, "tool", deps()));

  beforeAll(() => {
    repo = join(dir, "checkout");
    mkdirSync(repo);
    git("init", "-qb", "main");
    file(join(repo, "AGENTS.md"), numbered(0, 50));
    file(join(repo, "roles/builder.md"), numbered(0, 50));
    git("add", "-A");
    git("commit", "-qm", "base");
    commit = git("rev-parse", "HEAD");
    findings = join(dir, "tool/squads/audit-picks.md");
    file(findings, "picks\n");
    s = openReadOnly(dir);
  });
  afterAll(() => s.close());
  beforeEach(async () => {
    rmSync(join(recordPath(s, "tool"), ".."), { recursive: true, force: true });
    git("reset", "-q", "--hard", commit);
    upstream = { "prompt-audit": full(DEC4), "harness-audit": full("aaaa") };
    models = { builder: "opus", "builder fallbacks": "claude:sonnet" };
  });
  const record = (at = T - 10 * DAY) => recordAudit(s, "tool", { commit: commit.slice(0, 8), findings, at }, deps());

  test("no record fires `no audit recorded`", async () => {
    expect(await lines()).toEqual(["## Audit triggers", "- fired: no audit recorded", ""]);
  });

  test("the record the command writes is what the next facts read: nothing fired", async () => {
    const { record: written } = await record();
    // Under the state root's folder, the findings path is kept relative to it.
    expect(written).toEqual({ at: T - 10 * DAY, commit, findings: join(dir.split("/").pop()!, "tool/squads/audit-picks.md"), models, upstream });
    expect(await lines()).toEqual(["## Audit triggers",
      `- last audit: ${iso(T - 10 * DAY).slice(0, 10)} on ${commit.slice(0, 8)} — findings ${written.findings}`,
      `- instruction churn since ${commit.slice(0, 8)}: 0% (under 25%)`, "- none fired", ""]);
  });

  test("prompt-audit's 1 Dec commit against the 4 Dec one fires the upstream trigger", async () => {
    upstream["prompt-audit"] = full(DEC1);
    await record();
    upstream["prompt-audit"] = full(DEC4);
    const out = await lines();
    expect(out).toContain(`- fired: upstream prompt-audit ${DEC1} → ${DEC4}`);
    expect(out.join("\n")).not.toContain("upstream harness-audit");
    expect(out).not.toContain("- none fired");
  });

  test("a changed Builder model, and a changed fallback, fire the model trigger", async () => {
    await record();
    models = { builder: "sonnet", "builder fallbacks": "claude:haiku", tester: "opus" };
    expect((await auditFacts(s, "tool", deps())).fired).toEqual(["model builder opus → sonnet", "model builder fallbacks claude:sonnet → claude:haiku", "model tester (none) → opus"]);
  });

  test("churn of 30% fires and 10% does not, the percent shown either way", async () => {
    await record();
    rewrite(30);
    let a = await auditFacts(s, "tool", deps());
    expect([a.churn_pct, a.fired]).toEqual([30, ["instruction churn 30%"]]);
    expect(auditLines(a)).toContain(`- instruction churn since ${commit.slice(0, 8)}: 30% (at or over 25%)`);
    rewrite(10);
    a = await auditFacts(s, "tool", deps());
    expect([a.churn_pct, a.fired]).toEqual([10, []]);
    expect(auditLines(a)).toContain(`- instruction churn since ${commit.slice(0, 8)}: 10% (under 25%)`);
    rewrite(25);
    expect((await auditFacts(s, "tool", deps())).fired).toEqual(["instruction churn 25%"]);
  });

  test("a failed lookup prints `not checked` and fires no trigger", async () => {
    await record();
    const a = await auditFacts(s, "tool", { ...deps(), upstream: async () => { throw new Error("no network"); } });
    expect(a.fired).toEqual([]);
    expect(auditLines(a)).toContain("- upstream: not checked: no network");
    expect(auditLines(a)).toContain("- none fired");
  });

  test("a recorded commit git cannot find prints `churn: not counted`", async () => {
    const { record: written } = await record();
    writeFileSync(recordPath(s, "tool"), JSON.stringify({ ...written, commit: "0".repeat(40) }));
    const a = await auditFacts(s, "tool", deps());
    expect([a.churn_pct, a.fired]).toEqual([null, []]);
    expect(a.unavailable).toEqual([`churn: not counted: git cannot find commit ${"0".repeat(40)}`]);
  });

  test("an unreadable record counts as none, and says so", async () => {
    file(recordPath(s, "tool"), "{");
    const a = await auditFacts(s, "tool", deps());
    expect(a.fired).toEqual(["no audit recorded"]);
    expect(a.unavailable[0]).toStartWith("record: not read: ");
  });

  test("a record is refused for a commit outside the history, a missing findings file or a failed lookup", async () => {
    git("checkout", "-qb", "side");
    git("commit", "-qm", "side", "--allow-empty");
    const side = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    const run = (over: object, d = deps()) => recordAudit(s, "tool", { commit, findings, at: T, ...over }, d);
    await expect(run({ commit: side })).rejects.toThrow(`commit '${side}' is not in the history of`);
    await expect(run({ commit: "beef" })).rejects.toThrow("commit 'beef' is not in the history of");
    await expect(run({ findings: "nowhere.md" })).rejects.toThrow("no findings file at 'nowhere.md'");
    await expect(run({}, { ...deps(), upstream: async () => { throw new Error("no network"); } })).rejects.toThrow("was not looked up: no network");
    expect(existsSync(recordPath(s, "tool"))).toBe(false);
  });

  test("the models are the rows `ds roles list` prints: the project's over the defaults, with fallbacks", () => {
    const m = roleModels(s, "tool");
    const listed = JSON.parse(Bun.spawnSync([DS, "roles-ts", "list", "--json", "tool"], { env: { ...process.env, DS_STATE_ROOT: dir, CODEX_HOME: dir } }).stdout.toString()) as
      { roles: { role: string; agent: string; model: string; fallbacks: string }[] };
    expect(listed.roles.length).toBeGreaterThan(3);
    for (const r of listed.roles) {
      expect(m[r.role]).toBe(r.agent === "claude" ? r.model : `${r.agent}:${r.model}`);
      expect(m[`${r.role} fallbacks`]).toBe(r.fallbacks && r.fallbacks !== "-" ? r.fallbacks : undefined);
    }
  });

  test("`ds review audited` writes the record `ds review-input` reads; a project round has no section", () => {
    // A fake gh: the command and the facts look the upstream commits up through it.
    const gh = join(dir, "fake-gh");
    writeFileSync(gh, `#!/bin/sh\necho ${full(DEC4)}\n`, { mode: 0o755 });
    const env = { ...process.env, DS_STATE_ROOT: dir, DS_NOW: String(T), DS_GH: gh };
    const ds = (...args: string[]) => {
      const r = Bun.spawnSync([DS, ...args], { env });
      return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
    };
    const head = Bun.spawnSync(["git", "-C", import.meta.dir, "rev-parse", "HEAD"]).stdout.toString().trim();
    const done = ds("review", "audited", "tool", "--commit", head, "--findings", findings, "--at", "2026-11-12");
    expect([done.code, done.err]).toEqual([0, ""]);
    const facts = ds("review-input", "tool", "--scope", "dev-studio");
    expect(facts.out).toContain(`## Audit triggers\n- last audit: 2026-11-12 on ${head.slice(0, 8)}`);
    expect(JSON.parse(ds("review-input", "tool", "--scope", "dev-studio", "--json").out).audit.last.commit).toBe(head);
    const project = ds("review-input", "tool", "--scope", "project");
    expect(project.code).toBe(0);
    expect(project.out).not.toContain("Audit triggers");
    expect(ds("review-input", "tool", "--scope", "project", "--json").out).not.toContain('"audit"');
    for (const [args, said] of [[["tool", "--commit", head], "--commit and --findings"], [["nope", "--commit", head, "--findings", findings], "no project 'nope'"],
      [["tool", "--commit", head, "--findings", findings, "--at", "yesterday"], "--at takes a date"]] as const) {
      const bad = ds("review", "audited", ...args);
      expect(bad.code).toBe(2);
      expect(bad.err).toContain(said);
    }
  });
});
