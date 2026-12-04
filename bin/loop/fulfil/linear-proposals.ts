// fulfil/linear-proposals.ts — kinds `linear.propose` and `linear.withdraw` (linear-watch U2): file the project
// proposal for one Linear ticket, or withdraw the open one, after checking the reason again now
// (squad/linear-proposals.ts proposeLinear, withdrawLinear). Each writes one event: linear_proposed or
// linear_withdrawn (payload ticket, id). Only loop.db rows change; Linear is never written. A propose past the
// open-proposal cap waits for a DS_LOOP_LINEAR_S window and is tried again.
import type { Fulfiller, Result } from "../core/actuator.ts";
import { payloadOf } from "../core/kinds.ts";
import { envInt } from "../core/tick.ts";
import { proposeLinear, withdrawLinear, type Outcome } from "../squad/linear-proposals.ts";

function result(o: Outcome, at: number): Result {
  if ("done" in o) return { done: true, result: o.done };
  if ("wait" in o) return { wait: o.wait, at: at + envInt("DS_LOOP_LINEAR_S", 600) };
  return { dropped: o.dropped };
}

const linearProposals: Fulfiller = {
  name: "linear-proposals",
  kinds: ["linear.propose", "linear.withdraw"],
  run: () => [],
  exec(a, x) {
    if (!a.project) return { failed: "a Linear proposal needs a project" };
    if (a.kind === "linear.propose") {
      const p = payloadOf<"linear.propose">(a);
      return p.ticket ? result(proposeLinear(x.store, a.project, p.ticket), x.now) : { failed: "linear.propose needs a ticket" };
    }
    const p = payloadOf<"linear.withdraw">(a);
    return p.id ? result(withdrawLinear(x.store, a.project, p.id), x.now) : { failed: "linear.withdraw needs a proposal id" };
  },
};
export default linearProposals;
