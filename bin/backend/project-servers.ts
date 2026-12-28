// project-servers.ts — a project's own terminal servers (herdr, tmux): what each can see of the login keychain on a
// Mac (lib/mac-session.ts), and the shell line that stops it. Orca is a desktop app with its own session: no server here.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { recordedServer, type Seen } from "../lib/mac-session.ts";
import { herdrBin } from "./herdr-bin.ts";
import { herdrAbsent, herdrPlace } from "./herdr.ts";
import { serverAlive } from "./server-unit.ts";
import { tmuxPlace } from "./tmux.ts";

export const SERVER_BACKENDS = ["herdr", "tmux"] as const;
export type ServerBackend = (typeof SERVER_BACKENDS)[number];
export const hasServer = (backend: string): backend is ServerBackend => (SERVER_BACKENDS as readonly string[]).includes(backend);

const logOf = (root: string, project: string, backend: ServerBackend): string =>
  backend === "tmux" ? tmuxPlace(root, project).log : join(herdrPlace(root, project).dir, "server.log");

/** The running server's recorded answer; null when it has no record. */
export const serverRecord = (root: string, project: string, backend: ServerBackend): Seen | null =>
  recordedServer(logOf(root, project, backend), serverAlive);

/** `serverRecord`, and for a server without a record whether one answers: null = none runs. */
export async function serverSeen(root: string, project: string, backend: ServerBackend, tmuxUp: (socket: string) => Promise<boolean>): Promise<Seen | null> {
  const seen = serverRecord(root, project, backend);
  if (seen) return seen;
  if (backend === "tmux") return (await tmuxUp(tmuxPlace(root, project).socket)) ? "unknown" : null;
  const { socket } = herdrPlace(root, project);
  return existsSync(socket) && !(await herdrAbsent(socket)) ? "unknown" : null;
}

export const serverStop = (root: string, project: string, backend: ServerBackend, herdr: string | null = herdrBin()): string =>
  backend === "tmux" ? `tmux -L ${tmuxPlace(root, project).socket} kill-server`
    : `HERDR_SOCKET_PATH='${herdrPlace(root, project).socket}' '${herdr ?? "herdr"}' server stop`;
