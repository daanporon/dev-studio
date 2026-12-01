// tailnet.ts — this host's tailnet IP and MagicDNS name, each looked up once per loop process
// (tailscale may be absent: then both are ""). The board fulfiller binds and names the board with them
// (fulfil/board.ts); the exposed probe tries a loopback URL on the IP (observers/exposed.ts).
let ip: string | null = null;
let dns: string | null = null;

// Resolved on the PATH as it is now (Bun.spawn alone looks a bare name up on the PATH the process started with).
export const tailscaleBin = (): string | null => Bun.which("tailscale", { PATH: process.env.PATH ?? "" });

export function tailnetIp(): string {
  if (ip !== null) return ip;
  ip = "";
  const ts = tailscaleBin();
  if (!ts) return ip;
  try { ip = Bun.spawnSync([ts, "ip", "-4"], { timeout: 3000 }).stdout.toString().split("\n")[0].trim(); } catch { /* none */ }
  return ip;
}

export function tailnetDns(): string {
  if (dns !== null) return dns;
  dns = "";
  const ts = tailscaleBin();
  if (!ts) return dns;
  try { dns = String(JSON.parse(Bun.spawnSync([ts, "status", "--json"], { timeout: 3000 }).stdout.toString())?.Self?.DNSName ?? "").replace(/\.$/, ""); } catch { /* none */ }
  return dns;
}

export function tailscale(): { ip: string; dns: string } {
  return { ip: tailnetIp(), dns: tailnetDns() };
}

// Tests: look both up again (a fake tailscale on PATH).
export function forgetTailnet(): void { ip = null; dns = null; }
