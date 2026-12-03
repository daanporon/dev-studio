// ds review start — start a self-review round by hand (self-review plan U3). The operator's or the
// Studio's command, never a squad role's. A refusal (switch off, a round still undecided) prints at once
// and files nothing; else a `review-start` request that the loop fulfils (bin/loop/squad/self-review.ts).
//   ds review start <label> [--wait <s>]
// --wait polls until the request is done and exits 1 when it failed or did not finish in time.
import { dsLabel } from "../lib/shared";
import { open, type Row } from "../loop/core/store.ts";
import { parse, print, seconds, shape, waitFor } from "../loop/core/cli.ts";
import { reviewAsk } from "../loop/squad/self-review.ts";

export const help = "start <label> [--wait <s>] — start a self-review round (the operator's or the Studio's; needs the project's self_review on)";

export async function run(args: string[]): Promise<number> {
  const { pos, opt } = parse(args, ["wait"]);
  if (pos.length !== 2 || pos[0] !== "start") { console.error(`usage: ds review ${help}`); return 2; }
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
