// The web terminal's access check (terminal plan U3, KTD7): a table of recorded `tailscale` answers and peer
// addresses → allowed or one fixed refusal. The fixtures in tests/fixtures/tailscale have the shapes this host's
// tailscale prints, with made-up names and documentation-range addresses: the server is 192.0.2.10 and
// 2001:db8:5e::10, the owner's phone 198.51.100.20, another user's laptop 203.0.113.30.
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatAddr, parseAddr, REFUSALS, runTailscale, terminalAccess, type TailscaleRun } from "../../bin/board/terminal-access.ts";

const dir = join(import.meta.dir, "../fixtures/tailscale");
const fx = (name: string): Record<string, any> => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
const STATUS = fx("status");
const OWNER = fx("whois-owner-phone");

const SERVER_V4 = "192.0.2.10";
const SERVER_V6 = "2001:db8:5e::10";
const PHONE = "198.51.100.20";
const OTHER = "203.0.113.30";

// A stand-in for tailscale: `status` and `whois` answer from the table and every call is recorded. An answer is
// null (exit non-zero), `{raw}` (that text printed as is) or any other value (printed as JSON).
type Answer = unknown;
function fake(status: Answer, whois: Answer = null): { run: TailscaleRun; calls: string[][] } {
  const calls: string[][] = [];
  const out = (a: Answer): string | null =>
    a === null ? null : typeof a === "object" && a !== null && "raw" in a ? (a as { raw: string }).raw : JSON.stringify(a);
  const run: TailscaleRun = async (args) => {
    calls.push(args);
    return out(args[0] === "status" ? status : args[0] === "whois" ? whois : null);
  };
  return { run, calls };
}
const whoisCalls = (calls: string[][]) => calls.filter((c) => c[0] === "whois");
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
function edit<T>(v: T, f: (x: any) => void): T {
  const c = clone(v);
  f(c);
  return c;
}

describe("terminalAccess: who may open the terminal", () => {
  test("the owner's phone is allowed, with its device name", async () => {
    const { run, calls } = fake(STATUS, OWNER);
    expect(await terminalAccess(PHONE, run)).toEqual({ ok: true, device: "owner-phone", peer: PHONE });
    expect(whoisCalls(calls)).toEqual([["whois", "--json", PHONE]]);
  });

  test("the owner's phone through a dual-stack listener: allowed, and whois gets the plain IPv4 address", async () => {
    const { run, calls } = fake(STATUS, OWNER);
    expect(await terminalAccess(`::ffff:${PHONE}`, run)).toMatchObject({ ok: true, peer: PHONE });
    expect(whoisCalls(calls)).toEqual([["whois", "--json", PHONE]]);
  });

  test("a device of another user in the tailnet is refused other-user", async () => {
    expect(await terminalAccess(OTHER, fake(STATUS, fx("whois-other-user")).run)).toEqual({ ok: false, reason: "other-user" });
  });

  test("the same login name with a different user id is refused other-user", async () => {
    const twin = edit(OWNER, (w) => { w.UserProfile.ID = 27182818284; });
    expect(twin.UserProfile.LoginName).toBe(STATUS.User["31415926535"].LoginName);
    expect(await terminalAccess(PHONE, fake(STATUS, twin).run)).toEqual({ ok: false, reason: "other-user" });
  });

  test("a tagged device is refused tagged, even under the owner's id", async () => {
    expect(await terminalAccess("203.0.113.40", fake(STATUS, fx("whois-tagged")).run)).toEqual({ ok: false, reason: "tagged" });
  });

  test("a device shared in from another tailnet is refused shared, even under the owner's id", async () => {
    expect(await terminalAccess("203.0.113.50", fake(STATUS, fx("whois-shared")).run)).toEqual({ ok: false, reason: "shared" });
  });

  test("whois exits 1 (not a node of this tailnet) → unknown", async () => {
    expect(await terminalAccess("203.0.113.99", fake(STATUS, null).run)).toEqual({ ok: false, reason: "unknown" });
  });

  test("the server itself tagged → server-tagged, before any whois", async () => {
    const { run, calls } = fake(edit(STATUS, (s) => { s.Self.Tags = ["tag:server"]; }), OWNER);
    expect(await terminalAccess(PHONE, run)).toEqual({ ok: false, reason: "server-tagged" });
    expect(whoisCalls(calls)).toEqual([]);
  });

  test("an empty Tags list on the server or the device counts as untagged", async () => {
    const s = edit(STATUS, (x) => { x.Self.Tags = []; });
    const w = edit(OWNER, (x) => { x.Node.Tags = []; });
    expect(await terminalAccess(PHONE, fake(s, w).run)).toMatchObject({ ok: true });
  });
});

describe("terminalAccess: P3, never the server itself", () => {
  const local = [
    "127.0.0.1", "127.0.0.2", "127.255.255.254", "::1", "0:0:0:0:0:0:0:1",
    "::ffff:127.0.0.1", "::FFFF:7f00:1", SERVER_V4, `::ffff:${SERVER_V4}`, SERVER_V6, "2001:0db8:005e:0000:0000:0000:0000:0010",
  ];
  for (const peer of local) {
    test(`${peer} → local, and whois is not called`, async () => {
      // whois would say "the owner" for the server's own address: the check must stop before it.
      const { run, calls } = fake(STATUS, OWNER);
      expect(await terminalAccess(peer, run)).toEqual({ ok: false, reason: "local" });
      expect(whoisCalls(calls)).toEqual([]);
    });
  }

  test("an address that only looks like the server's as a string prefix is not local", async () => {
    expect(await terminalAccess("192.0.2.100", fake(STATUS, OWNER).run)).toMatchObject({ ok: true });
  });
});

describe("terminalAccess: fails closed", () => {
  test("no tailscale, status exits non-zero, status prints no JSON → no-tailscale", async () => {
    expect(await terminalAccess(PHONE, fake(null, OWNER).run)).toEqual({ ok: false, reason: "no-tailscale" });
    expect(await terminalAccess(PHONE, fake({ raw: "" }, OWNER).run)).toEqual({ ok: false, reason: "no-tailscale" });
    expect(await terminalAccess(PHONE, fake({ raw: "Tailscale is stopped." }, OWNER).run)).toEqual({ ok: false, reason: "no-tailscale" });
    expect(await terminalAccess(PHONE, fake({ raw: "null" }, OWNER).run)).toEqual({ ok: false, reason: "no-tailscale" });
  });

  test("whois prints no JSON → unknown", async () => {
    expect(await terminalAccess(PHONE, fake(STATUS, { raw: "{not json" }).run)).toEqual({ ok: false, reason: "unknown" });
  });

  test("a peer that is not an address → unknown, and whois is not called", async () => {
    for (const peer of ["", "localhost", "-h", "198.51.100.020", "198.51.100", "fe80::1%eth0", "1::2::3", "::ffff:1.2.3", "[::1]"]) {
      const { run, calls } = fake(STATUS, OWNER);
      expect(await terminalAccess(peer, run)).toEqual({ ok: false, reason: "unknown" });
      expect(whoisCalls(calls)).toEqual([]);
    }
  });

  // One row per field a step reads, missing and of another type than recorded: each refuses, none allows.
  const statusRows: [string, (s: any) => void][] = [
    ["Self missing", (s) => { delete s.Self; }],
    ["Self not an object", (s) => { s.Self = "devbox"; }],
    ["Self.TailscaleIPs missing", (s) => { delete s.Self.TailscaleIPs; }],
    ["Self.TailscaleIPs null", (s) => { s.Self.TailscaleIPs = null; }],
    ["Self.TailscaleIPs empty", (s) => { s.Self.TailscaleIPs = []; }],
    ["Self.TailscaleIPs a string", (s) => { s.Self.TailscaleIPs = SERVER_V4; }],
    ["Self.TailscaleIPs holding a non-address", (s) => { s.Self.TailscaleIPs = [SERVER_V4, 7]; }],
    ["Self.Tags null", (s) => { s.Self.Tags = null; }],
    ["Self.Tags a string", (s) => { s.Self.Tags = "tag:server"; }],
    ["Self.Tags holding a non-string", (s) => { s.Self.Tags = [1]; }],
    ["Self.UserID missing", (s) => { delete s.Self.UserID; }],
    ["Self.UserID null", (s) => { s.Self.UserID = null; }],
    ["Self.UserID zero", (s) => { s.Self.UserID = 0; }],
    ["Self.UserID a string", (s) => { s.Self.UserID = "31415926535"; }],
    ["Self.UserID past 2^53", (s) => { s.Self.UserID = 2 ** 53 + 2; }],
  ];
  for (const [name, f] of statusRows) {
    test(`status: ${name} → unknown`, async () => {
      expect(await terminalAccess(PHONE, fake(edit(STATUS, f), OWNER).run)).toEqual({ ok: false, reason: "unknown" });
    });
  }

  const whoisRows: [string, (w: any) => void][] = [
    ["Node missing", (w) => { delete w.Node; }],
    ["Node null", (w) => { w.Node = null; }],
    ["UserProfile missing", (w) => { delete w.UserProfile; }],
    ["UserProfile a list", (w) => { w.UserProfile = [OWNER.UserProfile]; }],
    ["Node.Tags null", (w) => { w.Node.Tags = null; }],
    ["Node.Tags a string", (w) => { w.Node.Tags = "tag:ci"; }],
    ["Node.Sharer null", (w) => { w.Node.Sharer = null; }],
    ["Node.Sharer zero", (w) => { w.Node.Sharer = 0; }],
    ["Node.Sharer a string", (w) => { w.Node.Sharer = "16180339887"; }],
    ["UserProfile.ID missing", (w) => { delete w.UserProfile.ID; }],
    ["UserProfile.ID null", (w) => { w.UserProfile.ID = null; }],
    ["UserProfile.ID zero", (w) => { w.UserProfile.ID = 0; }],
    ["UserProfile.ID a string", (w) => { w.UserProfile.ID = "31415926535"; }],
    ["UserProfile.ID fractional", (w) => { w.UserProfile.ID = 31415926535.5; }],
  ];
  for (const [name, f] of whoisRows) {
    test(`whois: ${name} → unknown`, async () => {
      expect(await terminalAccess(PHONE, fake(STATUS, edit(OWNER, f)).run)).toEqual({ ok: false, reason: "unknown" });
    });
  }

  test("two ids past 2^53 that JSON.parse rounds to one number are never allowed", async () => {
    const s = edit(STATUS, (x) => { x.Self.UserID = "@ID@"; });
    const w = edit(OWNER, (x) => { x.UserProfile.ID = "@ID@"; });
    const status = { raw: JSON.stringify(s).replace('"@ID@"', "9007199254740993") };
    const whois = { raw: JSON.stringify(w).replace('"@ID@"', "9007199254740992") };
    expect(await terminalAccess(PHONE, fake(status, whois).run)).toEqual({ ok: false, reason: "unknown" });
  });

  test("the refusal reasons are the seven fixed ones the terminal page names", () => {
    expect([...REFUSALS].sort()).toEqual(["local", "no-tailscale", "other-user", "server-tagged", "shared", "tagged", "unknown"]);
  });
});

describe("runTailscale, the default runner", () => {
  const saved = process.env.PATH;
  function withFake(script: string): string {
    const d = mkdtempSync(join(tmpdir(), "ds-ts-access-"));
    writeFileSync(join(d, "tailscale"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(d, "tailscale"), 0o755);
    process.env.PATH = `${d}:/usr/bin:/bin`;
    return d;
  }
  const restore = (d: string) => { process.env.PATH = saved; rmSync(d, { recursive: true, force: true }); };

  test("no tailscale binary → null, and terminalAccess refuses no-tailscale", async () => {
    process.env.PATH = "/nonexistent-ds-dir";
    try {
      expect(await runTailscale(["status", "--json"])).toBeNull();
      expect(await terminalAccess(PHONE)).toEqual({ ok: false, reason: "no-tailscale" });
    } finally { process.env.PATH = saved; }
  });

  test("exit 0 → its stdout; exit 1 → null; a run past the 3 s timeout → null", async () => {
    let d = withFake(`echo "$@"`);
    try { expect(await runTailscale(["whois", "--json", PHONE])).toBe(`whois --json ${PHONE}\n`); } finally { restore(d); }
    d = withFake(`echo '{}'; exit 1`);
    try { expect(await runTailscale(["status", "--json"])).toBeNull(); } finally { restore(d); }
    // Not exec: the sleep outlives the killed shell and holds stdout open; the answer must not wait for it.
    d = withFake(`sleep 10`);
    const t = Date.now();
    try {
      expect(await runTailscale(["status", "--json"])).toBeNull();
      expect(Date.now() - t).toBeLessThan(6000);
    } finally { restore(d); }
  }, 15000);
});

describe("parseAddr", () => {
  test("unmaps IPv4-mapped IPv6 and compares on parsed addresses", () => {
    expect(formatAddr(parseAddr("::ffff:198.51.100.20")!)).toBe("198.51.100.20");
    expect(formatAddr(parseAddr("::ffff:c633:6414")!)).toBe("198.51.100.20");
    expect(formatAddr(parseAddr("2001:DB8:5E::10")!)).toBe("2001:db8:5e:0:0:0:0:10");
    expect(parseAddr("::")).toEqual({ v: 6, bytes: Array(16).fill(0) });
    expect(parseAddr("256.1.1.1")).toBeNull();
    expect(parseAddr("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(parseAddr(42)).toBeNull();
  });
});
