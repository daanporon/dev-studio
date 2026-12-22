// main-red-fixture.ts — a temp state root whose squads work in made-up repos, and a loop that reads made-up runs on
// their default branch (observers/main-health.ts) and raises, clears and answers the red-main card on it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import alertFulfiller from "../../bin/loop/fulfil/alert.ts";
import clearFulfiller from "../../bin/loop/fulfil/clear.ts";
import studioFulfiller from "../../bin/loop/fulfil/studio.ts";
import type { BranchRun } from "../../bin/loop/observers/github.ts";
import { mainHealthObserver } from "../../bin/loop/observers/main-health.ts";
import alerts from "../../bin/loop/reconcilers/alerts.ts";
import mainRed from "../../bin/loop/reconcilers/main-red.ts";

export const T = 1_800_000_000, MIN = 60, HOUR = 3600;
export const TESTS = 7, NIGHTLY = 8;

/** A finished run of a workflow, `at` when it finished. */
export const run = (id: number, conclusion: string, at: number, o: Partial<BranchRun> = {}): BranchRun =>
  ({ id, name: "tests", event: "push", status: "completed", conclusion, head: `c0ffee${id}`, workflow: TESTS, attempt: 1, at, ...o });

export function mainRedFixture(squads: { project: string; topic: string; repo: string; status?: string }[]) {
  const dir = mkdtempSync(join(tmpdir(), "zzmainred-")), s: Store = open(dir);
  const runs: Record<string, BranchRun[] | null> = {}, reads: string[] = [];
  for (const { project, topic, repo, status = "running" } of squads) {
    mkdirSync(join(dir, project, "squads"), { recursive: true });
    s.upsert("projects", { label: project }, { observed_at: T });
    s.upsert("squads", { project, topic }, { status, repo: `path:/${repo}`, doc: "{}", observed_at: T, updated_at: T });
    s.upsert("members", { project, wt: `wt-${project}-${topic}` }, { squad: topic, role: "lead", suffix: "", status: "active", observed_at: T, updated_at: T });
    s.upsert("config", { project, file: "github", key: `repo:path:/${repo}` }, { value: repo, observed_at: T });
    s.upsert("config", { project, file: "github", key: `default_branch:${repo}` }, { value: "main", observed_at: T });
  }
  const projects = [...new Set(squads.map((q) => q.project))];
  const read = async (repo: string, branch: string) => { reads.push(`${repo}@${branch}`); return runs[repo] ?? null; };
  const actuator = new LoopActuator({ orca: new FakeBackend(), fulfillers: [studioFulfiller, alertFulfiller, clearFulfiller] });
  const loop = new Loop(s, { observers: [mainHealthObserver({ runs: read, budgetMs: 5000 })], reconcilers: [mainRed, alerts, studioFulfiller, alertFulfiller, clearFulfiller] as never }, actuator, { projects: () => projects });
  loop.boot(T);
  const cards = (project: string): Row[] => {
    const f = join(dir, project, "alerts.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts ?? []) : [];
  };
  return {
    s, dir, reads, cards,
    /** What the repo's runs are from now on; null is a failed read. */
    set: (repo: string, now: BranchRun[] | null) => { runs[repo] = now; },
    /** Two ticks, with alerts.json read back before each, as the state observer does. */
    tick: async (at: number) => {
      for (const t of [at, at + 5]) {
        s.db.run("DELETE FROM observed_alerts");
        for (const project of projects) for (const c of cards(project)) s.upsert("observed_alerts", { project, id: String(c.id) }, { doc: JSON.stringify(c), observed_at: t });
        await loop.tick(t); await actuator.drain();
      }
    },
    answer: (project: string, id: unknown, said: string) => s.request("dismiss", { id: String(id), answer: said }, { project, by: "board" }),
    starts: () => (s.db.query("SELECT project, payload FROM requests WHERE kind = 'squad-start' ORDER BY id").all() as Row[]).map((r) => ({ project: String(r.project), ...JSON.parse(String(r.payload)) })),
    told: () => (s.db.query("SELECT project || '/' || squad AS lead FROM messages WHERE to_role = 'lead' ORDER BY id").all() as { lead: string }[]).map((r) => r.lead),
  };
}
