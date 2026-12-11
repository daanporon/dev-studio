// ds review start — start a self-review round by hand (self-review plan U3). The operator's or the
// Studio's command, never a squad role's. A refusal (switch off, a round still undecided) prints at once
// and files nothing; else a `review-start` request that the loop fulfils (bin/loop/squad/self-review.ts).
//   ds review start <label> [--wait <s>]
// --wait polls until the request is done and exits 1 when it failed or did not finish in time.
//   ds review audited <label> --commit <sha> --findings <path> [--at <date>]
// A dev-studio round's Thinker records the audits it ran (bin/loop/squad/audit-record.ts): `ds review-input`
// compares the next round with this record.
import { dsLabel } from "../lib/shared";
import { now, open, openReadOnly, type Row } from "../loop/core/store.ts";
import { parse, print, seconds, shape, waitFor } from "../loop/core/cli.ts";
import { recordAudit } from "../loop/squad/audit-record.ts";
import { reviewAsk } from "../loop/squad/self-review.ts";

const START = "start <label> [--wait <s>]", AUDITED = "audited <label> --commit <sha> --findings <path> [--at <date>]";
export const help = `${START} — start a self-review round (the operator's or the Studio's; needs the project's self_review on) | audited <label> … — record the audits a dev-studio round ran`;

async function audited(args: string[]): Promise<number> {
  const usage = (why: string) => { console.error(`ds review audited: ${why}\nusage: ds review ${AUDITED}`); return 2; };
  const { pos, opt } = parse(args, ["commit", "findings", "at"]);
  if (pos.length !== 1) return usage("one <label>");
  if (!opt.commit || !opt.findings) return usage("--commit and --findings are needed");
  if (opt.at !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(opt.at) && !Number.isNaN(Date.parse(opt.at)))) return usage(`--at takes a date as YYYY-MM-DD, not '${opt.at}'`);
  const project = dsLabel(pos[0]);
  const s = openReadOnly();
  try {
    if (!s.get("projects", { label: project })) return usage(`no project '${project}'`);
    const { path, record } = await recordAudit(s, project, { commit: opt.commit, findings: opt.findings, at: opt.at ? Date.parse(opt.at) / 1000 : now() });
    console.log(JSON.stringify({ path, ...record }, null, 2));
    return 0;
  } catch (e) {
    console.error(`ds review audited: ${(e as Error).message}`);
    return 1;
  } finally { s.close(); }
}

export async function run(args: string[]): Promise<number> {
  if (args[0] === "audited") return audited(args.slice(1));
  const { pos, opt } = parse(args, ["wait"]);
  if (pos.length !== 2 || pos[0] !== "start") { console.error(`usage: ds review ${START}\n       ds review ${AUDITED}`); return 2; }
  const project = dsLabel(pos[1]);
  const wait = seconds(opt.wait);
  const s = open();
  try {
    const asked = s.tx(() => reviewAsk(s, project, "cli"));
    if (!asked.ok) { console.error(`ds review start: ${asked.why}`); return 1; }
    const id = Number(asked.row.id);
    if (wait === null) { print(shape(asked.row)); return 0; }
    let last = asked.row;
    const met = await waitFor(wait, () => {
      last = s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;
      return (last.done_at ?? null) !== null;
    });
    print(shape(last));
    if (met && /"ok":\s*false/.test(String(last.result ?? ""))) { console.error(`ds review start: failed (request ${id}): ${String(last.result)}`); return 1; }
    if (met) return 0;
    console.error(`ds review start: still waiting for the loop (request ${id})`);
    return 1;
  } finally { s.close(); }
}
