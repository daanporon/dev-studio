// ds leak-words — main's private leak word list, as its own bytes on stdout (side-loop-host U44). Read-only: a side
// host's githooks/setup.sh asks for it through the link (forward-table.ts) when its clone has none. Same lookup as
// tests/leak-guard.sh: DS_LEAK_WORDS, else $XDG_CONFIG_HOME or ~/.config /dev-studio/leak-words.txt, else the old
// ~/.dev-studio/state/leak-words.txt. The words are never logged here; a missing or empty list is exit 1 with no text of them.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeOut } from "../lib/shared";

export const help = "— main's leak word list, bytes on stdout (a side host's githooks/setup.sh fetches it); exit 1 when main has none";

/** The list's path by tests/leak-guard.sh's rule. */
export function leakWordsPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DS_LEAK_WORDS) return env.DS_LEAK_WORDS;
  const home = env.HOME || homedir();
  const next = join(env.XDG_CONFIG_HOME || join(home, ".config"), "dev-studio", "leak-words.txt");
  const old = join(home, ".dev-studio", "state", "leak-words.txt");
  return !existsSync(next) && existsSync(old) ? old : next;
}

export async function run(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) { console.log(`usage: ds leak-words ${help}`); return 0; }
  if (args.length) { console.error(`usage: ds leak-words ${help}`); return 2; }
  let text: string;
  try { text = readFileSync(leakWordsPath(), "utf8"); } catch { console.error("ds leak-words: main has no leak word list"); return 1; }
  if (!text.split("\n").some((l) => l.trim() && !l.trim().startsWith("#"))) { console.error("ds leak-words: main's leak word list holds no word"); return 1; }
  writeOut(text);
  return 0;
}
