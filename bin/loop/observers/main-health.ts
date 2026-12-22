// main-health.ts — reads the runs on the default branch of every repo a project's squads work in, and keeps how each
// workflow stands there (squad/main-health.ts has the rows and the rules; reconcilers/main-red.ts acts on them).
//
// Host scope: one `gh api` call per repo every DS_LOOP_MAIN_S (300) seconds, for its newest 100 finished runs. Only
// `push` and `schedule` runs count: a run somebody starts by hand, or one on a pull request, is not main's health.
// The default branch is the one the github observer recorded, so a repo it never read waits for it. A failed read keeps
// what was read last and is counted on the repo's `main-read` row. A slow answer is applied on the tick after it lands,
// as in ticket-deps.ts.
import type { Observer } from "../core/plugins.ts";
import type { Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { judge, mainOf, mains, READ_KIND, repoOwners, saveMain } from "../squad/main-health.ts";
import { ghRuns, type BranchRun, type Runs } from "./github.ts";

const interval = () => envInt("DS_LOOP_MAIN_S", 300);
const COUNTS = new Set(["push", "schedule"]);

type Due = { repo: string; branch: string };

function dueRepos(store: Store, now: number): Due[] {
  const out: Due[] = [];
  for (const repo of repoOwners(store).keys()) {
    const branch = (store.db.query("SELECT value FROM config WHERE file = 'github' AND key = ? AND value != '' ORDER BY observed_at DESC LIMIT 1").get(`default_branch:${repo}`) as { value: string } | null)?.value;
    if (branch && Number(store.get("episodes", { project: "", subject: repo, kind: READ_KIND })?.next_at ?? 0) <= now) out.push({ repo, branch });
  }
  return out;
}

function settle(store: Store, { repo, branch }: Due, runs: BranchRun[] | null, at: number): void {
  const key = { project: "", subject: repo, kind: READ_KIND }, next_at = at + interval();
  if (!runs) {
    const was = store.get("episodes", key); // observed_at stays that of the newest good read, 0 when there was none
    store.upsert("episodes", key, { count: Number(was?.count ?? 0) + 1, next_at, source: "loop", observed_at: Number(was?.observed_at ?? 0) });
    return;
  }
  const owners = repoOwners(store).get(repo) ?? [], by = new Map<string, BranchRun[]>();
  for (const m of mains(store)) if (m.repo === repo) by.set(m.subject, []);
  for (const r of runs) {
    if (r.workflow === null || !COUNTS.has(r.event)) continue;
    const subject = `${repo}|${r.workflow}`;
    by.set(subject, [...(by.get(subject) ?? []), r]);
  }
  store.tx(() => {
    for (const [subject, own] of by) {
      const health = judge(mainOf(store, subject)?.health ?? null, own, branch, owners[0] ?? "", at);
      if (!health) continue;
      // The project that owned the spell is gone: its cards are another one's now.
      if (health.spell && !owners.includes(health.spell.project)) health.spell.project = owners[0] ?? "";
      saveMain(store, subject, health, at);
    }
    store.upsert("episodes", key, { count: 0, next_at, source: "loop", observed_at: at });
  });
}

export function mainHealthObserver(opts: { runs?: Runs; budgetMs?: number } = {}): Observer {
  const read = opts.runs ?? ghRuns(30_000, "status=completed&exclude_pull_requests=true&per_page=100");
  type Flight = { at: number; got: [Due, BranchRun[] | null][]; done: boolean };
  let flight = null as Flight | null;
  // One repo that cannot be settled counts as a failed read of it, and does not hold up the others.
  const apply = (store: Store, f: Flight) => {
    flight = null;
    const errors: unknown[] = [];
    for (const [due, runs] of f.got) try { settle(store, due, runs, f.at); } catch (e) { errors.push(e); settle(store, due, null, f.at); }
    if (errors.length) throw errors[0];
  };
  return {
    name: "main-health",
    scope: "host",
    async run({ store, now }) {
      if (flight && !flight.done) return;
      if (flight) return apply(store, flight);
      const due = dueRepos(store, now);
      if (!due.length) return;
      const f: Flight = { at: now, got: [], done: false };
      flight = f;
      const p = Promise.all(due.map(async (d) => { f.got.push([d, await read(d.repo, d.branch).catch(() => null)]); })).finally(() => { f.done = true; });
      await Promise.race([p, Bun.sleep(opts.budgetMs ?? 1500)]);
      if (f.done) apply(store, f);
    },
  };
}

export default mainHealthObserver();
