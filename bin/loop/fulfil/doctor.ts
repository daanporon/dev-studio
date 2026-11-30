// fulfil/doctor.ts — kind `doctor` (ds-doctor U2): `ds doctor`'s request. The host checks (bin/lib/host-checks.ts) run
// here, in the loop's own process, so they see the loop's env and PATH, never the shell's. Like account-add, the run is
// a background step: a slow `git ls-remote` never holds a tick. The host's checks run in parallel and are capped at 40 s
// (HOST_CAP_MS, a capped one shows `no answer in 40s`), below the CLI's 60 s wait, so an answer is always written.
// The result is `{ok: true, hosts: [{host: "local", checks: [{check, status, detail, fix}, …]}]}`.
// U3: main adds one block per accepted side host, each run by that host's own loop through the `doctor` host job (all in
// parallel, each under the same cap); a host with no live link, one that runs an older dev-studio and one that does not
// answer in time are one line each. On a side host (a root `ds join` made) the request is answered with that host's
// own checks plus its `link` check, and nothing is asked of main or of other hosts.
import { finishRequest, requestActions, type Exec, type Fulfiller, type Result } from "../core/actuator.ts";
import type { Row, Store } from "../core/store.ts";
import { runChecks, sideChecks, versionCheck, HOST_CAP_MS, type Check, type Opts } from "../../lib/host-checks.ts";
import { readSideConfig } from "../../lib/loop-unit.ts";
import { codeRev } from "../../link/client.ts";
import { doctorOn, type DoctorAnswer, type JobOpts } from "../../link/host-jobs.ts";
import { readSideStatus } from "../../link/side.ts";
import { hostLink } from "../squad/host-reach.ts";

type Block = { host: string; checks: Check[] };
const line = (check: string, status: Check["status"], detail: string, fix: string): Check => ({ check, status, detail, fix });
const when = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z" : "an unknown time");

/** One accepted side host's block, asked through its link; never throws, never waits past `capMs`. */
export async function hostBlock(store: Store, host: string, mainRev: string, jobs: JobOpts, capMs: number, ask = doctorOn): Promise<Block> {
  const link = hostLink(store, host);
  if (link.state !== "online") {
    return { host, checks: [line("link", "fail", `link down since ${when(link.since)}`, "start its side loop (ds join <main> on it)")] };
  }
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((res) => { t = setTimeout(() => res("late"), capMs); });
  try {
    const a = await Promise.race([ask(host, jobs), late]);
    if (a === "late") return { host, checks: [line("doctor", "fail", `no answer in ${Math.round(capMs / 1000)}s`, "run ds doctor again; a host that never answers has a stuck side loop")] };
    const ans = a as DoctorAnswer;
    return { host, checks: [...ans.checks, versionCheck(ans.commit, mainRev)] };
  } catch (e) {
    const m = (e as Error).message;
    if (/unknown job/.test(m)) return { host, checks: [line("doctor", "warn", "runs an older dev-studio: it does not know the doctor job", "ds update on main reaches it")] };
    return { host, checks: [line("doctor", "fail", `no answer: ${m.slice(0, 160)}`, "check the link (ds board, hosts), then run ds doctor again")] };
  } finally { clearTimeout(t); }
}

export function doctor(opts: Pick<Opts, "deps" | "repos" | "roots" | "capMs"> = {}): Fulfiller {
  return {
    name: "doctor",
    scope: "host",
    kinds: ["doctor"],
    run: (ctx) => requestActions(ctx, ["doctor"]),
    exec(a, x: Exec): Result {
      const id = Number((a.payload as { request?: number }).request);
      const row = x.store.get("requests", { id }) as Row | null;
      if (!row) return { dropped: "no such request" };
      if (row.done_at != null) return { done: true, result: "already done" };
      return {
        background: (async (): Promise<Result> => {
          const cfg = readSideConfig(x.store.root);
          const hosts: Block[] = [];
          if (cfg) {
            hosts.push({ host: cfg.name, checks: await sideChecks(x.store, readSideStatus(x.store.root), opts) });
          } else {
            const jobs = { root: x.store.root, ...x.act.hostJobs() };
            const cap = opts.capMs ?? HOST_CAP_MS, rev = codeRev();
            // `ds doctor --host local` (ds up): this host only, no side host asked.
            const only = (a.payload as { host?: string }).host === "local";
            const names = only ? [] : (x.store.db.query("SELECT name FROM hosts WHERE status = 'accepted' ORDER BY name").all() as { name: string }[]).map((h) => h.name);
            const [local, ...sides] = await Promise.all([
              runChecks(x.store, { side: false, ...opts }).then((checks): Block => ({ host: "local", checks })),
              ...names.map((n) => hostBlock(x.store, n, rev, jobs, cap)),
            ]);
            hosts.push(local, ...sides);
          }
          finishRequest(x.store, a, { ok: true, hosts }, x.now);
          const checks = hosts.flatMap((h) => h.checks);
          return { done: true, result: `${checks.filter((c) => c.status === "fail").length} failed of ${checks.length}` };
        })(),
      };
    },
  };
}

export default doctor();
