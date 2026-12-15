// ds doctor — ask the loop whether this host is ready for work. The checks run inside the loop's process
// (bin/loop/fulfil/doctor.ts), so they see the loop's env and PATH, never this shell's: the CLI only files the
// request and prints the answer (ds-doctor U2). A second `ds doctor` while one is open joins it.
//   ds doctor [--json] [--wait <s>] [--host local]      exit 1 (--host local: only this host's block; ds up uses it) when any check fails, or the loop is not running
import { open, type Row, type Store } from "../loop/core/store.ts";
import { readSideConfig } from "../lib/loop-unit.ts";
import { parse, print, seconds, waitFor } from "../loop/core/cli.ts";

export const help = "[--json] [--wait <s>] [--host local] — the loop's own checks of this host (tools, logins, repo access, backend, disk); exit 1 on a fail";

type Check = { check: string; status: string; detail: string; fix: string };
type Host = { host: string; checks: Check[] };

// A pid that no process answers to (signal 0); EPERM means it exists.
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

// The loop runs when its health row moved within 12 ticks and its pid is alive on this host (account.ts, remove-project.ts).
function loopDown(s: Store): string | null {
  const h = s.db.query("SELECT pid, tick_at, started_at, progress_at FROM health WHERE id = 1").get() as Row | null;
  if (!h) return "the loop has never run here";
  const tickS = Number(process.env.DS_LOOP_TICK_S) > 0 ? Number(process.env.DS_LOOP_TICK_S) : 5;
  const age = Math.floor(Date.now() / 1000) - Math.max(Number(h.tick_at ?? 0), Number(h.started_at ?? 0), Number(h.progress_at ?? 0));
  if (h.pid != null && !alive(Number(h.pid))) return `the loop is not running (pid ${h.pid} is gone)`;
  return age > 12 * tickS ? `the loop has not ticked for ${age}s` : null;
}

/** Colour only on a terminal and with NO_COLOR unset or empty (https://no-color.org). */
export function useColor(): boolean { return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR; }

const WORD: Record<string, string> = { pass: "pass", warn: "WARN", fail: "FAIL" };

/** The doctor's answer as aligned columns: status word, check name (padded to the longest across all hosts), detail.
 *  A host header and a closing summary carry the counts; escapes only when `color` is true. */
export function render(hosts: Host[], o: { color?: boolean } = {}): string {
  const on = o.color === true;
  const paint = (code: string, t: string) => (on ? `\x1b[${code}m${t}\x1b[0m` : t);
  const green = (t: string) => paint("32", t);
  const yellow = (t: string) => paint("33", t);
  const red = (t: string) => paint("1;31", t);
  const count = (cs: Check[]) => ({ fail: cs.filter((c) => c.status === "fail").length, warn: cs.filter((c) => c.status === "warn").length });
  const tally = (n: { fail: number; warn: number }) => {
    const parts: string[] = [];
    if (n.fail) parts.push(red(`${n.fail} fail`));
    if (n.warn) parts.push(yellow(`${n.warn} warn`));
    return parts.length ? parts.join(", ") : green("all pass");
  };
  const width = Math.max(0, ...hosts.flatMap((h) => h.checks.map((c) => c.check.length)));
  const pad = " ".repeat(2 + 4 + 2 + width + 2);
  const out: string[] = [];
  const all = { fail: 0, warn: 0 };
  for (const h of hosts) {
    const n = count(h.checks);
    all.fail += n.fail; all.warn += n.warn;
    out.push(`${paint("1", h.host)}  ${tally(n)}`);
    for (const c of h.checks) {
      const word = c.status === "pass" ? green("pass") : c.status === "warn" ? yellow(WORD.warn) : c.status === "fail" ? red(WORD.fail) : c.status.padEnd(4);
      out.push(`  ${word}  ${c.check.padEnd(width)}  ${c.status === "pass" ? paint("2", c.detail) : c.detail}`);
      if (c.status !== "pass" && c.fix) out.push(`${pad}${yellow("fix:")} ${c.fix}`);
    }
  }
  if (hosts.length > 1) out.push("", `${hosts.length} hosts: ${tally(all)}`);
  return out.join("\n");
}

type Asked = { hosts: Host[] } | { error: string; id?: number };

/** File a `doctor` request (or join an open one asking the same) and wait for the loop's answer. Never checks here. */
export async function askDoctor(s: Store, wait: number, host?: string): Promise<Asked> {
  // Check and file in one write transaction, so two commands at once share one request.
  const by = process.env.DS_WHO ?? "ds";
  const id = s.tx(() => {
    // An open request older than this wait is not joined: one lost to a restart cannot hold every later ask.
    const open = s.db.query("SELECT id, payload FROM requests WHERE kind = 'doctor' AND done_at IS NULL AND created_at > ? ORDER BY id").all(Math.floor(Date.now() / 1000) - wait) as { id: number; payload: string | null }[];
    const same = open.find((r) => (r.payload ? (JSON.parse(r.payload) as { host?: string }).host : undefined) === host);
    return same ? Number(same.id) : Number(s.request("doctor", host ? { by, host } : { by }, { by }).row.id);
  });
  let last: Row | null = null;
  const met = await waitFor(wait, () => {
    last = s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row | null;
    return !last || last.done_at != null;
  });
  if (!met || !last) return { error: `no answer in ${wait}s (request ${id}); the loop is busy or stuck`, id };
  const res = JSON.parse(String((last as Row).result ?? "null")) as { ok?: boolean; error?: string; hosts?: Host[] } | null;
  if (!res || res.ok === false || !res.hosts) return { error: `failed: ${res?.error ?? "no result"}`, id };
  return { hosts: res.hosts };
}

/** The last step of `ds join` and `ds up` (ds-doctor U4): ask the running loop for the doctor and print the block(s) through
 *  `say`. A fail adds `closing`; no answer says so. It never throws and the caller's exit code stays as it was. */
export async function doctorStep(say: (line: string) => void, o: { wait: number; host?: string; closing: string }): Promise<void> {
  let s: Store | null = null;
  try {
    s = open();
    const down = loopDown(s);
    if (down) { say("doctor: the host check has not answered yet (normal while the loop starts); run ds doctor in a minute"); return; }
    const r = await askDoctor(s, o.wait, o.host);
    if ("error" in r) { say("doctor: the host check has not answered yet (normal while the loop starts); run ds doctor in a minute"); return; }
    for (const l of render(r.hosts, { color: useColor() }).split("\n")) say(l);
    if (r.hosts.some((h) => h.checks.some((c) => c.status === "fail"))) say(o.closing);
  } catch { say("doctor: the host check has not answered yet (normal while the loop starts); run ds doctor in a minute"); } finally { try { s?.close(); } catch { /* closed */ } }
}

export async function run(args: string[]): Promise<number> {
  const { opt, flag } = parse(args, ["wait", "host"], ["json"]);
  const wait = seconds(opt.wait) ?? 60;
  if (opt.host !== undefined && opt.host !== "local") { console.error("ds doctor: --host takes `local` (this host's own checks, no side host asked)"); return 2; }
  const s = open();
  try {
    const down = loopDown(s);
    if (down) { console.error(`ds doctor: ${down}. The checks run in the loop, so there is nothing to ask (start it: ${readSideConfig(s.root) ? "ds join <main> on this host, or its cron line" : "ds loop start"}).`); return 1; }
    const r = await askDoctor(s, wait, opt.host);
    if ("error" in r) { console.error(`ds doctor: ${r.error}`); return 1; }
    if (flag.has("json")) print({ hosts: r.hosts }); else console.log(render(r.hosts, { color: useColor() }));
    return r.hosts.some((h) => h.checks.some((c) => c.status === "fail")) ? 1 : 0;
  } finally { s.close(); }
}
