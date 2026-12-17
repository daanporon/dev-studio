// ds asked — the operator's questions to squad members and their answers (agent-question-inbox U1), latest activity
// first. Reads only: it never marks an answer seen (the board does, as its page loads).
import { open } from "../loop/core/store.ts";
import { parse, print } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { askedList, type AskState } from "../loop/messages/asked.ts";

export const help = "[--squad <slug>] [--project <label>] [--status all|waiting|new|answered|cleared] [--before <activity:id>] [--json] — the questions you asked and their answers (cleared cards only with --status cleared)";
export async function run(args: string[]): Promise<number> {
  const usage = (why: string) => { console.error(`ds asked: ${why}\nusage: ds asked ${help}`); return 2; };
  let p: ReturnType<typeof parse>;
  try { p = parse(args, ["squad", "project", "status", "before"], ["json"]); } catch (e) { return usage((e as Error).message); }
  if (p.pos.length) return usage("takes no arguments, only options");
  const s = open();
  try {
    const r = askedList(s, { ...(p.opt.project ? { project: dsLabel(p.opt.project) } : {}), ...(p.opt.squad ? { squad: p.opt.squad } : {}),
      state: (p.opt.status ?? "all") as AskState, before: p.opt.before });
    if ("error" in r) return usage(r.error.replace(/^state /, "--status "));
    if (p.flag.has("json")) { print(r); return 0; }
    if (!r.asked.length) console.log("no questions asked");
    for (const q of r.asked) {
      console.log(`#${q.id} [${q.state}] ${q.project}/${q.squad === "_studio" ? "Studio" : `${q.squad}/${q.to}`} — ${q.subject}`);
      const show = (as: typeof q.answers) => { for (const a of as) { console.log(`  answer #${a.id}`); console.log(a.body.replace(/^/gm, "    ")); } };
      show(q.answers);
      for (const f of q.follow_ups) { console.log(`  follow-up #${f.id} [${f.state}] — ${f.text.split("\n")[0]}`); show(f.answers); }
    }
    if (r.older) console.log(`older: --before ${r.older}`);
    return 0;
  } finally { s.close(); }
}
