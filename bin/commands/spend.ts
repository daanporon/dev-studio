// ds spend — a squad's Thinker rules on a unit that spends a lot (squad/spend-rulings.ts). Who you are is read from
// your session only (thinkerAt): there is no --as.
import { open } from "../loop/core/store.ts";
import { parse } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { toplevel } from "../loop/squad/exposed.ts";
import { rule, RULINGS, type Ruling } from "../loop/squad/spend-rulings.ts";
import { mega } from "../loop/squad/unit-spend.ts";

export const help = `rule <unit> keep|pause|operator "<why>" [--recommend keep|pause] [--project <label>] — a squad Thinker's ruling on a unit that spends a lot`;

const USAGE = `usage: ds spend ${help}`;

export async function run(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return args.length ? 0 : 2; }
  const usage = (why: string) => { console.error(`ds spend: ${why}\n${USAGE}`); return 2; };
  const refuse = (why: string) => { console.error(`ds spend: ${why}`); return 1; };
  const [sub, ...rest] = args;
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
