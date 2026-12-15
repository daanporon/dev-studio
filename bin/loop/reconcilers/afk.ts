// afk.ts — close an AFK spell at its end time (bin/loop/squad/afk.ts). Readers check the time themselves,
// so this only records how the spell ended. Then, in the same tick, open the working hours' spell when they say so
// (bin/loop/squad/afk-hours.ts): a manual spell that ended outside working hours is followed by a new one.
import type { Reconciler } from "../core/plugins.ts";
import { afkExpire } from "../squad/afk.ts";
import { afkSchedule } from "../squad/afk-hours.ts";

const afk: Reconciler = {
  name: "afk",
  run({ store, project, now }) {
    afkExpire(store, project, now);
    afkSchedule(store, project, now);
    return [];
  },
};
export default afk;
