// reconcilers/tracker.ts — one ticket comment per stop of a unit (linear-tracker U4): for a project whose `tracker`
// is not none, each pause generation, cancel and failed finish of a unit whose ticket the loop started is one
// `tracker.comment` action (fulfil/tracker.ts), its own subject tracker:<squad>/<slug>/<stop> and episode
// <stop>:<id>, so the actuator posts it once. The rules are bin/loop/squad/tracker.ts trackerStops.
import type { Reconciler } from "../core/plugins.ts";
import { trackerStops } from "../squad/tracker.ts";

const tracker: Reconciler = {
  name: "tracker",
  run: ({ store, project }) => trackerStops(store, project),
};
export default tracker;
