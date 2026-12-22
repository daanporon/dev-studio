// ds proposal — one proposed squad's full brief (proposal-discuss U4): what the Studio reads when the operator
// presses Discuss on its card. Read-only: it opens loop.db read-only and starts, dismisses and changes nothing.
// `<topic>` is the proposing squad, `-` a project-level proposal (Linear, Watched folders, MCP, another project's squad).
import { openReadOnly } from "../loop/core/store.ts";
import { parse } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { proposalOf } from "../loop/squad/proposals.ts";
import { proposerLabel } from "../loop/squad/project-proposals.ts";
import { openProposal } from "../board/needs-rules.ts";

export const help = `show <project> <topic|-> <id> — a proposed squad's proposer, status and full brief (read-only; "-": a project-level proposal)`;

const USAGE = `usage: ds proposal ${help}`;
// A brief can quote a ticket: no control character reaches the terminal (line breaks and tabs stay).
const printable = (v: unknown) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "");

export async function run(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return args.length ? 0 : 2; }
  const usage = (why: string) => { console.error(`ds proposal: ${why}\n${USAGE}`); return 2; };
  const [sub, ...rest] = args;
  if (sub !== "show") return usage(`no subcommand '${sub}'`);
  let pos: string[];
  try { pos = parse(rest, [], []).pos; } catch (e) { return usage((e as Error).message); }
  if (pos.length !== 3) return usage("show <project> <topic|-> <id>");
  const [label, topicArg, id] = pos, project = dsLabel(label), topic = topicArg === "-" ? "" : topicArg;
  const s = openReadOnly();
  try {
    const p = proposalOf(s, project, topic, id)?.proposal;
    if (!p) { console.error(`ds proposal: no proposal ${id} ${topic ? `of squad ${project}/${topic}` : `on project ${project}`}`); return 1; }
    const type = p.type || "feature", status = p.status || "proposed";
    const lines = [
      ...(openProposal(p) ? [] : [`This proposal is ${status}${status === "spawned" && p.spawned_as ? ` as ${p.spawned_as}` : ""}: its card is gone.`]),
      `proposal: ${id}`,
      `slug: ${p.topic || "(no name)"}`,
      `proposed by: ${topic ? `${project}/${topic} ${p.from || ""}`.trim() : proposerLabel(String(p.from))}`,
      `status: ${status}`,
      `type: ${type}`,
      ...(type === "testing" ? [] : [`start: ${p.start || "auto"}`]),
      `autonomy: ${p.autonomy || "checkpoints"}`,
      ...(p.repo && p.repo !== "-" ? [`repo: ${p.repo}`] : []),
      ...(p.why ? [`why ${status}: ${p.why}`] : []),
      "",
      "brief:",
      String(p.framing ?? ""),
    ];
    console.log(printable(lines.join("\n")));
    return 0;
  } finally { s.close(); }
}
