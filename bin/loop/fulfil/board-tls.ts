// fulfil/board-tls.ts — the web board over HTTPS on the tailnet (browser-action-notifications U2). The setting
// board_https is host-level like link_listen: the env var (DS_LIMIT_BOARD_HTTPS), else any project's own row
// (`tailscale` wins over `off`), else the default row (`off`: plain HTTP, as before).
// With `tailscale`, this machine's certificate for its MagicDNS name comes from
// `tailscale cert --cert-file <f> --key-file <k> <name>` into state/loop/tls/ (io/tls-files.ts; key mode 600; the
// key's contents never reach a log, an event or loop.db, only its path rides in the board's environment), and each
// board serves TLS on its tailnet-IP listener while 127.0.0.1 stays plain HTTP (fulfil/board.ts `tlsEnv`).
// The services reconciler calls `syncBoardTls` each tick, before it reads its rows:
//   - board_cert (fetch)  the setting is `tailscale` and the certificate is missing, for another name, or ends within
//                         30 days, and the last fetch is over DS_LOOP_BOARD_CERT_RETRY_S (600 s) ago, or a day ago
//                         when it worked and the certificate is still valid (so one near its end is asked about daily)
//   - board_cert (clear)  the setting is `off` and a failure card is still open
//   - the TLS the boards should run (`wantedTls`: "off", or the name, certificate and tailnet IP) differs from the one
//     they were last started for (applied.json): every running board's wish is renewed (want_at moves past its
//     start), so the reconciler restarts it uncounted, the same path as a new port
// board_cert runs in the background (BACKGROUND_KINDS): fetch.json records the try; a failure (or no tailscale, or no
// MagicDNS name) raises one Studio alert naming both fixes, in the first project that sets `tailscale` (else the
// first project); a fetched certificate resolves it, and so does turning the setting off.
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alert, resolveAlert, type Fulfiller, type Result } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import type { Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { discoverProjects } from "../settings/projects.ts";
import { limit, limitEnv, projectLimitValues } from "../settings/limits.ts";
import { tailnetDns, tailnetIp, tailscaleBin } from "../io/tailnet.ts";
import { applied, appliedPath, certInfo, certPath, fetchPath, keyPath, lastFetch, tlsDir, type Fetch } from "../io/tls-files.ts";

const DAY = 86_400;
const RENEW_S = 30 * DAY;
const retryS = () => envInt("DS_LOOP_BOARD_CERT_RETRY_S", 600);
const certWaitMs = () => envInt("DS_LOOP_BOARD_CERT_WAIT_MS", 120_000);
const SUBJECT = "board-tls", CARD = "cert";

export type BoardHttps = "off" | "tailscale";
export function boardHttps(store: Store): BoardHttps {
  const norm = (v: string | null | undefined): BoardHttps | null => (v === "off" || v === "tailscale" ? v : null);
  const ev = norm(process.env[limitEnv("board_https")]?.trim());
  if (ev) return ev;
  const own = projectLimitValues(store, "board_https").map(norm);
  if (own.includes("tailscale")) return "tailscale";
  if (own.includes("off")) return "off";
  return norm(limit(store, "", "board_https")) ?? "off";
}

/** The TLS the boards should run now: on when the setting is `tailscale` and a valid certificate for this host's
 *  MagicDNS name is on disk. `key` changes with the name, the certificate and the tailnet IP. */
export type Tls = { key: "off" } | { key: string; name: string; ip: string; cert: string; keyFile: string; validTo: number };
export function wantedTls(store: Store, at: number): Tls {
  if (boardHttps(store) !== "tailscale") return { key: "off" };
  const name = tailnetDns(), ip = tailnetIp();
  const c = ip ? certInfo(store.root, name, at) : null;
  if (!c) return { key: "off" };
  return { key: `tls:${name}:${ip}:${c.fp}`, name, ip, cert: certPath(store.root), keyFile: keyPath(store.root), validTo: c.validTo };
}

/** The board server's TLS environment for these binds: the cert and key paths and the addresses that serve TLS (the
 *  tailnet IP, never the first bind, which the loop pings over plain HTTP); empty when TLS is off. */
export function tlsEnv(store: Store, binds: string, at: number): Record<string, string> {
  const t = wantedTls(store, at);
  if (!("name" in t)) return {};
  const list = binds.split(/\s+/).filter(Boolean);
  if (!list.slice(1).includes(t.ip)) return {};
  return { DS_BOARD_TLS_CERT: t.cert, DS_BOARD_TLS_KEY: t.keyFile, DS_BOARD_TLS_BINDS: t.ip };
}

const alertProject = (store: Store): string =>
  (store.db.query("SELECT project FROM config WHERE project != '' AND file = 'limits.conf' AND key = 'board_https' AND value LIKE 'tailscale%' ORDER BY project").get() as { project: string } | null)?.project
  ?? discoverProjects(store.root)[0] ?? "";

function record(root: string, f: Fetch): void {
  mkdirSync(tlsDir(root), { recursive: true, mode: 0o700 });
  writeFileSync(fetchPath(root), JSON.stringify(f));
}

/** Once a tick, from the services reconciler: the fetch or clear to do, and the boards' wishes renewed when the TLS
 *  they should run changed. */
export function syncBoardTls(store: Store, at: number): Action[] {
  const mode = boardHttps(store), out: Action[] = [];
  const last = lastFetch(store.root);
  const cert = (op: "fetch" | "clear", episode: string) => out.push({ project: "", squad: null, subject: SUBJECT, kind: "board_cert", episode, payload: { op } });
  if (mode === "tailscale") {
    const c = certInfo(store.root, tailnetDns(), at);
    // A missing or unusable certificate is asked for again after the retry wait; one still valid but ending soon
    // once a day after a fetch that worked (tailscale hands back the same one until it renews it).
    const wait = !last ? 0 : c && last.ok ? DAY : retryS();
    if ((!c || c.validTo - at < RENEW_S) && at - Number(last?.at ?? 0) >= wait) cert("fetch", `fetch:${last?.at ?? 0}`);
  } else if (last?.alerted) cert("clear", `clear:${last.at}`);
  const want = wantedTls(store, at), was = applied(store.root);
  if (want.key !== was.key) {
    // Past each running board's start, so the reconciler reads the wish as newer than the start it got.
    store.db.run("UPDATE services SET want_at = MAX(?, COALESCE(started_at, 0) + 1), want_by = 'loop', want_result = NULL, updated_at = ? WHERE name = 'board' AND want = 'running'", [at, at]);
    mkdirSync(tlsDir(store.root), { recursive: true, mode: 0o700 });
    writeFileSync(appliedPath(store.root), JSON.stringify("name" in want ? { key: want.key, name: want.name } : { key: "off" }));
  }
  return out;
}

const fixes = "turn on HTTPS Certificates on the DNS page of the Tailscale admin console, or run `sudo tailscale set --operator=$USER` on this host";

async function fetchCert(store: Store, at: number): Promise<Result> {
  const root = store.root, name = tailnetDns(), dir = tlsDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* not ours */ }
  let error = "";
  const ts = tailscaleBin();
  if (!ts) error = "tailscale is not installed on this host";
  else if (!name) error = "tailscale gives this host no MagicDNS name (is it up and logged in?)";
  else {
    // New files first, then renamed over the old ones, so a board starting meanwhile never reads half a certificate.
    const crt = join(dir, `board.crt.${process.pid}.${at}.new`), key = join(dir, `board.key.${process.pid}.${at}.new`);
    try {
      const p = Bun.spawn([ts, "cert", "--cert-file", crt, "--key-file", key, name], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: certWaitMs() });
      const [code, o, e] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
      if (code !== 0) error = `tailscale cert exited ${code ?? "(killed)"}: ${(e.trim() || o.trim()).split("\n").slice(-2).join(" ").slice(0, 300)}`;
      else {
        chmodSync(key, 0o600);
        renameSync(key, keyPath(root));
        renameSync(crt, certPath(root));
        if (!certInfo(root, name, at)) error = `tailscale cert wrote no valid certificate for ${name}`;
      }
    } catch (e) { error = `tailscale cert failed: ${(e as Error).message}`; }
    rmSync(crt, { force: true }); rmSync(key, { force: true });
  }
  const prev = lastFetch(root);
  if (!error) {
    if (prev?.alerted) await resolveAlert(store, prev.alerted, SUBJECT, CARD);
    record(root, { at, ok: true, error: null, alerted: null });
    return { done: true, result: { name } };
  }
  const project = alertProject(store);
  // A renewal that failed while the old certificate still holds: the boards keep HTTPS until it ends.
  const still = name ? certInfo(root, name, at) : null;
  const now = still
    ? `the web board's HTTPS certificate could not be renewed: ${error}. The boards keep serving HTTPS until it ends on ${new Date(still.validTo * 1000).toISOString().slice(0, 10)}, then fall back to plain HTTP.`
    : `the web board can't serve HTTPS on the tailnet: ${error}. The boards keep running on plain HTTP.`;
  if (project) {
    await alert(store, project, SUBJECT, CARD, `${now} Fix it once: ${fixes}. ` +
      `The loop tries again every ${Math.round(retryS() / 60)} minutes; \`ds config set ${project} limits.conf board_https off\` turns HTTPS off.`,
      { title: "Board HTTPS: no certificate", fields: { kind: "board_tls" } });
  }
  record(root, { at, ok: false, error, alerted: project || null });
  return { done: true, result: { error } };
}

const boardTls: Fulfiller = {
  name: "board-tls",
  scope: "host",
  kinds: ["board_cert"],
  run: () => [],
  async exec(a, x) {
    const op = (a.payload as { op?: string } | undefined)?.op;
    if (op === "clear") {
      const last = lastFetch(x.store.root);
      if (last?.alerted) await resolveAlert(x.store, last.alerted, SUBJECT, CARD);
      if (last) record(x.store.root, { ...last, alerted: null });
      return { done: true };
    }
    return { background: fetchCert(x.store, x.now) };
  },
};
export default boardTls;
