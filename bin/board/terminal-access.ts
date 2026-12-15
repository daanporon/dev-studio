// terminal-access.ts — the one check that decides who may open the web terminal (terminal plan KTD7; D3, P2, P3).
// `terminalAccess(peer)` takes the peer address of a connection to the board and answers allowed, with the
// device name for the event log, or refused with one fixed reason. It reads `tailscale status --json` and
// `tailscale whois --json <peer>` on every call, with no cache, so a device removed from the tailnet is refused
// on its next connect. It fails closed: a tailscale call that fails, times out or prints no JSON, and a field a
// step reads that is missing or not of its recorded type, refuses; nothing here can allow by default.
// Adding a login later adds one step to this function (and the request as its argument); its callers do not change.
import { tailscaleBin } from "../loop/io/tailnet.ts";

export const REFUSALS = ["no-tailscale", "local", "server-tagged", "unknown", "tagged", "shared", "other-user"] as const;
export type Refusal = (typeof REFUSALS)[number];
export type TerminalAccess =
  | { ok: true; device: string; peer: string }
  | { ok: false; reason: Refusal };

// Runs `tailscale <args>` and gives its stdout when it exited 0; null when there is no tailscale binary, it
// exited non-zero, or it ran past the timeout. Tests pass their own.
export type TailscaleRun = (args: string[]) => Promise<string | null>;

const TIMEOUT_MS = 3000;

export const runTailscale: TailscaleRun = async (args) => {
  const bin = tailscaleBin();
  if (!bin) return null;
  try {
    const p = Bun.spawn([bin, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: TIMEOUT_MS });
    // Read while it runs (a long status would fill the pipe), but decide on its exit: a child it left behind
    // can hold the pipe open past the timeout, and the answer must not wait for that.
    const out = new Response(p.stdout).text().catch(() => null);
    if ((await p.exited) !== 0 || p.signalCode !== null) return null;
    return await out;
  } catch {
    return null;
  }
};

const refuse = (reason: Refusal): TerminalAccess => ({ ok: false, reason });

// An address as 4 or 16 bytes. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, what a dual-stack listener
// reports for an IPv4 peer) comes back as its IPv4 address, so every comparison below is on parsed addresses.
type Addr = { v: 4 | 6; bytes: number[] };

function parseV4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

function parseV6(s: string): number[] | null {
  if (!/^[0-9a-fA-F:.]+$/.test(s)) return null;
  let tail: number[] = [];
  let head = s;
  const lastColon = s.lastIndexOf(":");
  if (s.includes(".")) {
    const v4 = parseV4(s.slice(lastColon + 1));
    if (!v4 || lastColon < 0) return null;
    tail = v4;
    head = s.slice(0, lastColon + 1) + "0:0"; // two placeholder groups, replaced by the IPv4 bytes below
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string): string[] | null => (h === "" ? [] : h.split(":"));
  const left = groups(halves[0]);
  const right = halves.length === 2 ? groups(halves[1]) : [];
  if (!left || !right) return null;
  const all = [...left, ...right];
  if (all.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  if (halves.length === 2 ? all.length > 7 : all.length !== 8) return null;
  const words = [...left.map((g) => parseInt(g, 16)), ...Array(8 - all.length).fill(0), ...right.map((g) => parseInt(g, 16))];
  const bytes = words.flatMap((w) => [w >> 8, w & 0xff]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

export function parseAddr(s: unknown): Addr | null {
  if (typeof s !== "string" || s.length === 0 || s.length > 64) return null;
  const v4 = parseV4(s);
  if (v4) return { v: 4, bytes: v4 };
  const v6 = parseV6(s);
  if (!v6) return null;
  const mapped = v6.slice(0, 10).every((b) => b === 0) && v6[10] === 0xff && v6[11] === 0xff;
  return mapped ? { v: 4, bytes: v6.slice(12) } : { v: 6, bytes: v6 };
}

export function formatAddr(a: Addr): string {
  if (a.v === 4) return a.bytes.join(".");
  const words: string[] = [];
  for (let i = 0; i < 16; i += 2) words.push(((a.bytes[i] << 8) | a.bytes[i + 1]).toString(16));
  return words.join(":");
}

const sameAddr = (a: Addr, b: Addr): boolean => a.v === b.v && a.bytes.every((x, i) => x === b.bytes[i]);
const isLoopback = (a: Addr): boolean =>
  a.v === 4 ? a.bytes[0] === 127 : a.bytes.slice(0, 15).every((b) => b === 0) && a.bytes[15] === 1;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// A user id as tailscale records it: a positive whole number. One past 2^53 cannot be compared after JSON.parse,
// so it reads as missing rather than risk two ids rounding to the same number.
const userId = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
// Tags: absent means none; present must be a list of strings. Anything else is `undefined` (unreadable).
function tags(o: Record<string, unknown>): string[] | undefined {
  if (!("Tags" in o)) return [];
  const t = o.Tags;
  return Array.isArray(t) && t.every((x) => typeof x === "string") ? t : undefined;
}
function json(out: string | null): unknown {
  if (out === null) return undefined;
  try { return JSON.parse(out); } catch { return undefined; }
}

function deviceName(node: Record<string, unknown>, peer: string): string {
  if (typeof node.ComputedName === "string" && node.ComputedName) return node.ComputedName;
  if (typeof node.Name === "string" && node.Name) return node.Name.split(".")[0];
  return peer;
}

export async function terminalAccess(peer: string, run: TailscaleRun = runTailscale): Promise<TerminalAccess> {
  // 1. Tailscale answers at all.
  const status = json(await run(["status", "--json"]));
  if (!isObj(status)) return refuse("no-tailscale");
  const self = status.Self;
  if (!isObj(self)) return refuse("unknown");

  // 2. P3: never loopback or the server's own tailnet address. Any process on this server (another unix user's
  // too) reaches the board from one of those, and from there tailscale cannot tell users apart.
  const addr = parseAddr(peer);
  if (!addr) return refuse("unknown");
  const own = self.TailscaleIPs;
  if (!Array.isArray(own) || own.length === 0) return refuse("unknown");
  const ownAddrs = own.map(parseAddr);
  if (ownAddrs.some((a) => a === null)) return refuse("unknown");
  if (isLoopback(addr) || ownAddrs.some((a) => sameAddr(a as Addr, addr))) return refuse("local");

  // 3-6. P2: only a device of the Tailscale login that owns this server. Dropping P2 replaces this whole block
  // with one step: `whois` exits 0 (the peer is a node of this tailnet), else `unknown` (docs/scripts.md).
  const serverTags = tags(self);
  if (serverTags === undefined) return refuse("unknown");
  if (serverTags.length > 0) return refuse("server-tagged");
  const owner = userId(self.UserID);
  if (owner === null) return refuse("unknown");
  const plain = formatAddr(addr);
  const who = json(await run(["whois", "--json", plain]));
  if (!isObj(who) || !isObj(who.Node) || !isObj(who.UserProfile)) return refuse("unknown");
  const node = who.Node;
  const nodeTags = tags(node);
  if (nodeTags === undefined) return refuse("unknown");
  if (nodeTags.length > 0) return refuse("tagged");
  if ("Sharer" in node) return refuse(userId(node.Sharer) === null ? "unknown" : "shared");
  const user = userId(who.UserProfile.ID);
  if (user === null) return refuse("unknown");
  if (user !== owner) return refuse("other-user");
  return { ok: true, device: deviceName(node, plain), peer: plain };
}
