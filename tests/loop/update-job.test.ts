// update-job.test.ts — unit tests for the path helpers in bin/lib/update-job.ts.
import { describe, expect, test } from "bun:test";
import { updateDir, updateFiles } from "../../bin/lib/update-job.ts";

describe("updateDir", () => {
  test("is <root>/loop/update", () => {
    expect(updateDir("/state/p")).toBe("/state/p/loop/update");
  });
  test("ignores a trailing slash on the root", () => {
    expect(updateDir("/state/p/")).toBe("/state/p/loop/update");
  });
});

describe("updateFiles", () => {
  test("gives the json out file and the log file under updateDir", () => {
    const root = "/state/p";
    const f = updateFiles(root, 7);
    expect(f).toEqual({ out: "/state/p/loop/update/7.json", log: "/state/p/loop/update/7.log" });
    expect(f.out.startsWith(updateDir(root) + "/")).toBe(true);
    expect(f.log.startsWith(updateDir(root) + "/")).toBe(true);
  });
  test("works with a trailing-slash root", () => {
    expect(updateFiles("/state/p/", 12)).toEqual({ out: "/state/p/loop/update/12.json", log: "/state/p/loop/update/12.log" });
  });
});
