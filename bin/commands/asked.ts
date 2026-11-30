// ds asked — the operator's questions to squad members and their answers (agent-question-inbox U1), latest activity
// first. Reads only: it never marks an answer seen (the board does, as its page loads).
import { open } from "../loop/core/store.ts";
import { parse, print } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { askedList, type AskState } from "../loop/messages/asked.ts";

export const help = "[--squad <slug>] [--project <label>] [--state all|waiting|new|answered] [--before <activity:id>] [--json] — the questions you asked and their answers";
export async function run(args: string[]): Promise<number> {
  const usage = (why: string) => { console.error(`ds asked: ${why}\nusage: ds asked ${help}`); return 2; };
  let p: ReturnType<typeof parse>;
  try { p = parse(args, ["squad", "project", "state", "before"], ["json"]); } catch (e) { return usage((e as Error).message); }
  if (p.pos.length) return usage("takes no arguments, only options");
  const s = open();
  try {
    const r = askedList(s, { ...(p.opt.project ? { project: dsLabel(p.opt.project) } : {}), ...(p.opt.squad ? { squad: p.opt.squad } : {}),
      state: (p.opt.state ?? "all") as AskState, before: p.opt.before });
    if ("error" in r) return usage(r.error);
    if (p.flag.has("json")) { print(r); return 0; }
    if (!r.asked.length) console.log("no questions asked");
    for (const q of r.asked) {
      console.log(`#${q.id} [${q.state}] ${q.project}/${q.squad}/${q.to} — ${q.subject}`);
      for (const a of q.answers) console.log(a.body.replace(/^/gm, "    "));
    }
    if (r.older) console.log(`older: --before ${r.older}`);
    return 0;
  } finally { s.close(); }
}
