// ds doctor — ask the loop whether this host is ready for work. The checks run inside the loop's process
// (bin/loop/fulfil/doctor.ts), so they see the loop's env and PATH, never this shell's: the CLI only files the
// request and prints the answer (ds-doctor U2). A second `ds doctor` while one is open joins it.
//   ds doctor [--json] [--wait <s>]      exit 1 when any check fails, or the loop is not running
import { open, type Row, type Store } from "../loop/core/store.ts";
import { readSideConfig } from "../lib/loop-unit.ts";
import { parse, print, seconds, waitFor } from "../loop/core/cli.ts";

export const help = "[--json] [--wait <s>] — the loop's own checks of this host (tools, logins, repo access, backend, disk); exit 1 on a fail";

type Check = { check: string; status: string; detail: string; fix: string };
type Host = { host: string; checks: Check[] };

// The loop runs when its health row moved within 12 ticks (account.ts, remove-project.ts).
function loopDown(s: Store): string | null {
  const h = s.db.query("SELECT tick_at, started_at, progress_at FROM health WHERE id = 1").get() as Row | null;
  if (!h) return "the loop has never run here";
  const tickS = Number(process.env.DS_LOOP_TICK_S) > 0 ? Number(process.env.DS_LOOP_TICK_S) : 5;
  const age = Math.floor(Date.now() / 1000) - Math.max(Number(h.tick_at ?? 0), Number(h.started_at ?? 0), Number(h.progress_at ?? 0));
  return age > 12 * tickS ? `the loop has not ticked for ${age}s` : null;
}

export function render(hosts: Host[]): string {
  const out: string[] = [];
  for (const h of hosts) {
    out.push(`${h.host}`);
    for (const c of h.checks) {
      out.push(`  ${c.check} ${c.status} ${c.detail}`);
      if (c.status !== "pass" && c.fix) out.push(`    fix: ${c.fix}`);
    }
  }
  return out.join("\n");
}

export async function run(args: string[]): Promise<number> {
  const { opt, flag } = parse(args, ["wait"], ["json"]);
  const wait = seconds(opt.wait) ?? 60;
  const s = open();
  try {
    const down = loopDown(s);
    if (down) { console.error(`ds doctor: ${down}. The checks run in the loop, so there is nothing to ask (start it: ${readSideConfig(s.root) ? "ds join <main> on this host, or its cron line" : "ds loop start"}).`); return 1; }
    // Check and file in one write transaction, so two commands at once share one request.
    const by = process.env.DS_WHO ?? "ds";
    const id = s.tx(() => {
      const openRow = s.db.query("SELECT id FROM requests WHERE kind = 'doctor' AND done_at IS NULL ORDER BY id LIMIT 1").get() as { id: number } | null;
      return openRow ? Number(openRow.id) : Number(s.request("doctor", { by }, { by }).row.id);
    });
    let last: Row | null = null;
    const met = await waitFor(wait, () => {
      last = s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row | null;
      return !last || last.done_at != null;
    });
    if (!met || !last) { console.error(`ds doctor: no answer in ${wait}s (request ${id}); the loop is busy or stuck`); return 1; }
    const res = JSON.parse(String((last as Row).result ?? "null")) as { ok?: boolean; error?: string; hosts?: Host[] } | null;
    if (!res || res.ok === false || !res.hosts) { console.error(`ds doctor: failed: ${res?.error ?? "no result"}`); return 1; }
    if (flag.has("json")) print({ hosts: res.hosts }); else console.log(render(res.hosts));
    return res.hosts.some((h) => h.checks.some((c) => c.status === "fail")) ? 1 : 0;
  } finally { s.close(); }
}
