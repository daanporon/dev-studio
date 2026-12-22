// unit-picture.sh: which files it takes into a unit's set, run for real in a made-up git worktree.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPictures, unitPicturesDir } from "../../bin/lib/unit-pictures.ts";

const SCRIPT = join(import.meta.dir, "..", "..", "bin", "role", "unit-picture.sh");
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const WEBP = Buffer.from("RIFF0000WEBPVP8 made-up");

function rig() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "unit-pictures-"))); roots.push(tmp);
  const root = join(tmp, "state"), wt = join(tmp, "wt"), state = join(root, "p", "squads", "one.json");
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  mkdirSync(join(wt, "shots"), { recursive: true });
  writeFileSync(state, JSON.stringify({ units: [{ slug: "u1" }] }));
  Bun.spawnSync(["git", "init", "-q", wt]);
  const file = (name: string, bytes: Buffer = PNG, dir = join(wt, "shots")) => { writeFileSync(join(dir, name), bytes); return join(dir, name); };
  const run = (files: string[], unit = "u1", env: Record<string, string> = {}) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DS_|ORCA_)/.test(k)));
    const r = Bun.spawnSync(["bash", SCRIPT, state, unit, ...files], { cwd: wt, env: { ...clean, DS_STATE_ROOT: root, ...env } });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  return { tmp, root, wt, file, run, set: () => listPictures(root, "p", "one", "u1") };
}

test("png, jpg and webp are saved in the order given, under the squad's pages folder", () => {
  const r = rig();
  r.file("b.png"); r.file("a.jpg", JPG); r.file("c.webp", WEBP);
  expect(r.run(["shots/b.png", "shots/a.jpg", "shots/c.webp"]).code).toBe(0);
  expect(r.set()).toEqual(["1-b.png", "2-a.jpg", "3-c.webp"]);
  expect(readFileSync(join(unitPicturesDir(r.root, "p", "one", "u1"), "2-a.jpg"))).toEqual(JPG);
});

test("a second call leaves no earlier picture", () => {
  const r = rig();
  r.file("old.png"); r.file("new.png");
  expect(r.run(["shots/old.png"]).code).toBe(0);
  expect(r.run(["shots/new.png"]).code).toBe(0);
  expect(r.set()).toEqual(["1-new.png"]);
  expect(readdirSync(join(unitPicturesDir(r.root, "p", "one", "u1"), ".."))).toEqual(["u1"]);
});

const refusals: [string, (r: ReturnType<typeof rig>) => string[], string][] = [
  ["a text file renamed to png", (r) => { r.file("text.png", Buffer.from("just words")); return ["shots/text.png"]; }, "not a png image"],
  ["another type", (r) => { r.file("notes.txt"); return ["shots/notes.txt"]; }, "not a png, jpg or webp"],
  ["a seventh picture", (r) => [1, 2, 3, 4, 5, 6, 7].map((n) => r.file(`${n}.png`)), "at most 6"],
  ["a file over 2 MB", (r) => [r.file("big.png", Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))], "over 2 MB"],
  ["a symlink", (r) => { symlinkSync(r.file("real.png"), join(r.wt, "link.png")); return ["link.png"]; }, "symlink"],
  ["a symlinked folder", (r) => { r.file("real.png"); symlinkSync(join(r.wt, "shots"), join(r.wt, "other")); return ["other/real.png"]; }, "symlink"],
  ["a path outside the worktree", (r) => { r.file("away.png", PNG, r.tmp); return ["../away.png"]; }, "outside this worktree"],
  ["a missing file beside a good one", (r) => [r.file("good.png"), "shots/none.png"], "no such file"],
];
for (const [name, files, why] of refusals) test(`${name} is refused and the earlier set stays`, () => {
  const r = rig();
  r.file("first.png");
  expect(r.run(["shots/first.png"]).code).toBe(0);
  const got = r.run(files(r));
  expect(got.code).toBe(1);
  expect(got.out).toContain(why);
  expect(r.set()).toEqual(["1-first.png"]);
});

test("a unit the state file does not have is refused", () => {
  const r = rig();
  r.file("a.png");
  const got = r.run(["shots/a.png"], "../u9");
  expect(got.code).toBe(1);
  expect(got.out).toContain("no unit ../u9");
});

test("a side host's call is refused and saves nothing", () => {
  const r = rig();
  r.file("a.png");
  const got = r.run(["shots/a.png"], "u1", { DS_MAIN_URL: "unix:/nowhere", DS_MEMBER: "p/one/builder-u1" });
  expect(got.code).toBe(1);
  expect(got.out).toContain("side host");
  expect(r.set()).toEqual([]);
});
