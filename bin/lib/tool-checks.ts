// tool-checks.ts — the tools and backends a host must have, shared by the install's preflight, `ds doctor`
// and `ds join` (lib/host-checks.ts re-exports them). Kept apart so the install loads none of the loop.
import { BACKENDS } from "../backend/registry.ts";
import { HERDR_VERSION, herdrPinnedBin } from "../backend/herdr-bin.ts";
import type { Deps } from "./host-checks.ts";

export type Status = "pass" | "warn" | "fail";
/** `project`: main's `studio` lines name the project they are about (fulfil/doctor.ts studioChecks); no other line has one. */
export type Check = { check: string; status: Status; detail: string; fix: string; project?: string };

export const row = (check: string, status: Status, detail: string, fix = ""): Check => ({ check, status, detail, fix });

/** The host's required tools, one line per missing one: the doctor's list, and what the install and join check
 *  before they write anything, so all three print the same fix text. */
export function toolsCheck(d: Pick<Deps, "which" | "herdr">, o: { side: boolean; agents?: string[]; bun?: boolean }): Check[] {
  const need: [string, string][] = [["git", "install git (https://git-scm.com/downloads)"], ["jq", "install jq (https://jqlang.github.io/jq/download/)"]];
  if (o.bun !== false) need.push(["bun", "install bun (https://bun.sh)"]);
  for (const a of o.agents ?? []) {
    if (a === "claude") need.push(["claude", "install Claude Code and run `claude login`"]);
    else if (a === "codex") need.push(["codex", "install the Codex CLI and run `codex login`"]);
    else if (a === "muse") need.push(["muse", "install Muse and log in"]);
  }
  need.push(["crontab", "install cron: the required loop watchdog runs from it"]);
  const lacks = need.filter(([t]) => !d.which(t));
  const out = lacks.map(([t, fix]) => row("tools", "fail", `${t} is not on the loop's PATH`, fix));
  if (o.side && !d.which("tmux") && !d.herdr()) out.push(row("tools", "fail", "tmux (or herdr) is not on the loop's PATH", "install tmux (or herdr): a side host's agents run in it"));
  return out.length ? out : [row("tools", "pass", `${need.map(([t]) => t).join(" ")} found`)];
}

/** herdr must be the pinned release (its protocol is the one the adapter speaks). Another version fails; one named by
 *  DS_HERDR_BIN only warns, being a deliberate override. */
async function herdrCheck(d: Pick<Deps, "herdr" | "run" | "env">): Promise<Check> {
  const bin = d.herdr();
  if (!bin) return row("backend", "fail", "herdr is not on the loop's PATH", BACKENDS.herdr.install!);
  if (bin === herdrPinnedBin(d.env)) return row("backend", "pass", `herdr ${HERDR_VERSION} (the pinned release)`);
  const r = await d.run([bin, "--version"], { env: d.env });
  const version = r.rc === 0 ? /^herdr (\S+)/m.exec(r.out)?.[1] : undefined;
  if (version === HERDR_VERSION) return row("backend", "pass", `herdr ${version} at ${bin}`);
  const detail = `herdr ${version ?? "(unknown version)"} at ${bin}, dev-studio needs ${HERDR_VERSION}`;
  return d.env.DS_HERDR_BIN
    ? row("backend", "warn", `${detail} (named by DS_HERDR_BIN)`, `unset DS_HERDR_BIN, or point it at herdr ${HERDR_VERSION}`)
    : row("backend", "fail", detail, BACKENDS.herdr.install!);
}

/** Each backend a project here uses: Orca answers, tmux is on PATH, or herdr is the pinned release. */
export async function backendChecks(d: Pick<Deps, "which" | "herdr" | "run" | "env">, backends: string[]): Promise<Check[]> {
  const out: Check[] = [];
  for (const b of backends) {
    if (b === "orca") {
      if (!d.which("orca")) { out.push(row("backend", "fail", "orca is not on the loop's PATH", "install Orca and start it")); continue; }
      const r = await d.run(["orca", "status"], { env: d.env });
      out.push(r.rc === 0 ? row("backend", "pass", "orca answers") : row("backend", "fail", r.rc === null ? "orca gave no answer in time" : `orca status failed (exit ${r.rc})`, "start Orca (the app or its server) on this host"));
    } else if (b === "tmux") {
      out.push(d.which("tmux") ? row("backend", "pass", "tmux found") : row("backend", "fail", "tmux is not on the loop's PATH", "install tmux"));
    } else if (b === "herdr") {
      out.push(await herdrCheck(d));
    }
  }
  return out.length ? out : [row("backend", "pass", "no backend to check")];
}
