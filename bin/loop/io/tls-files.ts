// tls-files.ts — the web board's certificate files (browser-action-notifications U2, board_https). Everything
// lives in <state root>/loop/tls/ (state/* is git-ignored; the folder is mode 700, the key 600):
//   board.crt, board.key  this machine's certificate for its MagicDNS name, from `tailscale cert`
//                         (fulfil/board-tls.ts writes them; the key is never read here, only its path passed on)
//   fetch.json            the last fetch: {at, ok, error, alerted}: when it ran, whether it worked, why not,
//                         and the project whose Studio holds the failure card
//   applied.json          the TLS the boards were last (re)started for: {key, name}; key "off" = plain HTTP
// No loop.db and no store here, so bin/commands/board-ts.ts can read the address it prints.
import { X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const tlsDir = (root: string) => join(root, "loop", "tls");
export const certPath = (root: string) => join(tlsDir(root), "board.crt");
export const keyPath = (root: string) => join(tlsDir(root), "board.key");

export type CertInfo = { fp: string; validTo: number };
let cache: { path: string; mtime: number; size: number; info: CertInfo | null } | null = null;

/** The certificate in state/loop/tls/ when it names `name` and has not expired, with its fingerprint and end
 *  (epoch seconds); null when it is missing, unreadable, for another name, expired, or its key is gone. */
export function certInfo(root: string, name: string, at: number): CertInfo | null {
  if (!name) return null;
  const f = certPath(root);
  const st = statSync(f, { throwIfNoEntry: false });
  if (!st || !statSync(keyPath(root), { throwIfNoEntry: false })) return null;
  if (!cache || cache.path !== f || cache.mtime !== st.mtimeMs || cache.size !== st.size) {
    let info: CertInfo | null = null;
    try {
      const pem = readFileSync(f);
      const c = new X509Certificate(pem);
      const names = String(c.subjectAltName ?? "").split(/,\s*/).map((s) => s.replace(/^DNS:/, "").toLowerCase());
      info = names.includes(name.toLowerCase()) ? { fp: Bun.hash(pem).toString(36), validTo: Math.floor(Date.parse(c.validTo) / 1000) } : null;
    } catch { info = null; }
    cache = { path: f, mtime: st.mtimeMs, size: st.size, info };
  }
  const i = cache.info;
  return i && i.validTo > at && i.fp ? i : null;
}

function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return null; }
}

export type Fetch = { at: number; ok: boolean; error?: string | null; alerted?: string | null };
export const fetchPath = (root: string) => join(tlsDir(root), "fetch.json");
export const lastFetch = (root: string): Fetch | null => readJson<Fetch>(fetchPath(root));

export type Applied = { key: string; name?: string };
export const appliedPath = (root: string) => join(tlsDir(root), "applied.json");
/** What the boards were last (re)started for; "off" when nothing was recorded yet. */
export const applied = (root: string): Applied => readJson<Applied>(appliedPath(root)) ?? { key: "off" };
/** The board's tailnet address while TLS is on: https://<MagicDNS name>:<port>/, else null. */
export function httpsUrl(root: string, port: number | string): string | null {
  const a = applied(root);
  return a.key !== "off" && a.name ? `https://${a.name}:${port}/` : null;
}
