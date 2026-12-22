// unit-pictures.ts — a unit's pictures of a visible change, under
// `<state root>/<label>/pages/<topic>/pictures/<unit>/`. bin/commands/unit-picture-ts.ts writes a set,
// the board lists it (`GET /api/unit-pictures`) and serves each file through `/page/` (board/saved-pages.ts).
import { closeSync, constants as fsc, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { pagesDir } from "../board/saved-pages.ts";

export const PICTURE_MAX = 6;
export const PICTURE_BYTES = 2 * 1024 * 1024;

const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const EXT = /\.(png|jpe?g|webp)$/i;

export const unitPicturesDir = (root: string, label: string, topic: string, unit: string): string =>
  join(pagesDir(root, label, topic), "pictures", unit);

/** Do the first bytes say what the extension says? */
function isImage(ext: string, b: Uint8Array): boolean {
  const at = (i: number, want: number[]) => want.every((v, k) => b[i + k] === v);
  if (ext === "png") return at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (ext === "webp") return at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50]);
  return at(0, [0xff, 0xd8, 0xff]);
}

/** One source file's bytes: a plain image inside `tree` (canonical), reached through no symlink. Throws why not. */
function readPicture(tree: string, cwd: string, arg: string): Buffer {
  const no = (why: string): never => { throw new Error(`${arg}: ${why}`); };
  const path = resolve(cwd, arg);
  let real = "";
  try { real = realpathSync(path); } catch { no("no such file"); }
  if (!real.startsWith(tree + sep)) no("outside this worktree");
  if (real !== path) no("a symlink, or reached through one");
  const ext = EXT.exec(path)?.[1].toLowerCase();
  if (!ext) no("not a png, jpg or webp file");
  if (!lstatSync(path).isFile()) no("not a plain file");
  const fd = openSync(path, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  try {
    if (fstatSync(fd).size > PICTURE_BYTES) no("over 2 MB");
    const bytes = readFileSync(fd);
    if (!isImage(ext!, bytes)) no(`its content is not a ${ext} image`);
    return bytes;
  } finally { closeSync(fd); }
}

/**
 * Replace the unit's set with `files` (paths relative to `cwd`, inside the worktree `tree`). Every file is
 * read and checked before anything is written, so a refused call leaves the earlier set. Returns the names.
 */
export function savePictures(root: string, label: string, topic: string, unit: string, tree: string, cwd: string, files: string[]): string[] {
  if (![label, topic, unit].every((n) => NAME.test(n))) throw new Error(`bad project, squad or unit name`);
  if (!files.length) throw new Error("name at least one file");
  if (files.length > PICTURE_MAX) throw new Error(`${files.length} files; a unit takes at most ${PICTURE_MAX}`);
  const top = realpathSync(tree), from = realpathSync(cwd);
  const set = files.map((f, i) => {
    const bytes = readPicture(top, from, f);
    // The number keeps the order given and two files of one name apart.
    return { name: `${i + 1}-${basename(f).replace(/[^A-Za-z0-9._-]+/g, "-").slice(-80)}`, bytes };
  });
  const dir = unitPicturesDir(root, label, topic, unit), parent = join(dir, "..");
  mkdirSync(parent, { recursive: true });
  // Built beside the set and renamed in; a leading `.` is a name no unit has and the board refuses.
  const next = mkdtempSync(join(parent, ".new-"));
  const old = `${next}.old`;
  try {
    for (const p of set) writeFileSync(join(next, p.name), p.bytes);
    try { renameSync(dir, old); } catch (e: any) { if (e?.code !== "ENOENT") throw e; }
    try { renameSync(next, dir); } catch (e) {
      try { renameSync(old, dir); } catch { /* there was no earlier set */ }
      throw e;
    }
  } finally {
    rmSync(next, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
  }
  return set.map((p) => p.name);
}

/** The unit's saved pictures, in the order they were given; none for a unit without any. */
export function listPictures(root: string, label: string, topic: string, unit: string): string[] {
  if (!NAME.test(unit)) return [];
  const dir = unitPicturesDir(root, label, topic, unit);
  try {
    if (realpathSync(dir) !== join(realpathSync(pagesDir(root, label, topic)), "pictures", unit)) return [];
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && EXT.test(e.name)).map((e) => e.name)
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).slice(0, PICTURE_MAX);
  } catch { return []; }
}
