// squad/archive-warns.ts — what an archive of a squad would lose: the uncommitted edits in its Builders' folders.
// Read-only: the live Builder members and the squad's kept leftovers of retired ones are probed (io/wt-probe.ts,
// on a side host through its probe job), and each dirty one is one line. Untracked files under `.scratch/` and
// `.lavish/` do not count, as the archive copies them out. The board's Archive confirm and close-squad.sh show these.
import { existsSync } from "node:fs";
import { probeOn, type JobOpts } from "../../link/host-jobs.ts";
import { squadDoc } from "../db/export-json.ts";
import { mergedUnit } from "../pause/pause-conditions.ts";
import { hostOf, onSide } from "./backend.ts";
import type { Row, Store } from "../core/store.ts";

type Target = { wt: string; path: string; host: string; name: string; unit: Row | null };

const pathOf = (store: Store, project: string, wt: string): string =>
  String(store.get("observed_worktrees", { project, wt })?.path ?? (wt.includes("::") ? wt.split("::").at(-1) : "") ?? "");

function targets(store: Store, project: string, topic: string): Target[] {
  const builders = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role = 'builder' AND wt IS NOT NULL ORDER BY id")
    .all(project, topic) as Row[];
  const units = store.db.query("SELECT * FROM units WHERE project = ? AND squad = ?").all(project, topic) as Row[];
  const out = new Map<string, Target>();
  const add = (wt: string, path: string, m: Row | undefined, slug: string) => {
    const unit = units.find((u) => u.slug === slug) ?? units.find((u) => u.builder_wt === wt) ?? null;
    const name = unit ? String(unit.slug) : slug || `builder${m?.suffix ? `-${m.suffix}` : ""}`;
    out.set(wt, { wt, path, host: hostOf(m), name, unit });
  };
  for (const m of builders) if (String(m.status ?? "") !== "gone") add(String(m.wt), pathOf(store, project, String(m.wt)), m, String(m.suffix ?? ""));
  const left = (squadDoc(store, project, topic)?.leftovers ?? []) as Row[];
  for (const l of Array.isArray(left) ? left : []) {
    const wt = String(l?.wt ?? ""), m = builders.findLast((b) => b.wt === wt);
    if (!wt || out.has(wt) || !(l.unit || m)) continue; // a Tester's or Lead's leftover is not a Builder's
    add(wt, String(l.path ?? ""), m, String(l.unit ?? m?.suffix ?? ""));
  }
  return [...out.values()];
}

/** A folder that is already removed has nothing to lose. */
const gone = (store: Store, t: Target): boolean => !t.path
  || (onSide(t.host) ? store.get("worktrees", { host: t.host, path: t.path })?.gone_at != null : !existsSync(t.path));

async function lineFor(store: Store, t: Target, timeoutMs: number, o: JobOpts): Promise<string | null> {
  const failed = `could not check ${t.name} for uncommitted edits`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = await Promise.race([
      probeOn(t.host, t.path, timeoutMs, { skipAgentDirs: true }, { root: store.root, ...o }),
      new Promise<null>((done) => { timer = setTimeout(() => done(null), timeoutMs); }),
    ]);
    if (!probe || probe.code !== 0) return failed;
    const files = Number(probe.out.split("\t")[0]);
    if (!Number.isInteger(files)) return failed;
    if (files === 0) return null;
    const pr = !t.unit?.pr ? "no PR" : mergedUnit(store, t.unit) ? "PR merged" : "PR not merged";
    return `${t.name}: ${files} uncommitted file${files === 1 ? "" : "s"} (${pr})`;
  } catch { return failed; } finally { clearTimeout(timer); }
}

/** One line per Builder folder an archive of the squad would lose edits in, or could not check; none: []. */
export async function archiveWarnings(store: Store, project: string, topic: string, timeoutMs = 15_000, o: JobOpts = {}): Promise<string[]> {
  const lines = await Promise.all(targets(store, project, topic).filter((t) => !gone(store, t)).map((t) => lineFor(store, t, timeoutMs, o)));
  return lines.filter((l): l is string => l !== null).sort();
}
