// ds thread — the review threads a squad's Thinker settles (review-thread-gate-routing U2): rule on a routed
// thread, list the rounds. Who you are is read from your session only (thinkerAt): there is no --as.
import { open } from "../loop/core/store.ts";
import { parse, print } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { toplevel } from "../loop/squad/exposed.ts";
import { senderAt } from "../loop/messages/messages.ts";
import { rounds, rule, RULINGS, type Ruling } from "../loop/squad/thread-rulings.ts";

export const help = `rule <pr> <thread-id> agree|reject|operator "<why>" [--recommend agree|reject] | list [<pr>] [--json] [--project <label>] — a squad Thinker's rulings on answered review threads`;

const USAGE = `usage: ds thread ${help}`;
const prArg = (v: string | undefined): number | null => (/^#?\d+$/.test(v ?? "") ? Number(v!.replace("#", "")) : null);

export async function run(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return args.length ? 0 : 2; }
  const usage = (why: string) => { console.error(`ds thread: ${why}\n${USAGE}`); return 2; };
  const refuse = (why: string) => { console.error(`ds thread: ${why}`); return 1; };
  const [sub, ...rest] = args;
  let p: ReturnType<typeof parse>;
  try { p = parse(rest, sub === "rule" ? ["recommend", "project"] : ["project"], sub === "list" ? ["json"] : []); } catch (e) { return refuse((e as Error).message); }
  const { pos, opt, flag } = p;
  const project = opt.project ? dsLabel(opt.project) : null;
  if (sub === "rule") {
    if (pos.length !== 4) return usage(`rule <pr> <thread-id> agree|reject|operator "<why>"`);
    const [num, thread, ruling, why] = pos, pr = prArg(num);
    if (pr === null) return usage(`'${num}' is no PR number`);
    if (!(RULINGS as readonly string[]).includes(ruling)) return usage(`'${ruling}' is no ruling (one of ${RULINGS.join(", ")})`);
    const s = open();
    try {
      const out = rule(s, toplevel(), { pr, thread, ruling: ruling as Ruling, why, recommend: opt.recommend, project });
      if (!out.ok) return refuse(out.why);
      console.log(`ruled ${out.round.repo}#${pr} ${thread} (round ${out.round.round}): ${ruling}`);
      if (!out.journaled) console.error("ds thread: the ruling is stored, but its journal line could not be written");
      return 0;
    } finally { s.close(); }
  }
  if (sub !== "list") return usage(`no subcommand '${sub}'`);
  if (pos.length > 1) return usage("list [<pr>]");
  const pr = pos.length ? prArg(pos[0]) : null;
  if (pos.length && pr === null) return usage(`'${pos[0]}' is no PR number`);
  const s = open();
  try {
    const all = rounds(s, { project: project ?? senderAt(s, toplevel()).project, pr });
    if (flag.has("json")) { print(all); return 0; }
    if (!all.length) console.log("no thread rulings");
    for (const r of all) {
      const ruling = r.ruling ? ` ${r.ruling}${r.recommend ? ` (recommends ${r.recommend})` : ""} — ${r.why}` : "";
      console.log(`${r.repo}#${r.pr} ${r.thread} round ${r.round} [${r.state}${r.error ? `: ${r.error}` : ""}]${ruling}`);
    }
    return 0;
  } finally { s.close(); }
}
