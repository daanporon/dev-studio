// self-start-fixture.ts — a temp state root with one made-up squad (shop/feat) whose Thinker asks about a direction, writes a
// small plan on the operator's answer and starts it with the real ask-operator.sh; a loop that raises, answers and clears its
// cards with the real fulfillers and queues Builders; and lifecycle ticks that only record what they would do to its PRs.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import picker from "../../bin/loop/core/decide.ts";
import { DIRS, load, type Action, type Actuator } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { alertRows } from "../../bin/loop/db/import-json.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import * as questions from "../../bin/loop/messages/questions.ts";
import alerts from "../../bin/loop/reconcilers/alerts.ts";
import dependencyWaits from "../../bin/loop/reconcilers/dependency-waits.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import ready from "../../bin/loop/reconcilers/ready.ts";
import requests from "../../bin/loop/reconcilers/requests.ts";
import selfStart from "../../bin/loop/reconcilers/self-start.ts";

export const ROOT = join(import.meta.dir, "..", "..");
export const T = 1_800_000_000, NWO = "acme/shop", LINE = "It does exactly the note you picked, on one page, and touches no shared file.";
export const LEAD = "wt-lead::/ws/lead", THINKER = "wt-th::/ws/thinker";
const P = "shop", SQ = "feat";
const fulfillers = (await load<Fulfiller>(DIRS.fulfil)).filter((f) => f.kinds);

export type PlanParts = { units?: string[]; risky?: string; extra?: string };
export const UNITS = ["U1 — Add the note — deps: none — Tier: standard", "U2 — Show the note — deps: none — Tier: standard"];
export const planText = ({ units = UNITS, risky = "nothing. It is one page.", extra = "" }: PlanParts = {}): string =>
  ["# Note plan", "", "## In plain words", "", "- **What you get:** a note on the page.", "- **Steps:** two changes.", `- **Risky or can't be undone:** ${risky}`,
    "- **Cost and time:** a few runs.", "- **You are approving:** the note.", "", "## Units", "", ...units, "", extra, ""].join("\n");

export type Rig = ReturnType<typeof selfStartRig>;
export function selfStartRig(o: { setting?: "on" | "off" | null; autonomy?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "zzselfstart-")), s: Store = open(root);
  writeFileSync(join(root, ".loop-migrated"), "");
  const dir = join(root, P, "squads"), state = join(dir, `${SQ}.json`), plan = join(dir, `${SQ}-note-plan.md`);
  mkdirSync(dir, { recursive: true });
  const members = [{ role: "lead", suffix: "", wt: LEAD }, { role: "thinker", suffix: "", wt: THINKER }];
  const doc = { type: "feature", status: "running", repo: "path:/x/shop", lead_wt: LEAD, autonomy: o.autonomy ?? "checkpoints", framing: "Notes.", waiting_on_you: [], units: [], members };
  s.upsert("projects", { label: P }, { observed_at: T });
  s.upsert("squads", { project: P, topic: SQ }, { type: "feature", status: "running", repo: doc.repo, lead_wt: LEAD, backend: "tmux", worktree_provider: "git", autonomy: doc.autonomy, doc: JSON.stringify(doc), observed_at: T, updated_at: T });
  for (const m of members) {
    s.upsert("members", { project: P, squad: SQ, role: m.role, suffix: "" }, { wt: m.wt, status: "running", want: "running", observed_at: T, updated_at: T });
    s.upsert("observed_workers", { project: P, wt: m.wt }, { state: "idle", since: null, observed_at: T });
  }
  const conf = (file: string, key: string, value: string) => s.upsert("config", { project: P, file, key }, { value, observed_at: T });
  conf("github", `repo:${doc.repo}`, NWO); conf("github", `default_branch:${NWO}`, "main");
  conf("limits.conf", "auto_merge", "squash");
  if (o.setting !== null) conf("limits.conf", "plan_self_start", o.setting ?? "on");
  writeFileSync(state, JSON.stringify(doc)); writeFileSync(plan, planText());

  const log = join(root, "backend.log"), stub = join(root, "backend.sh");
  writeFileSync(stub, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${log}"\ncase "$1" in current) echo wt_me ;; esac\n`); chmodSync(stub, 0o755);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DS_|ORCA_|CLAUDE_PROJECT_DIR|BACKEND)/.test(k)));
  const run = (cmd: string[], member = "", at = T, env: Record<string, string> = {}) => {
    const r = Bun.spawnSync(cmd, { cwd: root, env: { ...clean, PWD: root, TZ: "UTC", DS_STATE_ROOT: root, DS_NOW: String(at), BACKEND: stub, ORCH: stub, ...(member ? { DS_MEMBER: `${P}/${SQ}/${member}` } : {}), ...env } });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
  };
  const role = (script: string) => join(ROOT, "bin", "role", script);
  const ss = (args: string[], member = "", at = T) => run([role("squad-state.sh"), state, ...args], member, at);
  const approval = (extra: string[], o2: { member?: string; id?: string; doc?: string; at?: number; env?: Record<string, string> } = {}) => run([role("ask-operator.sh"), state, o2.id ?? "plan-note", "thinker", "true",
    "--title", "Approve the note plan?", "--question", "Approve?", "--option", "approved", "builds", "--option", "changes", "revise",
    "--recommend", "approved", "--why", "small", "--doc", o2.doc ?? plan, ...extra], o2.member ?? "thinker", o2.at ?? T, o2.env);

  const act = new LoopActuator({ orca: new FakeBackend(), fulfillers });
  const loop = new Loop(s, { observers: [], reconcilers: [picker, dependencyWaits, ready, requests, selfStart, alerts, ...fulfillers] as never }, act, { projects: () => [P] });
  loop.boot(T);
  const life = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act() { /* record only */ } } as Actuator, { projects: () => [P] });
  life.boot(T);
  const prTick = async (at: number): Promise<Action[]> => (await life.tick(at)).actions.filter((a) => a.kind === "merge" || a.kind === "merge-disarm");
  const readAlerts = (at: number) => {
    s.db.run("DELETE FROM observed_alerts");
    for (const r of alertRows(root, P)) s.upsert("observed_alerts", r.key, { ...r.set, observed_at: at });
  };
  const cards = (): Row[] => alertRows(root, P).map((r) => JSON.parse(String((r.set as Row).doc)) as Row).filter((c) => c.kind === "plan_self_started" || c.kind === "plan_stopped");

  return {
    root, s, plan, state, run, ss, cards, conf, approval,
    ds: (args: string[], member = "", env: Record<string, string> = {}) => run([join(ROOT, "bin", "ds"), ...args], member, T, env),
    /** A question of the squad, answered through `via` (null leaves it open). */
    pick: (id: string, via: questions.Via | null = "board", entry: Row = {}) => {
      questions.open(s, P, SQ, { id, asker: "thinker", title: "Where does the note go?", question: "Where?", blocking: true, ...entry });
      if (via) questions.answer(s, P, SQ, id, "on the page", via);
    },
    /** The Thinker's self-start call on `direction`. */
    start: (direction = "q-dir", o2: { member?: string; id?: string; doc?: string; env?: Record<string, string> } = {}) => approval(["--self-start", LINE, "--direction", direction], o2),
    handoff: () => run([role("approve-handoff.sh"), state, plan, LEAD], "thinker"),
    sent: () => { try { return readFileSync(log, "utf8"); } catch { return ""; } },
    /** The Lead registers the plan. */
    register: () => ss(["register-plan", plan], "lead"),
    slugs: () => (s.db.query("SELECT slug FROM units WHERE project = ? AND squad = ? ORDER BY id").all(P, SQ) as Row[]).map((u) => String(u.slug)),
    /** The unit's Builder runs and has a finished, merge-ready PR (or a merged one). */
    pr: (slug: string, n: number, { armed = false, state: st = "OPEN" } = {}) => {
      const wt = `wt-${slug}::/ws/${slug}`;
      s.db.run("UPDATE units SET status = 'dispatched', pr = ?, builder_wt = ? WHERE slug = ?", [String(n), wt, slug]);
      s.upsert("members", { project: P, squad: SQ, role: "builder", suffix: slug }, { wt, status: "running", want: "running", want_by: "loop", started: T - 600, observed_at: T, updated_at: T });
      s.upsert("observed_workers", { project: P, wt }, { state: "idle", since: null, observed_at: T });
      s.upsert("observed_worktrees", { project: P, wt }, { path: `/ws/${slug}`, branch: `feat-${slug}`, observed_at: T });
      s.upsert("observed_prs", { project: P, ref: `${NWO}#${n}` }, { pr: n, repo: NWO, head: `feat-${slug}`, state: st, verdict: "ready", base: "main", mergeable: "MERGEABLE", since: T,
        reasons: JSON.stringify(""), doc: JSON.stringify({ headRefOid: `h${n}`, autoMergeRequest: armed ? { enabledAt: "2027-01-15T00:00:00Z" } : null }), observed_at: T });
      s.db.run("INSERT OR IGNORE INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES (?, ?, ?, ?, ?, NULL, 'ok', 'PR', ?)",
        [`finish-unit:${P}/${SQ}/${slug}@h${n}:ok`, P, SQ, `${P}/${SQ}/builder-${slug}`, slug, T]);
    },
    builders: () => (s.db.query("SELECT suffix, want, status FROM members WHERE project = ? AND role = 'builder' ORDER BY suffix").all(P) as Row[]),
    pauses: () => (s.db.query("SELECT suffix FROM pause_intents WHERE project = ? AND source = 'dependency' AND cleared_at IS NULL ORDER BY suffix").all(P) as Row[]).map((r) => r.suffix),
    decisions: () => s.db.query("SELECT * FROM afk_decisions ORDER BY id").all() as Row[],
    question: (id: string) => s.db.query("SELECT status, answer, answered_via, doc FROM questions WHERE id = ? ORDER BY seq DESC LIMIT 1").get(id) as Row | null,
    approved: () => (JSON.parse(ss(["get"]).out).approved_plans ?? []) as string[],
    /** Two loop ticks, alerts.json read back around each, as the state observer does. */
    tick: async (at: number) => {
      const was = process.env.DS_NOW;
      for (const t of [at, at + 5]) {
        readAlerts(t);
        process.env.DS_NOW = String(t);
        await loop.tick(t); await act.drain();
      }
      readAlerts(at + 5);
      if (was === undefined) delete process.env.DS_NOW; else process.env.DS_NOW = was;
    },
    /** What a lifecycle tick would do to the PRs: "merge <unit>" and "disarm <unit>". */
    prActions: async (at: number) => (await prTick(at)).map((a) => `${a.kind === "merge" ? "merge" : "disarm"} ${(a.payload as Row).unit}`).sort(),
    prTick,
    /** The operator's answer to a card on the board; returns the request's result. */
    press: (card: Row, said: string) => {
      const id = Number((s.request("dismiss", { id: String(card.id), answer: said }, { project: P, by: "board" }) as unknown as { row?: Row; id?: number }).row?.id ?? s.db.query("SELECT max(id) AS id FROM requests").get()!.id);
      return () => JSON.parse(String((s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as Row).result ?? "null")) as Row | null;
    },
  };
}
