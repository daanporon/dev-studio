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
import { mainGitEmail, mainRepos, defaultDeps, runChecks, sideChecks, versionCheck, HOST_CAP_MS, type Check, type Opts } from "../../lib/host-checks.ts";
import { readSideConfig } from "../../lib/loop-unit.ts";
import { codeRev } from "../../link/client.ts";
import { doctorOn, type DoctorAnswer, type JobOpts } from "../../link/host-jobs.ts";
import { readSideStatus } from "../../link/side.ts";
import { hostLink } from "../squad/host-reach.ts";
import { isTestProject } from "../settings/projects.ts";
import { studioFolderThere, studioView, pickHandle, STUDIO_SQUAD } from "../squad/studio.ts";

type Block = { host: string; checks: Check[] };
const line = (check: string, status: Check["status"], detail: string, fix: string): Check => ({ check, status, detail, fix });
const when = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z" : "an unknown time");

/** The `studio` check of main's local block: a warn "no Studio running for <label> since <time>" for each project on this host
 *  (test-named ones left out) with no adopted Studio, and no line for one whose Studio runs. The time is the Studio's last
 *  release, else its member row's last change. */
export function studioChecks(store: Store): Check[] {
  const labels = (store.db.query("SELECT label FROM projects ORDER BY label").all() as { label: string }[]).map((p) => p.label).filter((l) => !isTestProject(l));
  return labels.flatMap((label): Check[] => {
    const v = studioView(store, label);
    if (v && pickHandle(v)) return [];
    const ev = store.db.query("SELECT MAX(at) AS at FROM events WHERE kind = 'studio_released' AND project = ? AND squad = ?").get(label, STUDIO_SQUAD) as { at: number | null } | null;
    const since = ev?.at ?? (v?.member?.updated_at as number | null | undefined) ?? null;
    const up = `run \`ds up ${label}\``;
    const fix = v && v.candidates.length > 1 ? "close the extra one" : v && studioFolderThere(v.wt) ? `press Start Studio on the board (the header or Settings › Doctor), or ${up}` : up;
    // `project` is what puts the board's Start Studio button on this line.
    return [{ ...line("studio", "warn", `no Studio running for ${label} since ${when(since ? Number(since) : null)}`, fix), project: label }];
  });
}

const LINK_CLOSED = /ECONNRESET|socket connection was closed|socket (?:was )?(?:closed|reset)|closed the link|link (?:was )?(?:closed|reset)/i;
/** The first line of an error, its `host <h>: doctor: ` prefix gone, cut at a word boundary under 200 characters. */
function reason(host: string, m: string): string {
  let r = (m.split("\n")[0] ?? "").trim();
  const pre = `host ${host}: doctor: `;
  if (r.startsWith(pre)) r = r.slice(pre.length);
  if (r.length > 200) { const cut = r.lastIndexOf(" ", 200); r = r.slice(0, cut > 0 ? cut : 200).trimEnd() + "…"; }
  return r;
}

/** One accepted side host's block, asked through its link; never throws, never waits past `capMs`. A dropped link (the side's
 *  loop restarting after an update) is asked once more after `retryMs`; the one `late` timer still bounds both asks. */
export async function hostBlock(store: Store, host: string, mainRev: string, jobs: JobOpts, capMs: number, ask = doctorOn, retryMs = 3000, mainEmail = "", repos: string[] = mainRepos(store)): Promise<Block> {
  const link = hostLink(store, host);
  if (link.state !== "online") {
    return { host, checks: [line("link", "warn", `link down since ${when(link.since)}`, "if it should be online, start its side loop (ds join <main> on it)")] };
  }
  let t: ReturnType<typeof setTimeout> | undefined, w: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((res) => { t = setTimeout(() => res("late"), capMs); });
  const asked = async (): Promise<DoctorAnswer> => {
    try { return await ask(host, jobs, mainEmail, repos); } catch (e) {
      if (/unknown job/.test((e as Error).message)) throw e;
      await new Promise((r) => { w = setTimeout(r, retryMs); });
      return await ask(host, jobs, mainEmail, repos);
    }
  };
  try {
    const a = await Promise.race([asked(), late]);
    if (a === "late") return { host, checks: [line("doctor", "fail", `no answer in ${Math.round(capMs / 1000)}s`, "run ds doctor again; a host that never answers has a stuck side loop")] };
    return { host, checks: [...a.checks, versionCheck(a.commit, mainRev)] };
  } catch (e) {
    const m = (e as Error).message ?? String(e);
    if (/unknown job/.test(m)) return { host, checks: [line("doctor", "warn", "runs an older dev-studio: it does not know the doctor job", "ds update on main reaches it")] };
    if (LINK_CLOSED.test(m)) return { host, checks: [line("doctor", "fail", "no answer: the link closed while asking (its loop may be restarting)", "run ds doctor again in a minute; if it keeps failing, check the link (ds board, hosts)")] };
    return { host, checks: [line("doctor", "fail", `no answer: ${reason(host, m)}`, "check the link (ds board, hosts), then run ds doctor again")] };
  } finally { clearTimeout(t); clearTimeout(w); }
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
            const email = await mainGitEmail(opts.deps ?? defaultDeps());
            // `ds doctor --host local` (ds up): this host only, no side host asked.
            const only = (a.payload as { host?: string }).host === "local";
            const names = only ? [] : (x.store.db.query("SELECT name FROM hosts WHERE status = 'accepted' ORDER BY name").all() as { name: string }[]).map((h) => h.name);
            const [local, ...sides] = await Promise.all([
              runChecks(x.store, { side: false, ...opts }).then((checks): Block => ({ host: "local", checks })),
              ...names.map((n) => hostBlock(x.store, n, rev, jobs, cap, doctorOn, 3000, email)),
            ]);
            local.checks.push(...studioChecks(x.store));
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
