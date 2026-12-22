// watch-folders-config.ts — the `watch_folders` project setting (watched folders U1), read the same way by the
// command line, the board and `ds watched`:
//
//   watch_folders   comma-separated repo folders, `!folder` leaves one out, or - (off, the default)
//
//   watchFoldersProblem(v)   why a value is refused, for limitValueProblem and the board
//   parseWatchFolders(v)     { include, exclude }, or null when the watch is off
//   watchedFile(path, f)     is a repo path inside a watched folder and not left out
export const WATCH_FOLDERS_HINT = "contracts,packages/core,!contracts/test, or -";

export type Folders = { include: string[]; exclude: string[] };

const bare = (e: string) => e.replace(/^!/, "").replace(/\/+$/, "");

/** Why a `watch_folders` value is refused; "" when it is valid. */
export function watchFoldersProblem(v: string): string {
  const value = v.trim();
  if (value === "-") return "";
  const no = (why: string) => `watch_folders ${why} (got '${value}')`;
  if (!value || /\s/.test(value)) return no("must be comma-separated repo folders without spaces, !folder to leave one out, or -");
  const all = value.split(",");
  for (const e of all) {
    const folder = bare(e);
    if (!folder || folder === "-") return no("has an empty entry: comma-separated repo folders, !folder to leave one out, or -");
    if (e.replace(/^!/, "").startsWith("/")) return no("folders are relative to the repo root, without a leading /");
    if (folder.split("/").some((p) => p === ".." || p === "." || p === "")) return no("folders cannot hold '..', '.' or an empty part");
    if (/[*?[\]{}]/.test(folder)) return no("takes folders, not wildcards");
    if (/[#\\!]/.test(folder)) return no("folders cannot hold '#', '!' or a backslash");
  }
  if (all.every((e) => e.startsWith("!"))) return no("needs a folder to watch, not only ones to leave out");
  return "";
}

/** A stored value as folder lists; null when unset, `-` or not valid. */
export function parseWatchFolders(v: string | null): Folders | null {
  if (!v || v.trim() === "-" || watchFoldersProblem(v)) return null;
  const all = v.trim().split(",");
  const pick = (out: boolean) => [...new Set(all.filter((e) => e.startsWith("!") === out).map(bare))];
  return { include: pick(false), exclude: pick(true) };
}

const under = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

export function watchedFile(path: string, f: Folders): boolean {
  return f.include.some((d) => under(path, d)) && !f.exclude.some((d) => under(path, d));
}
