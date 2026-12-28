// ds fix-session — restart the loop and the terminal servers of this Mac from the desktop session, for agents that
// cannot reach the login keychain (lib/mac-session.ts). A person runs it in Terminal: only that is surely in the
// desktop session, and stopping a server stops every agent in it, so nothing runs this by itself.
//   ds fix-session [--yes]
//
// It lists the agents it will stop and asks (--yes: no question). Then, holding loop/ensure.lock so that cron cannot
// start a loop in between: stop the loop, stop this state root's herdr and tmux servers, start the loop. After that
// `ds up` for each project whose Studio ran in one; the loop starts the other agents again from their journals.
// Every server is restarted, also one recorded as seeing the keychain: an SSH session lists it while it is locked.
// Exit 0 done or not needed, 1 not finished (answered no, the lock stayed taken, or something did not stop or start),
// 2 refused (nothing was stopped).
import { basename, join } from "node:path";
import { hasServer, runningServers, serverTerminals, stopServerOf, type ProjectServer } from "../backend/project-servers.ts";
import { herdrPlace } from "../backend/herdr.ts";
import { tmuxPlace } from "../backend/tmux.ts";
import { onMac } from "../lib/account-kinds/claude.ts";
import { stateLabels } from "../lib/host-checks.ts";
import { cronLoopEnv, ensureLockFile, readSideConfig, takeEnsureLock } from "../lib/loop-unit.ts";
import { FIX_SESSION, inDesktopSession, loginKeychainSeen } from "../lib/mac-session.ts";
import { readJson, ROOT, run as runCommand, stateRoot, writeErr, writeOut } from "../lib/shared";
import { confirmed, dsBin, inherit } from "../lib/upkeep.ts";
import { whoAmI } from "../loop/core/whoami.ts";
import { STUDIO_SQUAD } from "../loop/squad/studio.ts";
import { loopControl, type LoopControl } from "./loop-ts.ts";

export const help = "[--yes] — on a Mac: restart the loop and the terminal servers from this Terminal, so the agents reach the login keychain; lists the agents it stops and asks first";

type Env = Record<string, string | undefined>;
export type Deps = {
  root: string; env: Env;
  out: (s: string) => unknown; err: (s: string) => unknown;
  loop: Pick<LoopControl, "pid" | "stop"> & { start: () => Promise<number> };
  running: () => Promise<ProjectServer[]>;
  agents: (s: ProjectServer) => Promise<string[] | null>;
  stop: (s: ProjectServer) => Promise<boolean>;
  up: (project: string) => Promise<number>;
  confirmed: () => boolean;
  lockWaitMs: number;
};

async function agentsIn(root: string, s: ProjectServer): Promise<string[] | null> {
  const terminals = await serverTerminals(root, s);
  return terminals && terminals.map((t) => (t.group === STUDIO_SQUAD ? "the Studio" : t.group ? `${t.label} (${t.group})` : t.label));
}

function realDeps(): Deps {
  const root = stateRoot(), loop = loopControl(root);
  return {
    root, env: process.env, out: writeOut, err: writeErr, confirmed, lockWaitMs: 30_000,
    loop: { ...loop, start: async () => loop.start(undefined, cronLoopEnv(ROOT, (await runCommand(["crontab", "-l"])).out, process.env)) },
    running: () => runningServers(root, stateLabels(root)), agents: (s) => agentsIn(root, s), stop: (s) => stopServerOf(root, s),
    up: (project) => inherit([dsBin(), "up", project, "--no-doctor"]),
  };
}

/** Why this shell must not do it, or null. */
function refusal(env: Env): string | null {
  const { member } = whoAmI(env);
  if (member) return `${member} is an agent: a person runs this in Terminal on the Mac's own desktop`;
  if (!inDesktopSession(env)) return "this shell is not in the Mac's desktop session (over SSH, for example): run it in Terminal on the Mac's own desktop";
  if (loginKeychainSeen(env) !== "yes") return "this Terminal cannot reach the login keychain itself (`security list-keychains` does not name it): open a new Terminal window on the Mac's own desktop and run it there";
  return null;
}

/** This shell runs in a terminal of server `s`: stopping it would end this command halfway. */
function inside(root: string, env: Env, { project, backend }: ProjectServer): boolean {
  if (backend === "herdr") return env.HERDR_SOCKET_PATH === herdrPlace(root, project).socket;
  return basename((env.TMUX ?? "").split(",")[0]) === tmuxPlace(root, project).socket;
}

/** The projects with a Studio on herdr or tmux, by their own record, so that a second run after a failure finds them
 *  too. A side host has none: its Studios are on main. */
function studios(root: string): string[] {
  if (readSideConfig(root)) return [];
  return stateLabels(root).filter((project) => {
    const doc = readJson(join(root, project, "dispatcher.json"));
    return Boolean(doc?.home_repo && doc?.studio_wt) && hasServer(String(doc.studio_backend ?? ""));
  });
}

/** The ensure lock, waiting for a cron run that holds it. */
async function lock(root: string, waitMs: number): Promise<(() => void) | undefined> {
  for (const until = Date.now() + waitMs; ;) {
    const release = takeEnsureLock(ensureLockFile(root));
    if (release || Date.now() >= until) return release;
    await Bun.sleep(200);
  }
}

export async function fixSession(argv: string[], d: Deps): Promise<number> {
  const say = (s: string) => d.out(`fix-session: ${s}\n`), warn = (s: string) => d.err(`fix-session: ${s}\n`);
  if (argv.some((a) => a !== "--yes")) { d.err(`usage: ds fix-session ${help}\n`); return 2; }
  if (!onMac(d.env)) { say("not needed here: only a Mac ties the agents' logins to its desktop session. Nothing was changed."); return 0; }
  const no = refusal(d.env);
  if (no) { warn(`refused, nothing was stopped: ${no}`); return 2; }
  const servers = await d.running(), own = servers.find((s) => inside(d.root, d.env, s));
  if (own) { warn(`refused, nothing was stopped: this shell runs inside the ${own.backend} server of ${own.project}, which it would stop: run it in a plain Terminal window`); return 2; }

  const listed = await Promise.all(servers.map(async (s) => {
    const agents = await d.agents(s);
    return `  ${s.project} (${s.backend}): ${agents ? agents.join(", ") || "no agents" : "its agents could not be listed"}\n`;
  }));
  const back = studios(d.root);
  say(servers.length ? "this stops the loop and every agent in these terminal servers, then starts them again from this Terminal:" : "no herdr or tmux server runs here: this restarts the loop from this Terminal.");
  d.out(listed.join(""));
  if (servers.length) say("the agents start again from their journals.");
  if (back.length) say(`it brings up the Studio of: ${back.join(", ")}`);
  if (!argv.includes("--yes") && !d.confirmed()) { warn("nothing was stopped."); return 1; }

  const release = await lock(d.root, d.lockWaitMs);
  if (!release) { warn("nothing was stopped: another `loop.sh --ensure` is still starting the loop. Try again in a minute."); return 1; }
  const stuck: ProjectServer[] = [];
  try {
    if ((await d.loop.stop()) !== 0 || d.loop.pid() !== undefined) { warn(`the loop did not stop, so the terminal servers were left alone. Run \`${FIX_SESSION}\` again.`); return 1; }
    // Listed again: until it stopped, the old loop could start a server while the question or the lock wait was open.
    for (const s of await d.running()) {
      if (!servers.some((x) => x.project === s.project && x.backend === s.backend)) say(`the loop started the ${s.backend} server of ${s.project} in the meantime`);
      const gone = await d.stop(s).catch(() => false);
      if (gone) say(`stopped the ${s.backend} server of ${s.project}`);
      else { stuck.push(s); warn(`the ${s.backend} server of ${s.project} did not stop: its agents still run outside this session.`); }
    }
    // Not `loop.sh --ensure` as the way back: cron's own ensure starts a loop outside this session within a minute.
    if ((await d.loop.start()) !== 0) { warn(`the loop did not come back. Its log is ${join(d.root, "loop.log")}. Run \`${FIX_SESSION}\` again in this Terminal.`); return 1; }
  } finally { release(); }

  const failed: string[] = [];
  for (const project of back.filter((p) => !stuck.some((s) => s.project === p))) if ((await d.up(project)) !== 0) failed.push(project);
  if (failed.length) warn(`the Studio did not come up of: ${failed.join(", ")}. Run \`ds up <project>\` for each in this Terminal.`);
  if (stuck.length) warn(`run \`${FIX_SESSION}\` again to stop what is left.`);
  if (failed.length || stuck.length) return 1;
  say("done. Check it with `ds doctor`.");
  return 0;
}

export const run = (argv: string[]): Promise<number> => fixSession(argv, realDeps());
