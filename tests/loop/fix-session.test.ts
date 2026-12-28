// fix-session.test.ts — `ds fix-session` on a made-up Mac (mac-rig.ts): what it asks, what it refuses, and the order in
// which it stops and starts things. The loop, the servers and `ds up` are fakes that write down each call.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixSession, type Deps } from "../../bin/commands/fix-session.ts";
import { herdrPlace } from "../../bin/backend/herdr.ts";
import { runningServers, serverTerminals, stopServerOf, type ProjectServer } from "../../bin/backend/project-servers.ts";
import { projectTmux } from "../../bin/backend/tmux.ts";
import { cronLoopEnv, ensureHeld, ensureLockFile, takeEnsureLock } from "../../bin/lib/loop-unit.ts";
import { fakeHerdr } from "./fake-herdr.ts";
import { fakeMac, restoreMac, WITHOUT_LOGIN } from "./mac-rig.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

const FIX = "~/.dev-studio/bin/ds fix-session";
const DS = join(import.meta.dir, "../../bin/ds");
const ACME: ProjectServer = { project: "acme", backend: "tmux" }, OTHER: ProjectServer = { project: "other", backend: "herdr" };

afterEach(restoreMac);

function project(root: string, label: string, backend: string): void {
  mkdirSync(join(root, label, "loop"), { recursive: true });
  writeFileSync(join(root, label, "dispatcher.json"), JSON.stringify({ home_repo: `path:/r/${label}`, studio_wt: `r::/w/${label}`, studio_backend: backend }));
}

/** Two projects, one on tmux and one on herdr, and a third on Orca. `calls` is what the command did, in order. */
function rig(o: Partial<Deps> = {}) {
  const root = tempRoot("zzfix-"), calls: string[] = [], said: string[] = [];
  project(root, "acme", "tmux"); project(root, "other", "herdr"); project(root, "onorca", "");
  let pid: number | undefined = 41;
  const d: Deps = {
    root, env: { PATH: process.env.PATH, DS_PLATFORM: process.env.DS_PLATFORM }, lockWaitMs: 0, out: (t) => said.push(t), err: (t) => said.push(t),
    loop: {
      pid: () => pid,
      stop: async () => { calls.push(`loop stop${ensureHeld(root) ? "" : " (no lock)"}`); pid = undefined; return 0; },
      start: async () => { calls.push(`loop start${ensureHeld(root) ? "" : " (no lock)"}`); pid = 42; return 0; },
    },
    running: async () => [ACME, OTHER],
    agents: async (s) => (s.project === "acme" ? ["the Studio", "lead (login-page)"] : ["builder-x (search)"]),
    stop: async (s) => { calls.push(`stop ${s.backend} ${s.project}`); return true; },
    up: async (p) => { calls.push(`up ${p}${ensureHeld(root) ? " (lock still held)" : ""}`); return 0; },
    confirmed: () => { calls.push("asked"); return true; },
    ...o,
  };
  return { root, calls, d, text: () => said.join(""), run: (...argv: string[]) => fixSession(argv, d) };
}

const ORDER = ["loop stop", "stop tmux acme", "stop herdr other", "loop start", "up acme", "up other"];

describe("the repair", () => {
  test("lists the agents and asks, then stops loop and servers, starts the loop and brings each Studio back, in that order", async () => {
    fakeMac();
    const r = rig();
    expect(await r.run()).toBe(0);
    expect(r.calls).toEqual(["asked", ...ORDER]);
    expect(r.text()).toContain("  acme (tmux): the Studio, lead (login-page)\n  other (herdr): builder-x (search)\n");
    expect(r.text()).toContain("it brings up the Studio of: acme, other\n");
  });

  test("--yes asks nothing; a no stops nothing", async () => {
    fakeMac();
    const yes = rig();
    expect([await yes.run("--yes"), yes.calls]).toEqual([0, ORDER]);
    const no = rig({ confirmed: () => false });
    expect([await no.run(), no.calls]).toEqual([1, []]);
    expect(no.text()).toContain("nothing was stopped");
  });

  test("an unknown flag is a usage error and stops nothing", async () => {
    fakeMac();
    const r = rig();
    expect([await r.run("--force"), r.calls]).toEqual([2, []]);
  });

  test("a server whose agents cannot be listed is named as such before the question", async () => {
    fakeMac();
    const r = rig({ agents: async () => null });
    expect(await r.run()).toBe(0);
    expect(r.text()).toContain("  acme (tmux): its agents could not be listed\n");
  });

  test("with no server left running it restarts the loop and still brings each Studio back", async () => {
    fakeMac();
    const r = rig({ running: async () => [] });
    expect([await r.run("--yes"), r.calls]).toEqual([0, ["loop stop", "loop start", "up acme", "up other"]]);
  });

  test("a server the old loop started while the question was open is stopped too, and named", async () => {
    fakeMac();
    const lists = [[ACME], [ACME, OTHER]], r = rig({ running: async () => lists.shift()! });
    expect([await r.run("--yes"), r.calls]).toEqual([0, ORDER]);
    expect(r.text()).toContain("the loop started the herdr server of other in the meantime\n");
  });

  test("a side host runs no `ds up`: its Studios are on main", async () => {
    fakeMac();
    const r = rig();
    mkdirSync(join(r.root, "link"));
    writeFileSync(join(r.root, "link", "host.json"), JSON.stringify({ main: "http://main.example", name: "side1" }));
    expect([await r.run("--yes"), r.calls]).toEqual([0, ORDER.filter((c) => !c.startsWith("up "))]);
  });
});

describe("cron", () => {
  test("an --ensure between the stop and the start starts nothing", async () => {
    fakeMac();
    const cron: string[] = [];
    const r = rig({
      stop: async () => {
        const p = Bun.spawn([DS, "loop-ts", "--ensure"], { env: { ...process.env, DS_STATE_ROOT: r.root, DS_LOOP_SYSTEMD: "0" }, stdout: "pipe", stderr: "pipe" });
        cron.push(await new Response(p.stdout).text());
        return true;
      },
    });
    expect(await r.run("--yes")).toBe(0);
    expect(cron).toEqual(Array(2).fill("loop: another ensure is running\n"));
    expect(existsSync(join(r.root, "loop.log"))).toBe(false);
  });

  test("an --ensure that holds the lock is waited for; one that keeps it stops the command before it stops anything", async () => {
    fakeMac();
    const r = rig({ lockWaitMs: 5_000 }), release = takeEnsureLock(ensureLockFile(r.root))!;
    setTimeout(release, 300);
    expect([await r.run("--yes"), r.calls]).toEqual([0, ORDER]);
    const held = rig(), keep = takeEnsureLock(ensureLockFile(held.root))!;
    expect([await held.run("--yes"), held.calls]).toEqual([1, []]);
    expect(held.text()).toContain("nothing was stopped: another `loop.sh --ensure`");
    keep();
  });
});

describe("refusals, which stop nothing", () => {
  const line = async (r: ReturnType<typeof rig>) => { const rc = await r.run("--yes"); return { rc, calls: r.calls, lines: r.text().trim().split("\n") }; };

  test("over SSH, also when that shell lists the login keychain", async () => {
    fakeMac().session("Background");
    const got = await line(rig());
    expect(got).toEqual({ rc: 2, calls: [], lines: [expect.stringContaining("not in the Mac's desktop session (over SSH, for example)")] });
  });

  test("in the desktop session, when the login keychain is not in the search list or cannot be asked", async () => {
    const mac = fakeMac();
    for (const list of [WITHOUT_LOGIN, null]) {
      mac.sees(list);
      expect(await line(rig())).toEqual({ rc: 2, calls: [], lines: [expect.stringContaining("cannot reach the login keychain itself")] });
    }
  });

  test("inside a tmux or herdr server it would stop; another tmux of the person's own is fine", async () => {
    fakeMac();
    const within = (env: (root: string) => Record<string, string>) => { const r = rig(); Object.assign(r.d.env, env(r.root)); return r; };
    expect(await line(within(() => ({ TMUX: "/private/tmp/tmux-501/ds-acme,812,0" })))).toEqual({ rc: 2, calls: [], lines: [expect.stringContaining("inside the tmux server of acme")] });
    expect(await line(within((root) => ({ HERDR_SOCKET_PATH: herdrPlace(root, "other").socket })))).toEqual({ rc: 2, calls: [], lines: [expect.stringContaining("inside the herdr server of other")] });
    expect((await line(within(() => ({ TMUX: "/private/tmp/tmux-501/default,812,0", HERDR_SOCKET_PATH: "/tmp/own.sock" })))).calls).toEqual(ORDER);
  });

  test("an agent", async () => {
    fakeMac();
    const r = rig();
    r.d.env.DS_MEMBER = "acme/login-page/lead";
    expect(await line(r)).toEqual({ rc: 2, calls: [], lines: [expect.stringContaining("acme/login-page/lead is an agent")] });
  });

  test("Linux: not needed, exit 0, and nothing is asked of the Mac's tools", async () => {
    const mac = fakeMac("linux"), r = rig();
    expect(await line(r)).toEqual({ rc: 0, calls: [], lines: [expect.stringContaining("not needed here")] });
    expect(mac.calls()).toEqual([]);
  });
});

describe("what goes wrong halfway", () => {
  test("a loop that does not come back: its log and the command to run again, and no `ds up`", async () => {
    fakeMac();
    const r = rig();
    r.d.loop.start = async () => { r.calls.push("loop start"); return 1; };
    expect([await r.run("--yes"), r.calls]).toEqual([1, ORDER.slice(0, 4)]);
    expect(r.text()).toContain(`the loop did not come back. Its log is ${join(r.root, "loop.log")}. Run \`${FIX}\` again`);
    expect(ensureHeld(r.root)).toBe(false);
  });

  test("a loop that does not stop: the servers are left alone", async () => {
    fakeMac();
    const r = rig();
    r.d.loop.stop = async () => 0;   // its pid still runs
    expect([await r.run("--yes"), r.calls]).toEqual([1, []]);
    expect(r.text()).toContain("the loop did not stop");
  });

  test("a server that does not stop is named, its project gets no `ds up`, and the loop still comes back", async () => {
    fakeMac();
    const r = rig({ stop: async (s) => { if (s.project === "acme") throw new Error("no answer"); return true; } });
    expect([await r.run("--yes"), r.calls]).toEqual([1, ["loop stop", "loop start", "up other"]]);
    expect(r.text()).toContain("the tmux server of acme did not stop");
    expect(r.text()).toContain(`run \`${FIX}\` again`);
  });

  test("a Studio that does not come up is named with the command for it", async () => {
    fakeMac();
    const r = rig({ up: async (p) => (p === "acme" ? 1 : 0) });
    expect(await r.run("--yes")).toBe(1);
    expect(r.text()).toContain("the Studio did not come up of: acme. Run `ds up <project>`");
  });
});

describe("the servers of a state root", () => {
  test("none runs: none is listed, and stopping one that is gone already is fine", async () => {
    const root = tempRoot("zzfix-");
    project(root, "zzgone", "tmux");
    expect(await runningServers(root, ["zzgone"])).toEqual([]);
    for (const backend of ["tmux", "herdr"] as const) expect(await stopServerOf(root, { project: "zzgone", backend })).toBe(true);
  });

  test("a herdr server: found, its agents listed, then stopped", async () => {
    const root = tempRoot("zzfix-"), server: ProjectServer = { project: "zzh", backend: "herdr" }, { dir, socket } = herdrPlace(root, "zzh");
    mkdirSync(dir, { recursive: true });
    const herdr = await fakeHerdr(socket);
    herdr.add({ id: "p1", cwd: root, label: "lead", group: "login-page" });
    expect(await runningServers(root, ["zzh"])).toEqual([server]);
    expect((await serverTerminals(root, server))?.map((t) => [t.label, t.group])).toEqual([["lead", "login-page"]]);
    expect(await stopServerOf(root, server)).toBe(true);
    expect(herdr.of("server.stop").length).toBe(1);
    expect(await runningServers(root, ["zzh"])).toEqual([]);
  });

  test.skipIf(!Bun.which("tmux"))("a tmux server: found under its own root only, its agents listed, then stopped", async () => {
    const root = tempRoot("zzfix-"), label = `zzfix${process.pid}`, server: ProjectServer = { project: label, backend: "tmux" };
    const tmux = projectTmux(label, { stateRoot: root });
    onTestEnd(() => { void tmux.killServer(); });
    const made = await tmux.call("terminal.create", { cwd: root, label: "lead", group: "login-page", env: {} });
    expect(made.ok).toBe(true);
    expect(await runningServers(root, [label])).toEqual([server]);
    expect(await runningServers(tempRoot("zzfix-"), [label])).toEqual([]);
    expect((await serverTerminals(root, server))?.map((t) => [t.label, t.group])).toEqual([["lead", "login-page"]]);
    expect(await stopServerOf(root, server)).toBe(true);
    expect(await runningServers(root, [label])).toEqual([]);
  });
});

describe("the loop it starts", () => {
  test("gets the cron line's PATH and Orca settings, and none of this shell's ORCA_* and CLAUDE*", () => {
    const line = "* * * * * [ -x /c/bin/loop/loop.sh ] && PATH='/o:/usr/bin' ORCA_USER_DATA_PATH='/d/it'\\''s 100\\% b'\\\\'c' DS_ORCA_CLI_BIN_DIR='/o' /c/bin/loop/loop.sh --ensure >> /c/state/loop-cron.log 2>&1";
    const shell = { HOME: "/h", ORCA_PANE: "1", CLAUDECODE: "1", ORCA_USER_DATA_PATH: "/shell" };
    expect(cronLoopEnv("/c", `# x\n${line}\n`, shell)).toEqual({ ORCA_PANE: null, CLAUDECODE: null, PATH: "/o:/usr/bin", ORCA_USER_DATA_PATH: "/d/it's 100% b\\c", DS_ORCA_CLI_BIN_DIR: "/o" });
    // Another checkout's line, or none: only the shell's own are taken away.
    for (const tab of [line.replaceAll("/c/", "/other/"), ""])
      expect(cronLoopEnv("/c", tab, shell)).toEqual({ ORCA_PANE: null, CLAUDECODE: null, ORCA_USER_DATA_PATH: null, DS_ORCA_CLI_BIN_DIR: null });
  });

  test("without a setsid command (a Mac) it leads its own process group, so Ctrl-C in the Terminal does not reach it", async () => {
    const root = tempRoot("zzfix-"), checkout = tempRoot("zzfix-"), bin = tempRoot("zzfix-");
    mkdirSync(join(checkout, "bin", "loop"), { recursive: true });
    writeFileSync(join(checkout, "bin", "loop", "main.ts"), "setTimeout(() => {}, 20_000);");
    symlinkSync(Bun.which("nohup")!, join(bin, "nohup"));
    // In a process of its own: Bun.which reads the PATH its process started with.
    const code = `import { spawnLoop } from ${JSON.stringify(join(import.meta.dir, "../../bin/lib/loop-unit.ts"))}; console.log(spawnLoop(${JSON.stringify(checkout)}, ${JSON.stringify(root)}));`;
    const pid = Number(Bun.spawnSync([process.execPath, "-e", code], { env: { ...process.env, PATH: bin } }).stdout.toString());
    expect(pid).toBeGreaterThan(1);
    onTestEnd(() => { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
    expect(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)]).stdout.toString().trim()).toBe(String(pid));
  });
});
