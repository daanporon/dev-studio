// ds spend — a squad's Thinker rules on a unit that spends a lot, and resumes a Builder paused for spend (squad/spend-rulings.ts). Who you are is read from
// your session only (thinkerAt): there is no --as.
import { open } from "../loop/core/store.ts";
import { parse } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { toplevel } from "../loop/squad/exposed.ts";
import { resumeSpend, rule, RULINGS, type Ruling } from "../loop/squad/spend-rulings.ts";
import { mega } from "../loop/squad/unit-spend.ts";

const RULE = `rule <unit> keep|pause|operator "<why>" [--recommend keep|pause] [--project <label>]`, RESUME = `resume <unit> "<why>" [--project <label>]`;
export const help = `${RULE} | ${RESUME} — a squad Thinker rules on a unit that spends a lot, or resumes its Builder after a spend pause`;

const USAGE = `usage: ds spend ${RULE}\n       ds spend ${RESUME}`;

export async function run(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return args.length ? 0 : 2; }
  const usage = (why: string) => { console.error(`ds spend: ${why}\n${USAGE}`); return 2; };
  const refuse = (why: string) => { console.error(`ds spend: ${why}`); return 1; };
  const [sub, ...rest] = args;
  if (sub === "resume") return resumeCmd(rest, usage, refuse);
  if (sub !== "rule") return usage(`no subcommand '${sub}'`);
  let p: ReturnType<typeof parse>;
  try { p = parse(rest, ["recommend", "project"], []); } catch (e) { return refuse((e as Error).message); }
  if (p.pos.length !== 3) return usage(`rule <unit> keep|pause|operator "<why>"`);
  const [unit, ruling, why] = p.pos;
  if (!(RULINGS as readonly string[]).includes(ruling)) return usage(`'${ruling}' is no ruling (one of ${RULINGS.join(", ")})`);
  const s = open();
  try {
    const out = rule(s, toplevel(), { unit, ruling: ruling as Ruling, why, recommend: p.opt.recommend, project: p.opt.project ? dsLabel(p.opt.project) : null });
    if (!out.ok) return refuse(out.why);
    console.log(`ruled ${ruling} on ${out.unit} at ${mega(out.ruling.spent)}`);
    if (!out.journaled) console.error("ds spend: the ruling is stored, but its journal line could not be written");
    return 0;
  } finally { s.close(); }
}

function resumeCmd(rest: string[], usage: (why: string) => number, refuse: (why: string) => number): number {
  let p: ReturnType<typeof parse>;
  try { p = parse(rest, ["project"], []); } catch (e) { return refuse((e as Error).message); }
  if (p.pos.length !== 2) return usage(RESUME);
  const s = open();
  try {
    const out = resumeSpend(s, toplevel(), { unit: p.pos[0], why: p.pos[1], project: p.opt.project ? dsLabel(p.opt.project) : null });
    if (!out.ok) return refuse(out.why);
    console.log(`resumed the Builder of ${out.unit} at ${mega(out.spent)}`);
    if (!out.journaled) console.error("ds spend: the Builder is resumed, but the journal line could not be written");
    return 0;
  } finally { s.close(); }
}
