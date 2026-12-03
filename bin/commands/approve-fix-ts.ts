// ds approve-fix-ts — start the squad a proposal asks for, from a terminal (U263): what bin/commands/approve-fix.sh runs.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dsLabel, readJson, run as runCmd, stateRoot, writeErr, writeOut } from "../lib/shared";
import { inherit } from "../lib/upkeep";
import { jqOr, jqRaw, readFields, tsvCell } from "../lib/operator";

export const help = `<project> <topic> <proposal-id> [--autonomy checkpoints|lfg] — start the squad a proposal asks for (approve-fix.sh)`;

const USAGE = "usage: approve-fix.sh <project> <topic> <proposal-id> [--autonomy checkpoints|lfg]\n";

export async function run(argv: string[]): Promise<number> {
  let autonomy: string | undefined, project = "", topic = "", pid = "";
  for (let i = 0; i < argv.length;) {
    const a = argv[i];
    if (a === "--autonomy") { if (i + 1 >= argv.length) { writeErr("approve-fix.sh: $2: unbound variable\n"); return 1; } autonomy = argv[i + 1]; i += 2; continue; }
    if (project === "") project = a; else if (topic === "") topic = a; else if (pid === "") pid = a;
    else { writeErr(`approve-fix: unexpected arg '${a}'\n`); return 2; }
    i++;
  }
  if (project === "" || topic === "" || pid === "") { writeErr(USAGE); return 2; }

  const label = dsLabel(project);
  const state = join(stateRoot(), label, "squads", `${topic}.json`);
  if (!existsSync(state)) { writeErr(`approve-fix: no squad '${topic}' for '${label}' (${state})\n`); return 1; }

  // The squad doc lives in loop.db: read it through squad-state.sh, so a drifted JSON file does not hide a proposal.
  const ss = join(ROOT, "bin", "role", "squad-state.sh");
  const got = await runCmd([ss, state, "get"]);
  let d: any = null;
  try { d = got.rc === 0 ? JSON.parse(got.out) : readJson(state); } catch { d = readJson(state); }
  const matches: any[] = Array.isArray(d?.proposed_squads) ? d.proposed_squads.filter((p: any) => p !== null && typeof p === "object" && p.id === pid) : [];
  const first = matches[0];
  const [pTopic, pRepo, pStatus] = first ? readFields([first.topic, first.repo, first.status].map(tsvCell).join("\t"), 3) : ["", "", ""];
  if (!pTopic) { writeErr(`approve-fix: no proposal '${pid}' in squad '${topic}' (see /ds-board or the state file)\n`); return 1; }
  if (pStatus === "spawned") { writeErr(`approve-fix: proposal '${pid}' already spawned — nothing to do\n`); return 0; }
  const pFraming = matches.map((p) => jqRaw(jqOr(p.framing))).join("\n");
  const pHost = jqRaw(jqOr(d?.host));
  // Optional since squad-proposal-handoff U1: an older proposal names none of these.
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const type = str(first.type) || "feature", start = str(first.start), answers = str(first.answers);

  writeErr(`approve-fix: spawning ${type} squad '${pTopic}' (repo=${pRepo}) from proposal '${pid}'…\n`);
  const sp = ["--repo", pRepo, "--topic", pTopic, "--type", type, "--autonomy", autonomy ?? (str(first.autonomy) || "checkpoints"), "--framing", pFraming];
  if (start !== "") sp.push("--start", start);
  if (pHost !== "") sp.push("--host", pHost);
  const rc = await inherit([process.env.DS_SPAWN || join(ROOT, "bin", "commands", "spawn-squad.sh"), ...sp]);
  if (rc !== 0) { writeErr(`approve-fix: spawn-squad failed for '${pTopic}' (see above) — proposal left as-is for retry\n`); return 1; }

  // The squad is started: nothing below fails the command, but a write that did not land is said.
  const write = async (args: string[]) => {
    const r = await runCmd([ss, state, ...args]);
    if (r.rc !== 0) writeErr(`approve-fix: squad '${pTopic}' started, but '${args.slice(0, 2).join(" ")}' failed: ${r.err.trim()}\n`);
  };
  await write(["set-proposal-status", pid, "spawned", "--spawned-as", pTopic]);
  for (const q of new Set([pid, ...(answers ? [answers] : [])])) await write(["resolve-question", q, "--answer", `started squad ${pTopic}`]);

  // The proposing squad's Lead hears it once; no live Lead means no message (the start still stands).
  const send = process.env.DS_SEND_ROLE || join(ROOT, "bin", "role", "send-role.sh");
  const sent = await runCmd([send, topic, "lead", `proposal ${pid} started`, `proposal ${pid} started as ${pTopic}`, "--project", label]);
  if (sent.rc !== 0) writeErr(`approve-fix: no live Lead for '${topic}' to tell (the start stands)\n`);
  writeOut(`approve-fix: ${type} squad '${pTopic}' spawned; proposal '${pid}' marked spawned in '${topic}'.\n`);
  return 0;
}
