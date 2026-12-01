// board-tls.test.ts — browser-action-notifications U2: board_https. A fake `tailscale` on PATH (`ip -4` 127.0.0.2,
// `status --json` a made-up MagicDNS name, `cert` an openssl self-signed certificate for it, or exit 1 while a marker
// file exists) drives the services reconciler with the board and board-tls fulfillers on a copy of
// tests/fixtures/loop/state: with `tailscale` the board answers https on the tailnet address and plain http on
// 127.0.0.1; a failing cert leaves it on http with one Studio card naming both fixes; `off` restarts it on http.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import board from "../../bin/loop/fulfil/board.ts";
import boardTls, { boardHttps } from "../../bin/loop/fulfil/board-tls.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import services from "../../bin/loop/reconcilers/services.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { forgetTailnet } from "../../bin/loop/io/tailnet.ts";
import { certPath, httpsUrl, keyPath } from "../../bin/loop/io/tls-files.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const NAME = "demo-box.tail1234.ts.net";
const ENV_KEYS = ["PATH", "DS_BIND", "DS_BOARD_SYSTEMD", "DS_LOOP_BOARD_PING_MS", "DS_LOOP_BOARD_WAIT_MS", "DS_LIMIT_BOARD_HTTPS", "DS_LOOP_BOARD_CERT_RETRY_S"];
const saved: Record<string, string | undefined> = {};
let bin = "";
const temps: string[] = [], stores: Store[] = [], pids = new Set<number>();

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  bin = mkdtempSync(join(tmpdir(), "zztlsbin-"));
  // `cert` fails while the marker file `fail` sits next to the fake.
  writeFileSync(join(bin, "tailscale"), `#!/bin/sh
case "$1" in
  ip) echo 127.0.0.2 ;;
  status) printf '{"Self":{"DNSName":"${NAME}."}}\\n' ;;
  cert)
    if [ -f "${bin}/fail" ]; then echo "500 Internal Server Error: your Tailscale account does not support getting TLS certs" >&2; exit 1; fi
    shift; c=; k=
    while [ $# -gt 1 ]; do case "$1" in --cert-file) c=$2; shift 2 ;; --key-file) k=$2; shift 2 ;; *) shift ;; esac; done
    openssl req -x509 -newkey rsa:2048 -nodes -keyout "$k" -out "$c" -days 90 -subj "/CN=$1" -addext "subjectAltName=DNS:$1" 2>/dev/null ;;
  *) exit 2 ;;
esac
`);
  chmodSync(join(bin, "tailscale"), 0o755);
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, DS_BOARD_SYSTEMD: "0", DS_LOOP_BOARD_PING_MS: "400", DS_LOOP_BOARD_WAIT_MS: "8000", DS_LOOP_BOARD_CERT_RETRY_S: "1" });
  delete process.env.DS_BIND;
  delete process.env.DS_LIMIT_BOARD_HTTPS;
  forgetTailnet();
});
afterAll(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  forgetTailnet();
  rmSync(bin, { recursive: true, force: true });
});
afterEach(() => {
  for (const p of pids) { try { process.kill(p, "SIGCONT"); process.kill(p, "SIGKILL"); } catch { /* gone */ } }
  pids.clear();
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  rmSync(join(bin, "fail"), { force: true });
});

function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zztls-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}
// A port nothing listens on right now, on either address.
function freePort(): number {
  for (;;) {
    const a = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const p = a.port;
    a.stop(true);
    try { Bun.serve({ hostname: "127.0.0.2", port: p, fetch: () => new Response("") }).stop(true); return p; } catch { /* taken there */ }
  }
}
const setting = (s: Store, project: string, v: string) =>
  s.db.run("INSERT INTO config (project, file, key, value, observed_at) VALUES (?, 'limits.conf', 'board_https', ?, 0) ON CONFLICT (project, file, key) DO UPDATE SET value = excluded.value", [project, v]);
const svc = (s: Store) => s.db.query("SELECT * FROM services WHERE name = 'board' AND project = 'fx'").get() as Row;
function rig(s: Store) {
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers: [board as Fulfiller, boardTls as Fulfiller] });
  const loop = new Loop(s, { observers: [], reconcilers: [services] }, act, { projects: () => ["fx"] });
  let at = Math.floor(Date.now() / 1000);
  loop.boot(at);
  return async () => {
    const r = await loop.tick(++at);
    await act.drain();
    const row = svc(s);
    if (row?.pid) pids.add(Number(row.pid));
    return r;
  };
}
// Ticks until the board runs on the wish the last tick renewed (a restart takes a tick to see the wish, one to act).
async function settle(tick: () => Promise<unknown>, s: Store) {
  for (let i = 0; i < 4; i++) { await tick(); const r = svc(s); if (r.status === "running" && Number(r.started_at) >= Number(r.want_at)) { await tick(); if (svc(s).status === "running" && Number(svc(s).started_at) >= Number(svc(s).want_at)) return; } }
}
const https = (s: Store, port: number) => Bun.spawnSync(["curl", "-sS", "--max-time", "5", "--cacert", certPath(s.root), "--resolve", `${NAME}:${port}:127.0.0.2`, `https://${NAME}:${port}/healthz`]);
const http = async (port: number, host = "127.0.0.1") => fetch(`http://${host}:${port}/healthz`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
const cards = (s: Store) => {
  const f = join(s.root, "fx", "alerts.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as { id: string; question: string; status?: string }[]).filter((a) => a.id.startsWith("loop-board-tls")) : [];
};
const open_ = (s: Store) => cards(s).filter((a) => !a.status || a.status === "open");

describe("board_https", () => {
  test("off by default; any project's tailscale turns it on, the env var wins over both", () => {
    const s = imported();
    expect(boardHttps(s)).toBe("off");
    setting(s, "fx", "tailscale");
    setting(s, "zz-other", "off");
    expect(boardHttps(s)).toBe("tailscale");
    process.env.DS_LIMIT_BOARD_HTTPS = "off";
    try { expect(boardHttps(s)).toBe("off"); } finally { delete process.env.DS_LIMIT_BOARD_HTTPS; }
  });

  test("tailscale: https on the MagicDNS name over the tailnet address, http on 127.0.0.1; off restarts it on http", async () => {
    const s = imported(), port = freePort(), tick = rig(s);
    setting(s, "fx", "tailscale");
    s.want("service", "board/fx", "running", { payload: { port }, fill: { port }, by: "test" });
    await settle(tick, s);
    const r = svc(s);
    expect(r).toMatchObject({ status: "running", port });
    const h = https(s, port);
    expect(h.exitCode).toBe(0);
    expect(JSON.parse(h.stdout.toString())).toMatchObject({ ok: true, pid: Number(r.pid) });
    expect(await http(port)).toBe(true);
    // The tailnet listener is TLS now: plain http there gets no answer.
    expect(await http(port, "127.0.0.2")).toBe(false);
    expect(statSync(keyPath(s.root)).mode & 0o777).toBe(0o600);
    expect(httpsUrl(s.root, port)).toBe(`https://${NAME}:${port}/`);
    // The key's contents are in no event and no row.
    const key = readFileSync(keyPath(s.root), "utf8").split("\n")[1];
    expect((s.db.query("SELECT COUNT(*) AS n FROM events WHERE payload LIKE ?").get(`%${key}%`) as { n: number }).n).toBe(0);
    // A settled board: the next tick does nothing.
    expect((await tick() as { acted: unknown[] }).acted).toEqual([]);

    setting(s, "fx", "off");
    await settle(tick, s);
    expect(svc(s).status).toBe("running");
    expect(Number(svc(s).pid)).not.toBe(Number(r.pid));
    expect(https(s, port).exitCode).not.toBe(0);
    expect(await http(port)).toBe(true);
    expect(await http(port, "127.0.0.2")).toBe(true);
    expect(httpsUrl(s.root, port)).toBeNull();
  }, 60_000);

  test("a failing tailscale cert keeps the board on http with one card naming both fixes; a later fetch clears it", async () => {
    const s = imported(), port = freePort(), tick = rig(s);
    writeFileSync(join(bin, "fail"), "");
    setting(s, "fx", "tailscale");
    s.want("service", "board/fx", "running", { payload: { port }, fill: { port }, by: "test" });
    await settle(tick, s);
    await tick();
    expect(svc(s).status).toBe("running");
    expect(await http(port)).toBe(true);
    expect(await http(port, "127.0.0.2")).toBe(true);
    expect(existsSync(certPath(s.root))).toBe(false);
    const c = open_(s);
    expect(c.length).toBe(1);
    expect(c[0].question).toContain("turn on HTTPS Certificates on the DNS page of the Tailscale admin console");
    expect(c[0].question).toContain("sudo tailscale set --operator=$USER");
    expect(c[0].question).toContain("does not support getting TLS certs");

    rmSync(join(bin, "fail"));
    await settle(tick, s);
    await settle(tick, s);
    expect(https(s, port).exitCode).toBe(0);
    expect(open_(s)).toEqual([]);
  }, 60_000);
});
