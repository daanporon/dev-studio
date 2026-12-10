// afk.ts — close an AFK spell at its end time (bin/loop/squad/afk.ts). Readers check the time themselves,
// so this only records how the spell ended.
import type { Reconciler } from "../core/plugins.ts";
import { afkExpire } from "../squad/afk.ts";

const afk: Reconciler = {
  name: "afk",
  run({ store, project, now }) {
    afkExpire(store, project, now);
    return [];
  },
};
export default afk;
