// attach-line.ts — the command a person runs to reach an agent on a backend that has no `focus` or
// `terminal-switch` verb (orca-backend-alternatives U58): `ds team --switch` prints it for a member off Orca.
import { HERDR_VERSION, herdrBin } from "../backend/herdr-bin.ts";
import { hostname } from "node:os";
import { herdrPlace } from "../backend/herdr.ts";

/** The project's `herdr_sound` limit (bin/lib/herdr-sound.ts): off adds HERDR_DISABLE_SOUND=1 to the herdr attach lines. */
export type HerdrSound = "on" | "off";
/** How to reach terminal `id` (a backend's handle; "" when no live one is seen) of a member of `project` that runs
 *  in folder `path` on `backend`. */
export function attachLine(backend: string, project: string, root: string, id: string, path: string, sound: HerdrSound = "on"): string {
  if (backend === "tmux") {
    const sock = `tmux -L ds-${project.replace(/[^A-Za-z0-9_.-]/g, "-")}`;
    return id ? `${sock} attach -t ${id} \\; select-window -t ${id} \\; select-pane -t ${id}` : `${sock} attach`;
  }
  if (backend === "herdr") return herdrAttach(project, root, hostname(), sound) + (id ? `\n  (terminal ${id})` : "");
  if (backend === "orca-lite") return `open ${path} in the Orca UI${id ? ` (terminal ${id})` : ""}`;
  return `attach to ${path}${id ? ` (terminal ${id})` : ""} on ${backend}`;
}

/** How to reach project `project`'s herdr server (U33): on this host by its session name, which the loop links to the
 *  server's sockets (linkHerdrSession), and from another machine with `herdr --remote` over ssh. The remote side
 *  runs the pinned binary on this host (HERDR_REMOTE_BINARY), not whatever `herdr` its PATH holds, and the
 *  local herdr must speak the same protocol (the pinned release). */
export function herdrAttach(project: string, root: string, host = hostname(), sound: HerdrSound = "on"): string {
  const { session } = herdrPlace(root, project), bin = herdrBin() ?? "herdr";
  // herdr_sound off: the client starts with HERDR_DISABLE_SOUND=1, which keeps it from playing any sound (checked against herdr 0.9.5).
  const quiet = sound === "off" ? "HERDR_DISABLE_SOUND=1 " : "";
  return `on this host:  ${quiet}${bin} --session ${session}\n  from another machine (herdr ${HERDR_VERSION} there too):  ${quiet}HERDR_REMOTE_BINARY=${bin} herdr --remote <you>@${host} --session ${session}\n  (leave with Ctrl+Q, not Ctrl+C: keys go to the agent; if herdr offers to restart the server, answer No: it would stop every agent)`;
}
