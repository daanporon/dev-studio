// doctor-hosts.test.ts — ds-doctor U3: `ds doctor` reaches the side hosts. The `doctor` host job runs the side's checks plus
// its link in the side loop (a `(keyring)` gh login fails there, whatever the shell says); main's fulfiller turns a host with
// no live link, an older dev-studio and a silent host into one line each; a side root answers with its own link check.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, hostBlock } from "../../bin/loop/fulfil/doctor.ts";
import { checkJob, doctorOn, runHere } from "../../bin/link/host-jobs.ts";
import { linkCheck, versionCheck, type Deps } from "../../bin/lib/host-checks.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function rig(): { root: string; store: Store } {
  const root = mkdtempSync(join(tmpdir(), "zzdoctorhosts-")); temps.push(root);
  const store = open(root); stores.push(store);
  return { root, store };
}
const keyring: Deps = {
  run: async (cmd) => ({ rc: 0, out: cmd[0] === "gh" ? "  ✓ Logged in to github.com account me (keyring)" : "", err: "" }),
  which: () => true, env: { PATH: "/x" }, herdr: () => null, disks: () => [],
};
const status = (root: string, state: string) => {
  mkdirSync(join(root, "link"), { recursive: true });
  writeFileSync(join(root, "link", "status.json"), JSON.stringify({ state, why: state === "up" ? "" : "main is gone", main: "ws://m", at: 1_700_000_000, pid: 1 }));
};

describe("the doctor host job", () => {
  test("takes no arguments", () => { expect(checkJob({ job: "doctor", junk: 1 })).toEqual({ job: "doctor" }); });

  test("a keyring gh login is a fail in the side loop, and the link passes while it is up", async () => {
    const { root, store } = rig();
    status(root, "up");
    const a = await runHere({ job: "doctor" }, { root, store, doctor: { deps: keyring, repos: [], roots: [] } }) as { checks: { check: string; status: string; fix: string }[]; commit: string };
    const gh = a.checks.find((c) => c.check === "github login")!;
    expect(gh.status).toBe("fail");
    expect(gh.fix).toContain("--insecure-storage");
    expect(a.checks.find((c) => c.check === "link")?.status).toBe("pass");
  });

  test("the real link's handler passes no store: the job opens this host's own", async () => {
    const { root } = rig();   // the loop.db exists under root, as on a side host
    status(root, "up");
    const a = await runHere({ job: "doctor" }, { root, doctor: { deps: keyring, repos: [], roots: [] } }) as { checks: { check: string; status: string }[] };
    expect(a.checks.find((c) => c.check === "link")?.status).toBe("pass");
  });

  test("main's email travels in the job and the side compares with it", async () => {
    let sent: unknown;
    await doctorOn("h", { send: async (_h, body) => { sent = body; return { checks: [], commit: "abc" }; } }, "m@x.io");
    expect(sent).toEqual({ job: "doctor", main_email: "m@x.io" });
    expect(checkJob({ job: "doctor", main_email: "m@x.io", junk: 1 })).toEqual({ job: "doctor", main_email: "m@x.io" });
    expect(() => checkJob({ job: "doctor", main_email: "a\nb" })).toThrow();
    const { root, store } = rig();
    status(root, "up");
    const run = async (cmd: string[]) => cmd[4] === "user.email" ? { rc: 0, out: "me@x.io\n", err: "" } : cmd[4] === "user.name" ? { rc: 0, out: "A\n", err: "" } : { rc: 1, out: "", err: "" };
    const deps = { ...keyring, run };
    const a = await runHere({ job: "doctor", main_email: "n@x.io" }, { root, store, doctor: { deps, repos: [], roots: [] } }) as { checks: { check: string; status: string }[] };
    expect(a.checks.find((c) => c.check === "git identity")?.status).toBe("warn");
  });

  test("the answer's shape is checked on main", async () => {
    await expect(doctorOn("h", { send: async () => ({ checks: "no", commit: "x" }) })).rejects.toThrow(/malformed/);
    const ok = await doctorOn("h", { send: async () => ({ checks: [{ check: "disk", status: "pass", detail: "d", fix: "" }], commit: "abc" }) });
    expect(ok.commit).toBe("abc");
  });
});

describe("main's block for one side host", () => {
  const accept = (s: Store, over: Record<string, unknown> = {}) =>
    s.upsert("hosts", { name: "mac" }, { status: "accepted", requested_at: 900, public_key: "k", fingerprint: "f", last_seen_at: 1000, unreachable_since: null, ...over });

  test("no live link: one line with the fix, and nothing is asked", async () => {
    const { store } = rig();
    accept(store, { unreachable_since: 1_700_000_000 });
    let asked = 0;
    const b = await hostBlock(store, "mac", "aaa", {}, 1000, async () => { asked++; throw new Error("no"); });
    expect(asked).toBe(0);
    expect(b.checks).toHaveLength(1);
    expect(b.checks[0]).toMatchObject({ check: "link", status: "warn" });
    expect(b.checks[0].detail).toContain("link down since 2023-11-14");
    expect(b.checks[0].fix).toBe("if it should be online, start its side loop (ds join <main> on it)");
  });

  test("the side host is sent the repos of main's projects", async () => {
    const { store } = rig(); accept(store);
    store.db.run("INSERT INTO projects (label, owner, name, observed_at) VALUES ('p', 'acme', 'widgets', 1)");
    let got: string[] = [];
    await hostBlock(store, "mac", "aaa", {}, 1000, async (_h, _o, _e, repos) => { got = repos ?? []; return { checks: [], commit: "aaa" }; });
    expect(got).toEqual(["https://github.com/acme/widgets.git"]);
  });

  test("an older dev-studio is a warn line, not an error", async () => {
    const { store } = rig(); accept(store);
    const b = await hostBlock(store, "mac", "aaa", {}, 1000, async () => { throw new Error("host mac: doctor: unknown job 'doctor'"); });
    expect(b.checks).toEqual([{ check: "doctor", status: "warn", detail: "runs an older dev-studio: it does not know the doctor job", fix: "ds update on main reaches it" }]);
  });

  test("a silent host is one line within the cap", async () => {
    const { store } = rig(); accept(store);
    const t = Date.now();
    const b = await hostBlock(store, "mac", "aaa", {}, 50, () => new Promise(() => {}));
    expect(Date.now() - t).toBeLessThan(2000);
    expect(b.checks[0]).toMatchObject({ check: "doctor", status: "fail" });
    expect(b.checks[0].detail).toMatch(/^no answer in /);
  });

  test("an ask that throws once and then answers shows no doctor fail", async () => {
    const { store } = rig(); accept(store);
    let n = 0;
    const b = await hostBlock(store, "mac", "aaa", {}, 1000, async () => {
      if (n++ === 0) throw new Error("The socket connection was closed unexpectedly");
      return { checks: [{ check: "disk", status: "pass", detail: "ok", fix: "" }], commit: "aaa" };
    }, 5);
    expect(n).toBe(2);
    expect(b.checks.some((c) => c.check === "doctor")).toBe(false);
    expect(b.checks[0].check).toBe("disk");
  });

  test("a reset twice is one plain line without fetch( or the host prefix", async () => {
    const { store } = rig(); accept(store);
    let n = 0;
    const b = await hostBlock(store, "mac", "aaa", {}, 1000, async () => { n++; throw new Error("host mac: doctor: ECONNRESET fetch(http://x)"); }, 5);
    expect(n).toBe(2);
    expect(b.checks).toHaveLength(1);
    expect(b.checks[0]).toMatchObject({ check: "doctor", status: "fail", detail: "no answer: the link closed while asking (its loop may be restarting)" });
    expect(b.checks[0].detail).not.toContain("fetch(");
    expect(b.checks[0].detail).not.toContain("host mac: doctor:");
    expect(b.checks[0].fix).toContain("run ds doctor again in a minute");
  });

  test("a long error is cut at a word boundary with an ellipsis, first line only", async () => {
    const { store } = rig(); accept(store);
    const long = "host mac: doctor: " + "word ".repeat(60) + "\nsecond line";
    const b = await hostBlock(store, "mac", "aaa", {}, 1000, async () => { throw new Error(long); }, 1);
    const d = b.checks[0].detail;
    expect(d.startsWith("no answer: word word")).toBe(true);
    expect(d.endsWith("word…")).toBe(true);
    expect(d.length - "no answer: ".length).toBeLessThanOrEqual(201);
    expect(d).not.toContain("second line");
  });

  test("unknown job is asked once", async () => {
    const { store } = rig(); accept(store);
    let n = 0;
    const b = await hostBlock(store, "mac", "aaa", {}, 1000, async () => { n++; throw new Error("unknown job 'doctor'"); }, 5);
    expect(n).toBe(1);
    expect(b.checks[0]).toMatchObject({ check: "doctor", status: "warn" });
  });

  test("the retry wait counts against the cap", async () => {
    const { store } = rig(); accept(store);
    const t = Date.now();
    const b = await hostBlock(store, "mac", "aaa", {}, 50, async () => { throw new Error("ECONNRESET"); }, 5000);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(b.checks[0].detail).toMatch(/^no answer in /);
  });

  test("an answer is the host's checks plus a version line", async () => {
    const { store } = rig(); accept(store);
    const b = await hostBlock(store, "mac", "bbbbbbbbbbbb", {}, 1000, async () => ({ checks: [{ check: "disk", status: "pass", detail: "ok", fix: "" }], commit: "aaaaaaaaaaaa" }));
    expect(b.checks.map((c) => `${c.check}:${c.status}`)).toEqual(["disk:pass", "version:warn"]);
  });
});

describe("small checks", () => {
  test("link: up passes, anything else fails with since and why; no status says the loop never ran", () => {
    expect(linkCheck({ state: "up" }).status).toBe("pass");
    const d = linkCheck({ state: "down", why: "main is gone", at: 1_700_000_000 }, 1_700_000_090);
    expect(d).toMatchObject({ status: "fail" });
    expect(d.detail).toContain("down since 2023-11-14 22:13Z (90s ago): main is gone");
    expect(linkCheck(null).detail).toContain("has not run");
  });
  test("version: the same commit passes, another warns", () => {
    expect(versionCheck("abc", "abcdef").status).toBe("pass");
    expect(versionCheck("abc", "def").status).toBe("warn");
  });
  test("the fulfiller is on a side loop's allow-list", async () => {
    const { SIDE_PLUGINS } = await import("../../bin/loop/core/side-plugins.ts");
    expect(SIDE_PLUGINS.fulfil).toContain("doctor");
    expect(doctor().name).toBe("doctor");
  });
});
