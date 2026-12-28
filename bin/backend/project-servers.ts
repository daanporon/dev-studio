// project-servers.ts — a project's own terminal servers (herdr, tmux): what each can see of the login keychain on a
// Mac (lib/mac-session.ts), the agents in it, and its stop. Orca is a desktop app with its own session: no server here.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { recordedServer, type Seen } from "../lib/mac-session.ts";
import type { Terminal } from "./contract.ts";
import { herdrAbsent, herdrPlace, projectHerdr, stopHerdr } from "./herdr.ts";
import { serverAlive } from "./server-unit.ts";
import { projectTmux, tmuxPlace } from "./tmux.ts";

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
  return (await herdrAbsent(herdrPlace(root, project).socket)) ? null : "unknown";
}

export type ProjectServer = { project: string; backend: ServerBackend };

const tmuxAnswers = async (socket: string): Promise<boolean> => {
  try { return (await Bun.spawn(["tmux", "-L", socket, "list-sessions"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited) === 0; } catch { return false; }
};

/** The servers of these projects that run now. A tmux socket's name does not hold the state root, so a tmux server
 *  counts only when this root has its log: another root's project of the same name is not ours to stop. */
export async function runningServers(root: string, projects: string[]): Promise<ProjectServer[]> {
  const all = projects.flatMap((project) => SERVER_BACKENDS.map((backend) => ({ project, backend })))
    .filter((s) => s.backend !== "tmux" || existsSync(logOf(root, s.project, "tmux")));
  const up = await Promise.all(all.map((s) => serverSeen(root, s.project, s.backend, tmuxAnswers)));
  return all.filter((_, i) => up[i] !== null);
}

/** The terminals in a server; null when it does not say. */
export async function serverTerminals(root: string, { project, backend }: ProjectServer): Promise<Terminal[] | null> {
  try {
    const b = backend === "tmux" ? projectTmux(project, { stateRoot: root }) : projectHerdr(project, { stateRoot: root });
    const a = await b.call("terminal.list", {});
    return a.ok ? a.terminals : null;
  } catch { return null; }
}

/** Stop a project's server, whoever started it. True once none answers, so also for one that was gone already. */
export async function stopServerOf(root: string, { project, backend }: ProjectServer): Promise<boolean> {
  if (backend === "herdr") return stopHerdr(root, project);
  await projectTmux(project, { stateRoot: root }).killServer();
  const { socket } = tmuxPlace(root, project);
  for (let t = 0; t < 5000; t += 100) {
    if (!(await tmuxAnswers(socket))) return true;
    await Bun.sleep(100);
  }
  return false;
}
