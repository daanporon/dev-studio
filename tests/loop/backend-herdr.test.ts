// backend-herdr.test.ts — the herdr backend (orca-backend-alternatives U15; bin/backend/herdr.ts):
// the contract v2 conformance suite, the server outliving its caller included, and layout B (one
// workspace per group, one tab per terminal) against the pinned herdr release in a temp HOME. The
// binary is fetched to a temp dir (sha256 checked); when it can't be (no network, another platform,
// DS_HERDR_FETCH=0) those cases are skipped with the reason printed. DS_HERDR_BIN uses a local binary.
// The mappings and the protocol pin need no binary and always run.
// U16c: the loop's per-project backend (projectHerdr: the server started on the first create only, the
// binary from herdrBin) and the resolvers that make it (contracts.ts, contract-roles.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KEYS, checked } from "../../bin/backend/contract.ts";
import {
  HERDR_CAPS, HERDR_PROTOCOL, agentState, fetchHerdr, groupKey, herdrBackend, herdrConfig, herdrKey, metaTokens,
  clearRestored, herdrBin, herdrPinnedDir, herdrSessionDir, linkHerdrSession, loginShell, projectHerdr, rpc, startHerdr, stopHerdr, tail, tokensMeta,
} from "../../bin/backend/herdr.ts";
import { hasInputBox, inputBoxHolds } from "../../bin/backend/screen.ts";
import { contracts } from "../../bin/loop/squad/contracts.ts";
import { makeBackend } from "../../bin/lib/contract-roles.ts";
import { promptDraft } from "../../bin/loop/squad/member-ready.ts";
import type { Store } from "../../bin/loop/core/store.ts";
import { stopServer, stopServerSync, unitName } from "../../bin/backend/server-unit.ts";
import { conformance } from "./backend-conformance.ts";
import { fakeHerdr } from "./fake-herdr.ts";

const dir = mkdtempSync(join(tmpdir(), "ds-hd-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const HERDR = join(import.meta.dir, "..", "..", "bin", "backend", "herdr.ts");

describe("herdr mappings", () => {
  test("every contract key has a herdr key name", () => {
    expect(KEYS.map(herdrKey)).toEqual(["enter", "esc", "tab", "backspace", "up", "down", "left", "right", "ctrl+c", "ctrl+d"]);
    expect(herdrKey("z" as never)).toBe("z");
  });

  test("herdr's agent status maps onto the contract's states", () => {
    expect(["working", "blocked", "idle", "done", "unknown", undefined, "new"].map(agentState))
      .toEqual(["working", "waiting", "idle", "idle", "unknown", "unknown", "unknown"]);
  });

  test("a terminal's facts survive the round trip through 80-character tokens", () => {
    const m = { id: "h-1", cwd: `/tmp/${"x".repeat(300)} with spaces`, label: "builder-u15", group: "squad ä", gen: "g-1", at: 1_700_000_000 };
    const t = metaTokens(m)!;
    expect(Object.keys(t).length).toBeLessThanOrEqual(15);
    for (const v of Object.values(t)) expect(v.length).toBeLessThanOrEqual(80);
    expect(Object.values(t).every((v) => v === v.trim())).toBe(true);
    expect(tokensMeta(t)).toEqual(m);
    expect(metaTokens({ ...m, cwd: "/".repeat(1200) })).toBeNull();
    expect(tokensMeta({ ...t, ds_id: "h-2" })).toBeNull();
    expect(tokensMeta({ ds_id: "h-1" })).toBeNull();
  });

  test("groups get distinct workspace keys that fit a token", () => {
    expect(groupKey(null)).toBe("none");
    expect(groupKey("a")).not.toBe(groupKey("b"));
    expect(groupKey("x".repeat(500)).length).toBeLessThanOrEqual(80);
  });

  test("a read keeps its last lines without the blank rows below", () => {
    expect(tail("a\nb\nc\n\n  \n")).toBe("a\nb\nc");
    expect(tail("a\nb\nc\n\n", 2)).toBe("b\nc");
    expect(tail("a\nb", 0)).toBe("");
  });

  test("the server's config resumes no agents and checks for no updates", () => {
    const c = herdrConfig("/bin/bash");
    expect(c).toContain("[session]\nresume_agents_on_restore = false");
    expect(c).toContain("version_check = false\nmanifest_check = false");
    expect(c).toContain('default_shell = "/bin/bash"');
  });
});

describe("the login shell a herdr server runs", () => {
  const says = (out: string, seen: string[][] = []) => (argv: string[]) => { seen.push(argv); return argv[0] === "id" ? "me\n" : out; };

  test("Linux reads the passwd entry, macOS reads dscl, whatever $SHELL says", () => {
    const linux: string[][] = [], mac: string[][] = [];
    expect(loginShell("linux", { SHELL: "/bin/sh" }, says("me:x:1000:1000:Me:/home/me:/usr/bin/zsh\n", linux))).toBe("/usr/bin/zsh");
    expect(linux.at(-1)?.slice(0, 2)).toEqual(["getent", "passwd"]);
    expect(loginShell("darwin", { SHELL: "/bin/sh" }, says("UserShell: /bin/zsh\n", mac))).toBe("/bin/zsh");
    expect(mac.at(-1)?.slice(0, 3)).toEqual(["dscl", ".", "-read"]);
  });

  test("no answer, or a shell that refuses a login: $SHELL unless /bin/sh, else unset", () => {
    const missing = () => { throw new Error("no such command"); };
    expect(loginShell("linux", { SHELL: "/bin/bash" }, missing)).toBe("/bin/bash");
    expect(loginShell("darwin", { SHELL: "/bin/sh" }, says(""))).toBeUndefined();
    expect(loginShell("linux", {}, says("me:x:1:1::/:/usr/sbin/nologin\n"))).toBeUndefined();
  });
});

describe("herdr protocol pin", () => {
  // A socket that answers like herdr, with the given ping result.
  function pingHerdr(sock: string, pong: Record<string, unknown>) {
    const s = createServer((c) => {
      let buf = "";
      c.setEncoding("utf8");
      c.on("data", (d: string) => {
        buf += d;
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
          const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
          c.write(`${JSON.stringify(m.method === "ping" ? { id: m.id, result: { type: "pong", ...pong } } : { id: m.id, error: { code: "pane_not_found", message: "no" } })}\n`);
        }
      });
    });
    s.listen(sock);
    return s;
  }

  test("a read asks for styles, drops faint text, and a grey suggestion is no output", async () => {
    const sock = join(dir, "faint.sock"), E = "\x1b";
    const tokens: Record<string, string> = { ...metaTokens({ id: "h-1", cwd: "/tmp", label: "l", group: null, gen: null, at: 1 })! };
    const reads: Record<string, unknown>[] = [];
    let screen = `out\r\n❯ `;
    const s = createServer((c) => {
      let buf = "";
      c.setEncoding("utf8");
      c.on("data", (d: string) => {
        buf += d;
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
          const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
          if (m.method === "pane.read") reads.push(m.params);
          if (m.method === "pane.report_metadata") Object.assign(tokens, m.params.tokens);
          const result = m.method === "ping" ? { protocol: HERDR_PROTOCOL, version: "0.9.5" }
            : m.method === "pane.list" ? { panes: [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", tokens }] }
            : m.method === "pane.read" ? { read: { text: screen } } : {};
          c.write(`${JSON.stringify({ id: m.id, result })}\n`);
        }
      });
    });
    s.listen(sock);
    try {
      const b = herdrBackend(sock);
      const at = async () => { const a = await b.call("terminal.last_output", { id: "h-1" }); if (!a.ok) throw new Error(a.error.message); return a.at; };
      await at();
      tokens.ds_oa = "5";
      screen = `out\r\n❯ ${E}[0m${E}[2mLAN server${E}[0m`;
      expect(await b.call("terminal.read", { id: "h-1", screen: true })).toEqual({ ok: true, text: "out\n❯" });
      expect(reads.at(-1)).toMatchObject({ source: "visible", format: "ansi", strip_ansi: false });
      expect(await at()).toBe(5);
      screen = `out\r\n❯ LAN server`;
      expect(await at()).toBeGreaterThan(5);
    } finally { s.close(); }
  });

  test("terminal.observe: one pane.list, one read per pane, and the time terminal.last_output keeps", async () => {
    const h = await fakeHerdr(), b = checked(herdrBackend(h.sock));
    h.add({ id: "h-1", cwd: "/w/1", screen: "one\n❯ ", status: "working" });
    h.add({ id: "h-2", cwd: "/w/2", agent: null, status: "unknown", screen: "$ " });
    h.add({ id: "h-3", cwd: "/w/3", unreadable: true, status: "blocked" });
    const observe = async () => { const a = await b.call("terminal.observe", {}); if (!a.ok) throw new Error(a.error.message); return a.terminals; };
    const last = async (id: string) => { const a = await b.call("terminal.last_output", { id }); return a.ok ? a.at : a.error.code; };
    const first = await observe();
    expect(h.of("pane.list")).toHaveLength(1);
    expect(h.of("pane.read").map((p) => p.pane_id).sort()).toEqual(["h-1", "h-2", "h-3"]);
    expect(first.map((t) => [t.id, t.text, t.state, t.at_shell])).toEqual([["h-1", "one\n❯", "working", undefined], ["h-2", "$", "unknown", true], ["h-3", null, "waiting", undefined]]);
    expect(first[0]!.at).toBeGreaterThan(5);
    expect(first[2]!.at).toBeNull();
    // Unchanged for either path: neither writes a new time over the kept one.
    h.panes.get("h-1")!.tokens.ds_oa = "5";
    expect([(await observe())[0]!.at, await last("h-1")]).toEqual([5, 5]);
    h.panes.get("h-1")!.screen = "two\n❯ ";
    const moved = (await observe())[0]!.at;
    expect(moved).toBeGreaterThan(5);
    expect(await last("h-1")).toBe(moved);
  });

  test("terminal.observe: a pane whose hash cannot be kept answers its text without a time", async () => {
    const h = await fakeHerdr(), b = checked(herdrBackend(h.sock));
    h.add({ id: "h-1", cwd: "/w/1", screen: "one" });
    h.down.add("pane.report_metadata");
    const a = await b.call("terminal.observe", {});
    expect(a.ok && a.terminals.map((t) => [t.id, t.text, t.at])).toEqual([["h-1", "one", null]]);
  });

  describe("submit", () => {
    const rule = "─".repeat(20);
    const box = (held: string) => `history\r\n${rule}\r\n> ${held}\r\n${rule}\r\n`;
    // One send to a fake herdr whose pane.read answers `screen(enters so far)`; the calls it got.
    async function sent(screen: (enters: number) => string, req: { text?: string; submit?: boolean; keys?: ["Escape"] }) {
      const sock = join(dir, `sub-${Math.random().toString(36).slice(2, 8)}.sock`);
      const calls: { method: string; params: Record<string, unknown> }[] = [];
      let enters = 0;
      const tokens = metaTokens({ id: "h-1", cwd: "/tmp", label: "l", group: null, gen: null, at: 1 })!;
      const s = createServer((c) => {
        let buf = "";
        c.setEncoding("utf8");
        c.on("data", (d: string) => {
          buf += d;
          for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
            const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
            if (m.method !== "ping" && m.method !== "pane.list") calls.push({ method: m.method, params: m.params });
            if (m.method === "pane.send_keys" && m.params.keys[0] === "enter") enters++;
            const result = m.method === "ping" ? { protocol: HERDR_PROTOCOL, version: "0.9.5" }
              : m.method === "pane.list" ? { panes: [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", tokens }] }
              : m.method === "pane.read" ? { read: { text: screen(enters) } } : {};
            c.write(`${JSON.stringify({ id: m.id, result })}\n`);
          }
        });
      });
      await new Promise<void>((r) => s.listen(sock, r));
      try {
        const b = herdrBackend(sock, { submitDelayMs: 0, settleMs: 20, settleCapMs: 200 });
        const answer = await b.call("terminal.send", { id: "h-1", ...req });
        const of = (method: string) => calls.filter((c) => c.method === method).map((c) => c.params);
        return { answer, calls, of };
      } finally { s.close(); }
    }
    const enter = { pane_id: "w1:p1", keys: ["enter"] };

    test("text still in the box after the first Enter gets a second one", async () => {
      let typed = false;
      const r = await sent((n) => { const s = box(typed && n < 2 ? "hello" : ""); typed = true; return s; }, { text: "hello", submit: true });
      expect(r.answer).toEqual({ ok: true, delivery: "accepted" });
      expect(r.of("pane.send_input")).toEqual([{ pane_id: "w1:p1", text: "hello" }]); // no keys with the text
      expect(r.of("pane.send_keys")).toEqual([enter, enter]);
    });

    test("a box that keeps the text fails with 'typed but not submitted'", async () => {
      let typed = false;
      const r = await sent(() => { const s = box(typed ? "hello" : ""); typed = true; return s; }, { text: "hello", submit: true });
      expect(r.answer.ok ? "ok" : r.answer.error).toMatchObject({ code: "failed", message: "herdr h-1: typed but not submitted" });
      expect(r.of("pane.send_keys")).toEqual([enter, enter]);
    });

    test("a retry whose text is already in the box types nothing", async () => {
      const r = await sent((n) => box(n ? "" : "hello"), { text: "hello", submit: true });
      expect(r.answer.ok).toBe(true);
      expect(r.of("pane.send_input")).toEqual([]);
      expect(r.of("pane.send_keys")).toEqual([enter]);
    });

    test("a screen with no box gets one read, the text and one Enter", async () => {
      const r = await sent(() => "$ ", { text: "exec claude", submit: true });
      expect(r.answer.ok).toBe(true);
      expect(r.calls.map((c) => c.method)).toEqual(["pane.read", "pane.send_input", "pane.send_keys"]);
      expect(r.of("pane.send_keys")).toEqual([enter]);
    });

    test("without submit, only multi-line text goes in as a paste", async () => {
      expect((await sent(() => "$ ", { text: "one" })).calls.map((c) => c.method)).toEqual(["pane.send_text"]);
      expect((await sent(() => "$ ", { text: "one\ntwo" })).calls).toEqual([{ method: "pane.send_input", params: { pane_id: "w1:p1", text: "one\ntwo" } }]);
    });

    test("a keys send is one pane.send_keys call", async () => {
      const r = await sent(() => box(""), { keys: ["Escape"] });
      expect(r.calls).toEqual([{ method: "pane.send_keys", params: { pane_id: "w1:p1", keys: ["esc"] } }]);
    });
  });

  test("a server on another protocol is refused on every op", async () => {
    const sock = join(dir, "old.sock"), s = pingHerdr(sock, { version: "0.9.0", protocol: HERDR_PROTOCOL - 1 });
    try {
      for (const op of ["backend.info", "terminal.list"] as const) {
        const a = await herdrBackend(sock).call(op, {});
        expect(a.ok ? "ok" : `${a.error.code}: ${a.error.message}`).toContain(`failed: herdr server 0.9.0 speaks protocol ${HERDR_PROTOCOL - 1}`);
      }
    } finally { s.close(); }
  });

  test("the pinned protocol answers backend.info, and herdr's not_found codes map to not_found", async () => {
    const sock = join(dir, "pin.sock"), s = pingHerdr(sock, { version: "0.9.5", protocol: HERDR_PROTOCOL });
    try {
      const b = checked(herdrBackend(sock));
      expect(await b.call("backend.info", {})).toEqual({ ok: true, name: "herdr", version: "0.9.5", capabilities: HERDR_CAPS });
      expect((await rpc(sock, "pane.get", { pane_id: "w1:p1" })).error?.code).toBe("pane_not_found");
    } finally { s.close(); }
  });

  test("no server answers failed, not a throw", async () => {
    const a = await herdrBackend(join(dir, "none.sock")).call("terminal.list", {});
    expect(a.ok ? "ok" : a.error.code).toBe("failed");
  });
});

describe("herdr's session folder (U33)", () => {
  test("is under XDG_CONFIG_HOME, else HOME/.config", () => {
    expect(herdrSessionDir("ds-herdr-p", { HOME: "/h" })).toBe("/h/.config/herdr/sessions/ds-herdr-p");
    expect(herdrSessionDir("ds-herdr-p", { HOME: "/h", XDG_CONFIG_HOME: "/x" })).toBe("/x/herdr/sessions/ds-herdr-p");
  });
  test("links the server's sockets, replacing a wrong link and a dead file, and is idempotent", async () => {
    const home = join(dir, "linkhome"), srvDir = join(dir, "linksrv");
    mkdirSync(srvDir, { recursive: true });
    for (const f of ["herdr.sock", "herdr-client.sock"]) writeFileSync(join(srvDir, f), "");
    const sdir = herdrSessionDir("ds-herdr-l", { HOME: home });
    mkdirSync(sdir, { recursive: true });
    symlinkSync(join(dir, "elsewhere.sock"), join(sdir, "herdr.sock"));
    writeFileSync(join(sdir, "herdr-client.sock"), "");   // a dead socket file: nothing answers on it
    await linkHerdrSession(srvDir, "ds-herdr-l", { HOME: home });
    await linkHerdrSession(srvDir, "ds-herdr-l", { HOME: home });
    expect(readlinkSync(join(sdir, "herdr.sock"))).toBe(join(srvDir, "herdr.sock"));
    expect(readlinkSync(join(sdir, "herdr-client.sock"))).toBe(join(srvDir, "herdr-client.sock"));
  });
  test("links nothing for a socket the server does not have", async () => {
    const home = join(dir, "linkhome2"), srvDir = join(dir, "linksrv2");
    mkdirSync(srvDir, { recursive: true });
    await linkHerdrSession(srvDir, "ds-herdr-m", { HOME: home });
    expect(existsSync(herdrSessionDir("ds-herdr-m", { HOME: home }))).toBe(false);   // not even the folder
  });
  test("a project's backend made on a server an older loop started links it at once, before any create", () => {
    const home = join(dir, "linkhome3"), stateRoot = join(dir, "linkstate3");
    const srvDir = join(stateRoot, "olderp", "loop", "herdr");
    mkdirSync(srvDir, { recursive: true });
    writeFileSync(join(srvDir, "herdr.sock"), "");
    const b = projectHerdr("olderp", { stateRoot, bin: join(dir, "never-run"), home });
    expect(readlinkSync(join(herdrSessionDir("ds-herdr-olderp", { HOME: home }), "herdr.sock"))).toBe(b.socket);
  });
});

describe("herdr for a project, no server", () => {
  test("herdrBin: DS_HERDR_BIN, else the pinned install, else PATH", () => {
    const data = join(dir, "data"), pinned = join(herdrPinnedDir(undefined, { XDG_DATA_HOME: data }), "herdr");
    const given = join(dir, "given-herdr");
    writeFileSync(given, "");
    const onPath = () => "/usr/bin/herdr";
    expect(herdrBin({ env: { DS_HERDR_BIN: given, XDG_DATA_HOME: data }, which: onPath })).toBe(given);
    expect(herdrBin({ env: { DS_HERDR_BIN: join(dir, "gone"), XDG_DATA_HOME: data }, which: onPath })).toBeNull();
    expect(herdrBin({ env: { XDG_DATA_HOME: data }, which: onPath })).toBe("/usr/bin/herdr");
    mkdirSync(join(pinned, ".."), { recursive: true });
    writeFileSync(pinned, "");
    expect(pinned).toBe(join(data, "dev-studio", "herdr", "0.9.5", "herdr"));
    expect(herdrBin({ env: { XDG_DATA_HOME: data }, which: onPath })).toBe(pinned);
    expect(herdrBin({ env: { HOME: join(dir, "nohome") }, which: () => null })).toBeNull();
  });

  test("a read starts no server: an empty list, nothing closed, a terminal not found", async () => {
    const raw = projectHerdr("realp", { stateRoot: join(dir, "state") }), b = checked(raw);
    expect(raw.dir).toBe(join(dir, "state", "realp", "loop", "herdr"));
    expect(await b.call("terminal.list", {})).toEqual({ ok: true, terminals: [] });
    expect(await b.call("terminal.observe", {})).toEqual({ ok: true, terminals: [] });
    expect(await b.call("terminal.close", { id: "h-1" })).toEqual({ ok: true, closed: false });
    for (const a of [await b.call("agent.state", { id: "h-1" }), await b.call("terminal.read", { id: "h-1" })])
      expect(a.ok ? "ok" : a.error.code).toBe("not_found");
    expect(existsSync(raw.dir)).toBe(false);
  });

  test("a server that accepts but never answers stays failed: not read as no terminals, no second server", async () => {
    const stateRoot = join(dir, "slow-state"), project = "realp";
    const sockDir = join(stateRoot, project, "loop", "herdr");
    mkdirSync(sockDir, { recursive: true });
    const held: import("node:net").Socket[] = [];
    const srv = createServer((c) => { held.push(c); });   // takes the connection, never answers
    await new Promise<void>((r) => srv.listen(join(sockDir, "herdr.sock"), r));
    try {
      const b = projectHerdr(project, { stateRoot, bin: join(dir, "never-run"), home: join(dir, "slow-home"), timeoutMs: 300 });
      const l = await b.call("terminal.list", {});
      expect(l.ok ? "ok" : l.error.code).toBe("failed");
      expect(await b.ensureServer()).toBeNull();
      expect(b.server()).toBeNull();
    } finally { held.forEach((c) => c.destroy()); await new Promise((r) => srv.close(r)); }
  });

  test("a create with no binary fails naming how to install it, and starts nothing", async () => {
    const was = process.env.DS_HERDR_BIN;
    process.env.DS_HERDR_BIN = join(dir, "no-such-herdr");
    try {
      const a = await projectHerdr("realp", { stateRoot: join(dir, "state") }).call("terminal.create", { cwd: dir, label: "lead", group: "sq" });
      expect(a.ok ? "ok" : a.error.message).toContain("install it with: bun bin/backend/herdr.ts install");
    } finally { if (was === undefined) delete process.env.DS_HERDR_BIN; else process.env.DS_HERDR_BIN = was; }
  });

  test("a state root too deep for a unix socket puts the server's files in a short folder", () => {
    const deep = join(dir, "x".repeat(90));
    const b = projectHerdr("realp", { stateRoot: deep });
    expect(b.dir.startsWith(deep)).toBe(false);
    expect(Buffer.byteLength(b.socket)).toBeLessThanOrEqual(100);
    expect(projectHerdr("realp", { stateRoot: deep }).socket).toBe(b.socket);
  });

  test("the loop and the role scripts make herdr for a squad on it", () => {
    const store = { root: join(dir, "state") } as Store;
    const c = contracts()(store, "herdr", "realp");
    expect(c.caps).toEqual(HERDR_CAPS);
    expect(makeBackend(join(dir, "state"))("herdr", "realp")).not.toBeNull();
  });
});

const got = await fetchHerdr(join(dir, "bin"));
if ("skip" in got) {
  console.log(`backend-herdr: the herdr server cases are skipped: ${got.skip}`);
  describe("herdr server", () => { test.skip(`conformance and layout B (skipped: ${got.skip})`, () => {}); });
} else {
  const bin = got.bin, home = join(dir, "h"); // short: a unix socket path holds about 108 bytes
  // A killed or timed-out run skips afterAll: an exit guard stops the units synchronously, and
  // RuntimeMaxSec ends them even when the guard never ran (SIGKILL of the test process).
  const MAX_RUNTIME_S = 1800;
  process.env.DS_HERDR_MAX_RUNTIME_S = String(MAX_RUNTIME_S);
  const srv = await startHerdr({ bin, dir: join(dir, "srv"), name: `test-herdr-${process.pid}`, home, shell: "/bin/bash", maxRuntimeS: MAX_RUNTIME_S, link: true });
  afterAll(() => stopServer(srv.handle));
  const svDir = join(dir, "sv"), svName = `test-herdr-sv-${process.pid}-${Date.now()}`, svLog = join(svDir, "server.log");
  const guard = () => {
    stopServerSync(srv.handle);
    stopServerSync({ pid: 0, via: "systemd", unit: unitName(svName), log: svLog });
  };
  process.on("exit", guard);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { guard(); process.exit(1); });

  conformance({
    name: "herdr",
    make: () => herdrBackend(srv.socket),
    cwd: dir,
    timeout: 30_000,
    observe: true,
    survive: {
      caller: [process.execPath, HERDR, "caller", bin, svDir, svName, home],
      client: () => herdrBackend(join(svDir, "herdr.sock")),
      stop: (r) => stopServer({ pid: r.pid, via: r.via as "systemd" | "detached", unit: r.via === "systemd" ? unitName(svName) : null, log: svLog }),
    },
  });

  test("a faint prompt suggestion is not read as text (U20b)", async () => {
    const b = checked(herdrBackend(srv.socket));
    const t = await b.call("terminal.create", { cwd: dir, label: "faint", group: `sq-${process.pid}-faint` });
    if (!t.ok) throw new Error(t.error.message);
    const id = t.terminal.id;
    await b.call("terminal.send", { id, text: "clear; printf '\\033[39m❯ \\033[2msuggest me\\033[22m\\033[0m\\ntyped\\n❯ kept\\n'", submit: true });
    let text = "";
    for (let i = 0; i < 100 && !/^❯ kept$/m.test(text); i++) { await Bun.sleep(100); const r = await b.call("terminal.read", { id, screen: true }); if (r.ok) text = r.text + "\n"; }
    expect(text).toMatch(/^❯ \ntyped\n❯ kept$/m);
    expect(text).not.toContain("\x1b");
    expect(promptDraft(text.slice(0, text.indexOf("typed")))).toBe("");
    await b.call("terminal.close", { id });
  }, 30_000);

  // The four cases of tmux-submit.test.ts, with the same fake TUI in a herdr pane.
  describe.skipIf(!Bun.which("python3"))("a long poke to a slow TUI", () => {
    const tui = join(import.meta.dir, "fixtures", "fake-tui.py");
    const b = checked(herdrBackend(srv.socket, { settleMs: 150, settleCapMs: 3000 }));
    // Short enough for the box to fit a headless herdr pane: a box whose top rule scrolled off is not seen.
    const text = Array.from({ length: 12 }, (_, i) => `line ${i} of a long multi-line poke`).join("\n");
    const screen = async (id: string) => { const r = await b.call("terminal.read", { id, screen: true }); return r.ok ? r.text : ""; };
    const start = async (busy: number, mode = "") => {
      const t = await b.call("terminal.create", { cwd: dir, label: "tui", group: `sq-${process.pid}-tui` });
      if (!t.ok) throw new Error(t.error.message);
      const id = t.terminal.id;
      await b.call("terminal.send", { id, text: `exec python3 ${tui} ${busy} ${mode}`, submit: true });
      await shows(id, hasInputBox);
      return id;
    };
    // Waits for the screen itself, never a fixed time: a loaded runner is slow to draw.
    const shows = async (id: string, ok: (s: string) => boolean) => {
      const end = Date.now() + 15_000;
      let s = await screen(id);
      while (!ok(s) && Date.now() < end) { await Bun.sleep(100); s = await screen(id); }
      expect(ok(s)).toBe(true);
    };
    const submittedOnce = async (id: string) => {
      const s = await screen(id);
      expect(s.match(/submitted: /g)?.length).toBe(1);
      expect(s).toContain(`submitted: ${text.length} chars`); // whole, not sent early at its first newline
      await b.call("terminal.close", { id });
    };

    test("is submitted although the TUI is busy for a while after the paste", async () => {
      const id = await start(0.5);
      expect(await b.call("terminal.send", { id, text, submit: true })).toMatchObject({ ok: true });
      await submittedOnce(id);
    }, 30_000);

    test("is submitted by a second Enter when the first was dropped", async () => {
      const id = await start(0, "dropfirst");
      expect(await b.call("terminal.send", { id, text, submit: true })).toMatchObject({ ok: true });
      await submittedOnce(id);
    }, 30_000);

    test("a retry whose text is already in the box presses Enter only", async () => {
      const id = await start(0.1, "mark");
      await b.call("terminal.send", { id, text }); // typed, no Enter: the state a failed poke leaves
      await shows(id, (s) => inputBoxHolds(s, text) && s.includes("ready for keys"));
      expect(await b.call("terminal.send", { id, text, submit: true })).toMatchObject({ ok: true });
      await submittedOnce(id);
    }, 30_000);

    test("fails with 'typed but not submitted' when the box never clears", async () => {
      const id = await start(60); // busy for a minute: every Enter is dropped
      const r = await b.call("terminal.send", { id, text: "line one\nline two", submit: true });
      expect(r.ok ? "ok" : r.error.message).toContain("typed but not submitted");
      await b.call("terminal.close", { id });
    }, 30_000);
  });

  describe("herdr layout B", () => {
    type P = { pane_id: string; tab_id: string; workspace_id: string; tokens?: Record<string, string> };
    const panes = async () => ((await rpc(srv.socket, "pane.list")).result?.panes ?? []) as P[];
    const spaces = async () => ((await rpc(srv.socket, "workspace.list")).result?.workspaces ?? []) as { workspace_id: string; label: string; tokens?: Record<string, string> }[];

    test("one workspace per group, one tab per terminal, the group's workspace closes with its last tab", async () => {
      const b = checked(herdrBackend(srv.socket));
      const mk = async (label: string, group: string) => {
        const a = await b.call("terminal.create", { cwd: dir, label, group });
        if (!a.ok) throw new Error(a.error.message);
        return a.terminal.id;
      };
      const g1 = `sq-${process.pid}-1`, g2 = `sq-${process.pid}-2`;
      const [lead, thinker, other] = [await mk("lead", g1), await mk("thinker", g1), await mk("lead", g2)];
      const by = new Map((await panes()).map((p) => [p.tokens?.ds_id, p]));
      const [pl, pt, po] = [by.get(lead)!, by.get(thinker)!, by.get(other)!];
      expect(pl.workspace_id).toBe(pt.workspace_id);
      expect(pl.tab_id).not.toBe(pt.tab_id);
      expect(po.workspace_id).not.toBe(pl.workspace_id);
      const ws = (await spaces()).find((w) => w.workspace_id === pl.workspace_id)!;
      expect(ws).toMatchObject({ label: g1, tokens: { ds_g: groupKey(g1) } });
      const tabs = ((await rpc(srv.socket, "tab.list", { workspace_id: pl.workspace_id })).result?.tabs ?? []) as { tab_id: string; label: string }[];
      expect(tabs.map((t) => t.label).sort()).toEqual(["lead", "thinker"]);

      expect(await b.call("terminal.close", { id: lead })).toEqual({ ok: true, closed: true });
      expect((await spaces()).some((w) => w.workspace_id === pl.workspace_id)).toBe(true);
      expect(await b.call("terminal.close", { id: thinker })).toEqual({ ok: true, closed: true });
      expect((await spaces()).some((w) => w.tokens?.ds_g === groupKey(g1))).toBe(false);
      const again = await mk("lead", g1);
      expect((await panes()).find((p) => p.tokens?.ds_id === again)!.workspace_id).not.toBe(po.workspace_id);
      for (const id of [again, other]) await b.call("terminal.close", { id });
    }, 30_000);

    // U32: the launch line execs the agent, so an agent that exits by itself (`/exit`) ends the pane's
    // process: herdr closes the pane and its terminal leaves the list, read gone as after a kill.
    test("a pane at its shell lists at_shell and takes no agent_only send; a running program is not at_shell (U32)", async () => {
      const b = checked(herdrBackend(srv.socket));
      const a = await b.call("terminal.create", { cwd: dir, label: "shell", group: `sq-${process.pid}-shell` });
      if (!a.ok) throw new Error(a.error.message);
      const id = a.terminal.id;
      const atShell = async () => { const l = await b.call("terminal.list", {}); return l.ok ? l.terminals.find((t) => t.id === id)?.at_shell === true : null; };
      const screen = async () => { const r = await b.call("terminal.read", { id, screen: true }); return r.ok ? r.text : ""; };
      const until = async (ok: () => Promise<boolean>) => { const end = Date.now() + 15_000; while (!await ok() && Date.now() < end) await Bun.sleep(100); };
      // A bash prompt, its rc files run.
      await until(async () => (await screen()).trim() !== "" && await atShell() === true);
      expect(await atShell()).toBe(true);

      const before = await screen();
      for (const req of [{ text: "echo poked", submit: true }, { keys: ["Enter" as const] }]) {
        const r = await b.call("terminal.send", { id, ...req, agent_only: true });
        expect(r).toMatchObject({ ok: false, error: { code: "failed", message: `herdr ${id}: no agent in the pane (at a shell)` } });
      }
      await Bun.sleep(500);
      expect(await screen()).toBe(before);

      expect(await b.call("terminal.send", { id, text: "sleep 600", submit: true })).toMatchObject({ ok: true });
      await until(async () => await atShell() === false);
      expect(await atShell()).toBe(false);
      await b.call("terminal.close", { id });
    }, 60_000);

    test("a launch line that execs a program which exits by itself takes the terminal off the list (U32)", async () => {
      const b = checked(herdrBackend(srv.socket));
      const a = await b.call("terminal.create", { cwd: dir, label: "exits", group: `sq-${process.pid}-exit` });
      if (!a.ok) throw new Error(a.error.message);
      const id = a.terminal.id;
      expect(await b.call("terminal.send", { id, text: "exec sleep 1", submit: true })).toMatchObject({ ok: true });
      const listed = async () => { const l = await b.call("terminal.list", {}); return l.ok && l.terminals.some((t) => t.id === id); };
      const end = Date.now() + 15_000;
      while (await listed() && Date.now() < end) await Bun.sleep(250);
      expect(await listed()).toBe(false);
    }, 30_000);

    test("a project's backend starts its server on the first create; a new client finds it; a gone server reads empty and starts again", async () => {
      const project = `realp-${process.pid}`, stateRoot = join(dir, "pstate");
      const opts = { stateRoot, bin, home, shell: "/bin/bash", maxRuntimeS: MAX_RUNTIME_S };
      const b = projectHerdr(project, opts);
      const stop = async () => { const s = b.server(); if (s) await stopServer(s.handle); };
      process.on("exit", () => { const s = b.server(); if (s) stopServerSync(s.handle); });
      try {
        expect(await b.call("terminal.list", {})).toEqual({ ok: true, terminals: [] });
        const a = await b.call("terminal.create", { cwd: dir, label: "lead", group: "sq", env: { DS_GEN: "g1" } });
        if (!a.ok) throw new Error(a.error.message);
        expect(b.server()?.session).toBe(`ds-herdr-${project}`);
        expect(readFileSync(join(b.dir, "config.toml"), "utf8")).toContain("resume_agents_on_restore = false");
        // A new loop process: another client of the same project lists the terminal and starts nothing.
        const again = projectHerdr(project, opts);
        expect((await again.call("terminal.list", {})).ok && (await again.call("terminal.list", {}) as { terminals: { id: string; gen: string | null }[] }).terminals.map((t) => [t.id, t.gen])).toEqual([[a.terminal.id, "g1"]]);
        expect(await again.ensureServer()).toBeNull();
        // The trial's sampler reads the same server and prints one line per terminal.
        const sampled = Bun.spawnSync(["bun", join(import.meta.dir, "../../bin/backend/herdr.ts"), "states", stateRoot, project], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") } });
        expect(sampled.exitCode).toBe(0);
        expect(sampled.stdout.toString().trim().split("\t").slice(1, 4)).toEqual([a.terminal.id, "sq/lead", "g1"]);
        // The server gone (a crash, an upgrade): reads are empty, the next create starts a new one.
        await stop();
        expect(await again.call("terminal.list", {})).toEqual({ ok: true, terminals: [] });
        const c = await again.call("terminal.create", { cwd: dir, label: "lead", group: "sq" });
        if (!c.ok) throw new Error(c.error.message);
        expect(again.server()).not.toBeNull();
        // `ds up` stops a project's server by its state root, through herdr's own server.stop.
        expect(await stopHerdr(stateRoot, project)).toBe(true);
        expect(await again.call("terminal.list", {})).toEqual({ ok: true, terminals: [] });
      } finally { await stop().catch(() => {}); }
    }, 60_000);

    test("a server this client starts runs the login shell and drops the shells herdr restored; one already up is left alone", async () => {
      const project = `ghost-${process.pid}`, stateRoot = join(dir, "gstate"), shell = join(dir, "loginsh");
      symlinkSync("/bin/bash", shell);
      const opts = { stateRoot, bin, home, lookupShell: () => shell, maxRuntimeS: MAX_RUNTIME_S };
      const b = projectHerdr(project, opts);
      const handles: Parameters<typeof stopServer>[0][] = [];
      process.on("exit", () => { for (const h of handles) stopServerSync(h); });
      const all = async () => ((await rpc(b.socket, "pane.list")).result?.panes ?? []) as P[];
      const wids = async () => (((await rpc(b.socket, "workspace.list")).result?.workspaces ?? []) as { workspace_id: string }[]).map((w) => w.workspace_id);
      const make = async (group: string) => {
        const a = await b.call("terminal.create", { cwd: dir, label: "lead", group });
        if (!a.ok) throw new Error(a.error.message);
        handles.push(b.server()!.handle);
        return a.terminal.id;
      };
      try {
        await make("one");
        await make("two");
        expect(readFileSync(join(b.dir, "config.toml"), "utf8")).toContain(`default_shell = ${JSON.stringify(shell)}`);
        // herdr saves the layout on its own stop, and rebuilds it without our tokens on the next start.
        expect(await stopHerdr(stateRoot, project)).toBe(true);
        const id = await make("one");
        expect((await all()).map((p) => p.tokens?.ds_id)).toEqual([id]);
        expect(await wids()).toEqual([(await all())[0].workspace_id]);
        // A server already up is not touched, whoever made its untokened pane.
        await rpc(b.socket, "workspace.create", { cwd: dir, label: "mine", focus: false });
        expect(await projectHerdr(project, opts).ensureServer()).toBeNull();
        expect((await all()).length).toBe(2);
        // Next to one of ours in the same tab, only the untokened pane goes.
        await rpc(b.socket, "pane.split", { target_pane_id: (await all()).find((p) => p.tokens?.ds_id === id)!.pane_id, direction: "right", focus: false });
        await clearRestored(b.socket, b.dir);
        expect((await all()).map((p) => p.tokens?.ds_id)).toEqual([id]);
        expect((await wids()).length).toBe(1);
        expect(readFileSync(join(b.dir, "server.log"), "utf8")).not.toContain("clearing restored shells");
      } finally {
        await stopHerdr(stateRoot, project).catch(() => {});
        for (const h of handles) await stopServer(h).catch(() => {});
      }
    }, 90_000);

    test("a failed clear is written in the server's folder and throws nothing", async () => {
      const at = join(dir, "noclear");
      mkdirSync(at, { recursive: true });
      await clearRestored(join(at, "herdr.sock"), at);
      expect(readFileSync(join(at, "server.log"), "utf8")).toContain("ds: clearing restored shells: listing:");
    });

    test("herdr --session <the server's session> reaches the server, not a new one (U33)", async () => {
      const sdir = herdrSessionDir(srv.session, { HOME: home });
      expect(readlinkSync(join(sdir, "herdr.sock"))).toBe(srv.socket);
      // The client socket appears after the server answers: a later link pass (every backend made) picks it up.
      await linkHerdrSession(dirname(srv.socket), srv.session, { HOME: home });
      const clientSock = join(dirname(srv.socket), "herdr-client.sock");
      if (existsSync(clientSock)) expect(readlinkSync(join(sdir, "herdr-client.sock"))).toBe(clientSock);
      const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: home };
      const r = Bun.spawnSync([bin, "--session", srv.session, "session", "list", "--json"], { env });
      const listed = (JSON.parse(r.stdout.toString()).sessions as { name: string; running: boolean }[]).find((x) => x.name === srv.session);
      expect(listed?.running).toBe(true);
    });

    test("the server runs on the loop's config, in its own session", () => {
      expect(readFileSync(srv.config, "utf8")).toContain("resume_agents_on_restore = false");
      expect(srv.session).toStartWith("ds-test-herdr-");
    });
  });
}
