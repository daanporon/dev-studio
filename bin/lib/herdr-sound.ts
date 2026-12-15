// herdr-sound.ts — the project's `herdr_sound` limit for the attach lines `ds up` and `ds team` print. They hold no
// store, so this opens it read-only; no store yet, or no row, is "on" (herdr's own default).
import { openReadOnly } from "../loop/core/store.ts";
import { limit } from "../loop/settings/limits.ts";
import type { HerdrSound } from "./attach-line.ts";
export function herdrSoundOf(project: string): HerdrSound {
  try {
    const s = openReadOnly();
    try { return limit(s, project, "herdr_sound") === "off" ? "off" : "on"; } finally { s.close(); }
  } catch { return "on"; }
}
