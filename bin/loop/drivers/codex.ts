// Codex uses its host CLI configuration (including an Azure provider). The loop's
// restarts start fresh from the role brief and journal, just like other agents.
import { keysVia, pokeVia, startVia, stopVia, type Driver, type DriverModule, type Seat } from "./types.ts";

// Menus Codex stops on (captures in tests/fixtures/screens, codex 0.167): the update notice ("2. Skip", so a
// session is never updated under the loop) and the folder-trust prompt. A digit picks the row, no Enter.
export const MENUS: [RegExp, string][] = [
  [/Update available[\s\S]*1\. Update now[\s\S]*2\. Skip/, "2"],
  [/Trust this folder\?[\s\S]*1\. Trust and continue/, "1"],
];
export const answerMenu = (screen: string): string | null => MENUS.find(([re]) => re.test(screen))?.[1] ?? null;

export const codex: DriverModule = {
  agent: "codex",
  resumes: false,
  make(seat: Seat): Driver {
    return {
      start: (m, model, account, prompt) => startVia(seat, "codex", m, model, account, prompt),
      resume: async () => ({ ok: false, error: "codex restarts start fresh from the squad state" }),
      poke: (m, text) => pokeVia(seat, m, text),
      keys: (m, keys) => keysVia(seat, m, keys),
      stop: (make, m, run, keep) => stopVia(make, m, run, keep),
      answerMenu,
    };
  },
};
export default codex;
