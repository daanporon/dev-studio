// fulfil/doctor.ts — kind `doctor` (ds-doctor U2): `ds doctor`'s request. The host checks (bin/lib/host-checks.ts) run
// here, in the loop's own process, so they see the loop's env and PATH, never the shell's. Like account-add, the run is
// a background step: a slow `git ls-remote` never holds a tick. The host's checks run in parallel and are capped at 40 s
// (HOST_CAP_MS, a capped one shows `no answer in 40s`), below the CLI's 60 s wait, so an answer is always written.
// The result is `{ok: true, hosts: [{host: "local", checks: [{check, status, detail, fix}, …]}]}`.
import { finishRequest, requestActions, type Exec, type Fulfiller, type Result } from "../core/actuator.ts";
import type { Row } from "../core/store.ts";
import { runChecks, type Opts } from "../../lib/host-checks.ts";

export function doctor(opts: Pick<Opts, "deps" | "repos" | "roots" | "capMs"> = {}): Fulfiller {
  return {
    name: "doctor",
    scope: "host",
    kinds: ["doctor"],
    run: (ctx) => requestActions(ctx, ["doctor"]),
    exec(a, x: Exec): Result {
      const id = Number((a.payload as { request?: number }).request);
      const row = x.store.get("requests", { id }) as Row | null;
      if (!row) return { dropped: "no such request" };
      if (row.done_at != null) return { done: true, result: "already done" };
      return {
        background: (async (): Promise<Result> => {
          const checks = await runChecks(x.store, { side: false, ...opts });
          finishRequest(x.store, a, { ok: true, hosts: [{ host: "local", checks }] }, x.now);
          return { done: true, result: `${checks.filter((c) => c.status === "fail").length} failed of ${checks.length}` };
        })(),
      };
    },
  };
}

export default doctor();
