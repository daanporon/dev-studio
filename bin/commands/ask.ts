// ds ask — the operator asks a running squad member a question (agent-question-inbox U1). The question is a loop.db
// message row the member sees in its inbox and answers with `ds msg reply <id>`; read the answer with `ds asked`.
import { open } from "../loop/core/store.ts";
import { parse, print } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { askQuestion, askTarget, askText } from "../loop/messages/asked.ts";

export const help = "<squad> <role[-suffix]> <text> [--project <label>] — ask a running squad member a question; the answer is its `ds msg reply`, read with `ds asked`";
export async function run(args: string[]): Promise<number> {
  const usage = (why: string) => { console.error(`ds ask: ${why}\nusage: ds ask ${help}`); return 2; };
  let p: ReturnType<typeof parse>;
  try { p = parse(args, ["project"]); } catch (e) { return usage((e as Error).message); }
  if (p.pos.length !== 3) return usage("need <squad> <role[-suffix]> <text>");
  const [squad, want, raw] = p.pos;
  const t = askText(raw);
  if ("error" in t) return usage(t.error);
  const s = open();
  try {
    let project = p.opt.project ? dsLabel(p.opt.project) : "";
    if (!project) {
      const ps = s.db.query("SELECT DISTINCT project FROM squads WHERE topic = ?").all(squad) as { project: string }[];
      if (ps.length !== 1) return usage("can't tell the project — pass --project <label>");
      project = ps[0].project;
    }
    const to = askTarget(s, project, squad, want);
    if ("error" in to) return usage(to.error);
    const m = askQuestion(s, { to: to.to, text: t.text, via: "ds" });
    print({ id: m.id, to: `${project}/${squad}/${want}` });
    return 0;
  } finally { s.close(); }
}
