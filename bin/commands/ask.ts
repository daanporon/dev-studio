// ds ask — the operator asks a running squad member a question (agent-question-inbox U1). The question is a loop.db
// message row the member sees in its inbox and answers with `ds msg reply <id>`; read the answer with `ds asked`.
import { open } from "../loop/core/store.ts";
import { parse, print } from "../loop/core/cli.ts";
import { dsLabel } from "../lib/shared";
import { askQuestion, askTarget, askText, followUpThread } from "../loop/messages/asked.ts";
import { roleName, senderAt } from "../loop/messages/messages.ts";
import { toplevel } from "../loop/squad/exposed.ts";
import { STUDIO_SQUAD } from "../loop/squad/studio.ts";

export const help = "<squad> <role[-suffix]> <text> [--project <label>] | --follow-up <answer id> <text> — the operator asks a running squad member a question, (`_studio studio` is the project's Studio), or follows up on its answer (the id `ds asked` prints); the answer is its `ds msg reply`, read with `ds asked`";
export async function run(args: string[]): Promise<number> {
  const usage = (why: string) => { console.error(`ds ask: ${why}\nusage: ds ask ${help}`); return 2; };
  let p: ReturnType<typeof parse>;
  try { p = parse(args, ["project", "follow-up"]); } catch (e) { return usage((e as Error).message); }
  const fu = p.opt["follow-up"];
  if (fu !== undefined && (p.opt.project || p.pos.length !== 1)) return usage("--follow-up takes only <text>: the thread names the member");
  if (fu === undefined && p.pos.length !== 3) return usage("need <squad> <role[-suffix]> <text>");
  const [squad, want, raw] = fu !== undefined ? ["", "", p.pos[0]] : p.pos;
  const t = askText(raw);
  if ("error" in t) return usage(t.error);
  const s = open();
  try {
    // The row is recorded as from the operator, so a squad role must not write one. The Studio and the operator's shell may.
    const who = senderAt(s, toplevel());
    if (who.squad && who.role !== "studio") {
      const hint = who.role === "lead" ? "Ping the operator with ~/.dev-studio/bin/role/ask-operator.sh" : `Ask your Lead with ~/.dev-studio/bin/role/orch.sh ask ${s.get("squads", { project: who.project!, topic: who.squad })?.run_id || who.squad} "<question>"`;
      console.error(`ds ask: you are ${who.project}/${who.squad}/${roleName(who.role, who.suffix)} — ds ask is the operator's command and records the question as theirs. ${hint}, or message a member with ds msg send.`);
      return 2;
    }
    if (fu !== undefined) {
      if (!/^[1-9][0-9]*$/.test(fu)) return usage("--follow-up is the id of the answer you follow up on (`ds asked` prints it)");
      const th = followUpThread(s, Number(fu));
      if ("error" in th) return usage(th.error);
      const m = askQuestion(s, { to: th.to, text: t.text, via: "ds", followUp: th });
      print({ id: m.id, to: `${th.to.project}/${th.to.squad}/${th.to.suffix ? `${th.to.role}-${th.to.suffix}` : th.to.role}`, follow_up: Number(fu) });
      return 0;
    }
    let project = p.opt.project ? dsLabel(p.opt.project) : "";
    if (!project) {
      const ps = s.db.query(squad === STUDIO_SQUAD ? "SELECT label AS project FROM projects WHERE COALESCE(studio_wt, '') != '' AND ? != ''"
        : "SELECT DISTINCT project FROM squads WHERE topic = ?").all(squad) as { project: string }[];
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
