// host-checks.test.ts — ds-doctor U1: each host check, run over a fake runner, gives its pass/warn/fail and fix text.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { backendChecks, bunRun, diskChecks, gitIdentityCheck, gitSigningCheck, githubCheck, herdrServerChecks, loginChecks, linkCheck, repoChecks, runChecks, toolsCheck, type Deps, type Run } from "../../bin/lib/host-checks.ts";
import { HERDR_VERSION, herdrPinnedBin } from "../../bin/backend/herdr-bin.ts";
import { HERDR_PROTOCOL, herdrPlace } from "../../bin/backend/herdr.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { fakeMac, herdrRecord, restoreMac, tmuxRecord, WITH_LOGIN, WITHOUT_LOGIN } from "./mac-rig.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  restoreMac();
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const temp = () => { const d = mkdtempSync(join(tmpdir(), "zzhostchecks-")); temps.push(d); return d; };

const deps = (o: { have?: string[]; run?: Run; disks?: Deps["disks"]; herdr?: string | null } = {}): Deps => ({
  run: o.run ?? (async () => ({ rc: 0, out: "", err: "" })),
  which: (b) => (o.have ?? ["git", "jq", "bun", "gh", "tmux", "crontab", "claude"]).includes(b),
  env: { PATH: "/x" },
  herdr: () => o.herdr ?? null,
  disks: o.disks ?? (() => []),
});

describe("tools", () => {
  test("a missing tool is one fail line with its fix", () => {
    const r = toolsCheck(deps({ have: ["git", "bun", "crontab"] }), { side: false });
    expect(r).toEqual([{ check: "tools", status: "fail", detail: "jq is not on the loop's PATH", fix: "install jq (https://jqlang.github.io/jq/download/)" }]);
  });
  test("a main host needs crontab too, and every fix says how", () => {
    const r = toolsCheck(deps({ have: ["bun"] }), { side: false, agents: ["claude"] });
    expect(r.map((c) => c.fix)).toEqual([
      "install git (https://git-scm.com/downloads)",
      "install jq (https://jqlang.github.io/jq/download/)",
      "install Claude Code and run `claude login`",
      "install cron: the required loop watchdog runs from it",
    ]);
  });
  test("a missing herdr backend names its install command", async () => {
    expect((await backendChecks(deps(), ["herdr"]))[0].fix).toBe("bun bin/backend/herdr.ts install");
  });
  test("herdr: the pinned install or its version passes; another fails, or warns when DS_HERDR_BIN names it", async () => {
    const run = (v: string): Run => async () => ({ rc: 0, out: `herdr ${v}\n`, err: "" });
    const one = async (d: Deps) => (await backendChecks(d, ["herdr"]))[0];
    const pinned = herdrPinnedBin({ PATH: "/x" });
    expect(await one(deps({ herdr: pinned, run: run("0.8.0") }))).toMatchObject({ status: "pass", detail: `herdr ${HERDR_VERSION} (the pinned release)` });
    expect(await one(deps({ herdr: "/h/herdr", run: run(HERDR_VERSION) }))).toMatchObject({ status: "pass", detail: `herdr ${HERDR_VERSION} at /h/herdr` });
    expect(await one(deps({ herdr: "/h/herdr", run: run("0.8.0") }))).toMatchObject({ status: "fail", detail: `herdr 0.8.0 at /h/herdr, dev-studio needs ${HERDR_VERSION}`, fix: "bun bin/backend/herdr.ts install" });
    const named = { ...deps({ herdr: "/h/herdr", run: run("0.8.0") }), env: { DS_HERDR_BIN: "/h/herdr" } };
    expect((await one(named)).status).toBe("warn");
  });
  test("a project's herdr server of another protocol is named with how to stop it", async () => {
    const root = temp(), { dir, socket } = herdrPlace(root, "zzp");
    mkdirSync(dir, { recursive: true });
    let protocol = HERDR_PROTOCOL - 1;
    const server = createServer((c) => c.on("data", (d) => {
      const m = JSON.parse(String(d)) as { id: string };
      c.write(`${JSON.stringify({ id: m.id, result: { protocol, version: "0.8.0" } })}\n`);
    }));
    await new Promise<void>((res) => server.listen(socket, () => res()));
    try {
      const [c] = await herdrServerChecks(deps({ herdr: "/h/herdr" }), root, ["zzp", "zznone"]);
      expect(c).toMatchObject({ check: "backend", status: "fail" });
      expect(c!.detail).toContain(`herdr server 0.8.0 (protocol ${HERDR_PROTOCOL - 1}) of zzp on ${socket}`);
      expect(c!.fix).toContain("ds up zzp");
      expect(c!.fix).toContain(`HERDR_SOCKET_PATH='${socket}' '/h/herdr' server stop`);
      protocol = HERDR_PROTOCOL;
      expect(await herdrServerChecks(deps(), root, ["zzp"])).toEqual([]);
    } finally { server.close(); }
  });
  test("a side host also needs crontab and tmux or herdr", () => {
    const r = toolsCheck(deps({ have: ["git", "jq", "bun"] }), { side: true });
    expect(r.map((c) => c.detail.split(" ")[0])).toEqual(["crontab", "tmux"]);
    expect(toolsCheck(deps({ have: ["git", "jq", "bun", "crontab"], herdr: "/h" }), { side: true })[0].status).toBe("pass");
  });
  test("an agent kind with an account needs its binary", () => {
    expect(toolsCheck(deps({ have: ["git", "jq", "bun", "crontab"] }), { side: false, agents: ["codex"] })[0].detail).toContain("codex");
  });
  test("all present passes", () => expect(toolsCheck(deps(), { side: true, agents: ["claude"] })[0].status).toBe("pass"));
});

describe("github login", () => {
  const gh = (out: string, rc = 0) => deps({ run: async () => ({ rc, out, err: "" }) });
  test("a token in the keyring fails with the insecure-storage fix", async () => {
    const c = await githubCheck(gh("  ✓ Logged in to github.com account me (keyring)"));
    expect(c.status).toBe("fail");
    expect(c.fix).toContain("gh auth login --insecure-storage");
  });
  test("not logged in fails, logged in passes, no gh fails", async () => {
    expect((await githubCheck(gh("", 1))).detail).toContain("not logged in");
    expect((await githubCheck(gh("Logged in (GH_TOKEN)"))).status).toBe("pass");
    expect((await githubCheck(deps({ have: [] }))).detail).toContain("not installed");
  });
});

describe("repo access", () => {
  test("a git ls-remote that cannot read a username fails", async () => {
    const run: Run = async () => ({ rc: 128, out: "", err: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" });
    const [c] = await repoChecks(deps({ run }), ["https://github.com/o/r.git"]);
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("could not read Username");
  });
  test("a readable repo passes, and the read never prompts", async () => {
    let env: Record<string, string | undefined> | undefined;
    const run: Run = async (_c, o) => { env = o?.env; return { rc: 0, out: "abc\tHEAD", err: "" }; };
    expect((await repoChecks(deps({ run }), ["r"]))[0].status).toBe("pass");
    expect(env?.GIT_TERMINAL_PROMPT).toBe("0");
  });
});

describe("a hanging repo read", () => {
  test("is cut at the timeout, names its repo, and leaves no child behind", async () => {
    const root = temp(), pidFile = join(root, "child.pid");
    writeFileSync(join(root, "git"), `#!/bin/sh\n(sleep 60 & echo $! > "${pidFile}"; wait) &\nsleep 60\n`);
    chmodSync(join(root, "git"), 0o755);
    const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
    const t0 = Date.now();
    const [c] = await repoChecks({ ...deps({ run: (cmd, o) => bunRun(cmd, { ...o, timeoutMs: 1500 }) }), env }, ["https://example.test/o/r.git"]);
    expect(Date.now() - t0).toBeLessThan(12_000);
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("cannot read https://example.test/o/r.git: no answer in 10s");
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    await Bun.sleep(300);
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
    expect(existsSync(pidFile)).toBe(true);
  });
});

describe("agent logins", () => {
  test("a login folder without credentials fails, with them passes, absent fails", () => {
    const root = temp(), bare = join(root, "bare"), ok = join(root, "ok");
    mkdirSync(bare); mkdirSync(ok);
    writeFileSync(join(ok, ".credentials.json"), "{}");
    const r = loginChecks([
      { agent: "claude", account: "bare", dir: bare },
      { agent: "claude", account: "ok", dir: ok },
      { agent: "claude", account: "gone", dir: join(root, "gone") },
    ]);
    expect(r.map((c) => c.status)).toEqual(["fail", "pass", "fail"]);
    expect(r[0].detail).toContain("no credentials");
  });
});

describe("backend", () => {
  test("orca not answering fails; tmux on PATH passes", async () => {
    expect((await backendChecks(deps({ run: async () => ({ rc: 1, out: "", err: "" }) }), ["orca"]))[0].status).toBe("fail");
    expect((await backendChecks(deps({ have: ["orca", "tmux"] }), ["orca", "tmux"])).map((c) => c.status)).toEqual(["pass", "pass"]);
    expect((await backendChecks(deps({ have: [] }), ["tmux"]))[0].status).toBe("fail");
  });
});

describe("disk", () => {
  const at = (pct: number): Deps["disks"] => (p) => p.map((path) => ({ path, total_kb: 1000, free_kb: pct * 10 }));
  test("6% free fails against the 20% limit, 50% passes, limit 0 is off", () => {
    expect(diskChecks(deps({ disks: at(6) }), [tmpdir()], 20)[0]).toMatchObject({ check: "disk", status: "fail" });
    expect(diskChecks(deps({ disks: at(50) }), [tmpdir()], 20)[0].status).toBe("pass");
    expect(diskChecks(deps({ disks: at(6) }), [tmpdir()], 0)[0].status).toBe("pass");
  });
});

describe("login keychain", () => {
  const KEYRING = "  ✓ Logged in to github.com account me (keyring)";
  // `loop` is what `security list-keychains` prints for the loop, `server` the record of the tmux server (or `backend`'s).
  // `up`: that server runs; without a record it only answers. `side`: a side host, whose loop.db holds no project.
  type Case = { platform?: "darwin" | "linux"; backend?: "tmux" | "herdr"; up?: boolean; side?: boolean };
  async function doctor(loop: string, server: "yes" | "no" | "unknown" | null, { platform = "darwin", backend = "tmux", up = server !== null, side = false }: Case = {}) {
    fakeMac(platform);
    const s = open(temp()); stores.push(s);
    if (!side) s.db.run("INSERT INTO projects (label, doc, observed_at) VALUES ('zzp', '{}', 1)");
    if (server) (backend === "tmux" ? tmuxRecord : herdrRecord)(s.root, "zzp", server);
    const place = herdrPlace(s.root, "zzp"), herdr = backend === "herdr" && up ? createServer((c) => c.destroy()) : null;
    if (herdr) { mkdirSync(place.dir, { recursive: true }); await new Promise<void>((res) => herdr.listen(place.socket, () => res())); }
    const asked: string[] = [];
    const run: Run = async (cmd) => {
      asked.push(cmd[0]!);
      if (cmd[0] === "security") return { rc: 0, out: loop, err: "" };
      if (cmd[0] === "tmux") return { rc: up && backend === "tmux" && cmd.includes("ds-zzp") ? 0 : 1, out: "", err: "" };
      return { rc: 0, out: cmd[0] === "gh" ? KEYRING : "", err: "" };
    };
    const rows = await runChecks(s, { side, deps: { ...deps({ run, herdr: "/h/herdr" }), env: { ...process.env } }, repos: [], roots: [] }).finally(() => herdr?.close());
    restoreMac();
    const of = (n: string) => rows.filter((r) => r.check === n);
    return { keychain: of("login keychain"), gh: of("github login").map((r) => r.status), security: asked.filter((c) => c === "security").length, socket: place.socket };
  }

  test("both see it: one pass row, and a gh login in the keychain is accepted", async () => {
    for (const server of ["yes", null] as const) {
      const r = await doctor(WITH_LOGIN, server);
      expect([r.keychain.map((c) => c.status), r.gh]).toEqual([["pass"], ["pass"]]);
    }
  });
  test("the server does not, the loop does: the project's fail with the card's text and repair", async () => {
    const r = await doctor(WITH_LOGIN, "no");
    expect(r.keychain).toEqual([{ check: "login keychain", status: "fail",
      detail: `the agents of zzp run (tmux) outside the Mac's desktop session and cannot reach the login keychain, so an agent there says "Not logged in" while its account is fine`,
      fix: expect.stringContaining("tmux -L ds-zzp kill-server") }]);
    expect(r.gh).toEqual(["fail"]);
  });
  test("a herdr server that does not: the same fail, with that server's own stop line", async () => {
    const r = await doctor(WITH_LOGIN, "no", { backend: "herdr" });
    expect(r.keychain.map((c) => c.status)).toEqual(["fail"]);
    expect(r.keychain[0].detail).toStartWith("the agents of zzp run (herdr) outside the Mac's desktop session");
    expect(r.keychain[0].fix).toContain(`HERDR_SOCKET_PATH='${r.socket}' '/h/herdr' server stop`);
  });
  test("a side host finds the servers in its state folders and brings no project back up", async () => {
    const r = await doctor(WITH_LOGIN, "no", { side: true });
    expect(r.keychain.map((c) => [c.status, c.detail.startsWith("the agents of zzp run (tmux)")])).toEqual([["fail", true]]);
    expect(r.keychain[0].fix).toContain("tmux -L ds-zzp kill-server");
    expect(r.keychain[0].fix).not.toContain("ds up");
  });
  test("a running server without a record, tmux or herdr, is no fail and no yes", async () => {
    for (const backend of ["tmux", "herdr"] as const) {
      const r = await doctor(WITH_LOGIN, null, { backend, up: true });
      expect([backend, r.keychain, r.gh]).toEqual([backend, [], ["fail"]]);
    }
  });
  test("the loop does not, the server does: the loop's own fail, whose repair stops no terminal server", async () => {
    const r = await doctor(WITHOUT_LOGIN, "yes");
    expect(r.keychain.map((c) => [c.status, c.detail.startsWith("the loop runs outside the Mac's desktop session")])).toEqual([["fail", true]]);
    expect(r.keychain[0].fix).not.toContain("kill-server");
    expect(r.gh).toEqual(["fail"]);
  });
  test("an unknown answer is no fail and no yes", async () => {
    for (const [loop, server] of [[WITH_LOGIN, "unknown"], ["", "yes"]] as const) {
      const r = await doctor(loop, server);
      expect([r.keychain, r.gh]).toEqual([[], ["fail"]]);
    }
  });
  test("Linux never runs `security` and keeps the keyring fix", async () => {
    const r = await doctor(WITHOUT_LOGIN, "no", { platform: "linux" });
    expect([r.keychain, r.gh, r.security]).toEqual([[], ["fail"], 0]);
  });
});

describe("runChecks", () => {
  test("runs every check of a host through the deps", async () => {
    const s = open(temp()); stores.push(s);
    const r = await runChecks(s, { side: false, deps: deps({ have: ["git", "bun", "crontab"], disks: () => [{ path: "/", total_kb: 100, free_kb: 6 }] }), repos: [], roots: [] });
    const by = (n: string) => r.filter((c) => c.check === n).map((c) => c.status);
    expect(by("tools")).toEqual(["fail"]);
    expect(by("github login")).toEqual(["fail"]);
    expect(by("disk")).toEqual(["fail"]);
  });

  test("main checks the backends its projects use; with none, Orca only when it is here", async () => {
    const rows = async (docs: string[], have: string[]) => {
      const s = open(temp()); stores.push(s);
      docs.forEach((doc, i) => s.db.run("INSERT INTO projects (label, doc, observed_at) VALUES (?, ?, 1)", [`p${i}`, doc]));
      const r = await runChecks(s, { side: false, deps: deps({ have }), repos: [], roots: [] });
      return r.filter((c) => c.check === "backend").map((c) => c.detail);
    };
    expect(await rows([], [])).toEqual([]);
    expect(await rows([], ["orca"])).toEqual(["orca answers"]);
    expect(await rows(['{"studio_backend":"tmux"}'], ["orca", "tmux"])).toEqual(["tmux found"]);
    expect(await rows(["{}", '{"studio_backend":"orca-lite"}'], ["orca"])).toEqual(["orca answers"]);
  });

  test("the repo check reads owner/name.git once per repo and skips a project without a name", async () => {
    const s = open(temp()); stores.push(s);
    const ins = (l: string, o: string | null, n: string | null) => s.db.run("INSERT INTO projects (label, owner, name, observed_at) VALUES (?, ?, ?, 1)", [l, o, n]);
    ins("a", "acme", "widgets"); ins("b", "example", "gadgets"); ins("c", "acme", "widgets"); ins("d", "someone", null);
    const asked: string[] = [];
    const run: Run = async (cmd) => { if (cmd[1] === "ls-remote") asked.push(cmd[2]!); return { rc: 0, out: "", err: "" }; };
    await runChecks(s, { side: false, deps: deps({ run }), roots: [] });
    expect(asked.sort()).toEqual(["https://github.com/acme/widgets.git", "https://github.com/example/gadgets.git"]);
  });

  test("a side host reads the repos main names, never the stale projects of its own loop.db", async () => {
    const s = open(temp()); stores.push(s);
    s.db.run("INSERT INTO projects (label, owner, name, observed_at) VALUES ('old', 'stale', 'oldrepo', 1)");
    const asked: string[] = [];
    const run: Run = async (cmd) => { if (cmd[1] === "ls-remote") asked.push(cmd[2]!); return { rc: 0, out: "", err: "" }; };
    await runChecks(s, { side: true, deps: deps({ run }), roots: [], repos: ["https://github.com/acme/fresh.git"] });
    expect(asked).toEqual(["https://github.com/acme/fresh.git"]);
    asked.length = 0;
    const r = await runChecks(s, { side: true, deps: deps({ run }), roots: [] });
    expect(asked).toEqual([]);
    expect(r.find((c) => c.check === "repo access")?.status).toBe("pass");
  });

  test("a check that does not answer within the cap is one failed line, the rest still answer", async () => {
    const s = open(temp()); stores.push(s);
    const d = deps({ have: ["git", "bun", "jq", "gh", "crontab"], run: () => new Promise(() => {}) });
    const r = await runChecks(s, { side: false, deps: d, repos: [], roots: [], capMs: 50 });
    expect(r.find((c) => c.check === "github login")).toMatchObject({ status: "fail", detail: expect.stringContaining("no answer in") });
    expect(r.find((c) => c.check === "tools")?.status).toBe("pass");
  });
});

describe("m1: the disk limit with no project is this host's", () => {
  test("ds host set local disk_card_free_pct 99 makes a 50% free disk fail", async () => {
    const s = open(temp()); stores.push(s);
    s.db.run("INSERT OR REPLACE INTO host_config (host, key, value, set_at) VALUES ('local', 'disk_card_free_pct', '99', 1)");
    const d = deps({ disks: () => [{ path: "/", total_kb: 100, free_kb: 50 }] });
    const r = await runChecks(s, { side: false, deps: d, repos: [], roots: [] });
    expect(r.find((c) => c.check === "disk")).toMatchObject({ status: "fail", detail: expect.stringContaining("below 99%") });
  });
});

describe("m3: the link fix follows the cause", () => {
  const down = { state: "down", why: "link: main unreachable", at: 100, main: "http://main:9" };
  test("main unreachable: check main, never start the side loop", () => {
    const c = linkCheck(down, 200);
    expect(c.fix).toContain("main at http://main:9 does not answer");
    expect(c.fix).toContain("link_listen");
    expect(c.fix).not.toContain("start the side loop");
  });
  test("a refusal gives main's reason and its fix", () => {
    const c = linkCheck({ ...down, state: "refused", why: "this host is not accepted" }, 200);
    expect(c.fix).toContain("this host is not accepted");
    expect(c.fix).toContain("ds host accept");
  });
  test("no status yet is not told to start a running loop", () => expect(linkCheck(null).fix).not.toContain("start the side loop"));
});

describe("git identity and signing (U47)", () => {
  const cfg = (m: Record<string, string>): Run => async (cmd) => {
    const k = cmd[cmd.length - 1];
    return cmd[1] === "config" && k in m ? { rc: 0, out: m[k] + "\n", err: "" } : { rc: 1, out: "", err: "" };
  };
  test("an unset email fails with the fix", async () => {
    const c = await gitIdentityCheck(deps({ run: cfg({ "user.name": "A" }) }));
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("user.email");
    expect(c.fix).toContain("git config --global");
  });
  test("an email that differs from main's warns with both; the same passes; no main email skips", async () => {
    const d = deps({ run: cfg({ "user.name": "A", "user.email": "me@x.io" }) });
    const w = await gitIdentityCheck(d, "123+u@users.noreply.github.com");
    expect(w.status).toBe("warn");
    expect(w.detail).toContain("me@x.io");
    expect(w.detail).toContain("123+u@users.noreply.github.com");
    expect(w.fix).toBe('git config --global user.email "123+u@users.noreply.github.com"');
    expect((await gitIdentityCheck(d, "ME@x.io")).status).toBe("pass");
    expect((await gitIdentityCheck(d)).status).toBe("pass");
  });
  test("signing off passes and says so", async () => {
    const c = await gitSigningCheck(deps({ run: cfg({ "commit.gpgsign": "false" }) }));
    expect(c.status).toBe("pass");
    expect(c.detail).toContain("off");
  });
  test("signing on: a failing throwaway commit warns with git's last line; success passes", async () => {
    const seen: string[][] = [];
    const run = (fail: boolean): Run => async (cmd, o) => {
      seen.push(cmd);
      if (cmd[1] === "config") return { rc: 0, out: "true\n", err: "" };
      if (cmd.includes("commit-tree")) {
        expect(o?.env?.GIT_TERMINAL_PROMPT).toBe("0");
        return fail ? { rc: 128, out: "", err: "error: 1Password: failed to fill whole buffer\nfatal: failed to write commit object\n" } : { rc: 0, out: "abc\n", err: "" };
      }
      return { rc: 0, out: "4b825dc\n", err: "" };
    };
    const w = await gitSigningCheck(deps({ run: run(true) }));
    expect(w.status).toBe("warn");
    expect(w.detail).toContain("fatal: failed to write commit object");
    expect(w.fix).toContain("commit.gpgsign false");
    expect((await gitSigningCheck(deps({ run: run(false) }))).status).toBe("pass");
    expect(seen.some((c) => c.includes("-S"))).toBe(true);
  });
});
