// fulfil/request.ts — kind `request.file` (U20, the liveness reconciler): the reconciler made the file,
// payload.text goes to <state root>/<label>/<payload.path>.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Fulfiller } from "../core/actuator.ts";
import { actionBlock } from "../pause/pause.ts";
import { payloadOf } from "../core/kinds.ts";

const request: Fulfiller = {
  name: "request",
  kinds: ["request.file"],
  run() { return []; },
  async exec(a, x) {
    const block = actionBlock(x.store, a);
    if (block) return block === "paused" ? { wait: block } : { dropped: block };
    const p = payloadOf<"request.file">(a);
    if (!a.project || !p.path || p.text == null) return { failed: "a request file needs a project, a path and a text" };
    const file = join(x.store.root, a.project, p.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, p.text);
    return { done: true, result: file };
  },
};
export default request;
