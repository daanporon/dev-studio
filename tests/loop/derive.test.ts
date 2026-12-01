// derive.test.ts — the shared rule for a squad doc's derived lists (bin/loop/squad/derive.ts):
// worktrees[] from members' wts (plus unowned keep entries, jq-sorted and unique) and
// assignments[] from builders with a thinker (`for`).
import { describe, expect, test } from "bun:test";
import { derive } from "../../bin/loop/squad/derive.ts";

describe("derive worktrees", () => {
  test("members' wts, de-duplicated and sorted in jq order (null first)", () => {
    const doc: Record<string, unknown> = {
      members: [{ wt: "local::/b" }, { wt: "local::/a" }, { wt: "local::/b" }, {}, { wt: null }],
    };
    derive(doc);
    expect(doc.worktrees).toEqual([null, "local::/a", "local::/b"]);
  });

  test("a keep entry no member owns is added; an owned one is not doubled", () => {
    const doc: Record<string, unknown> = { members: [{ wt: "local::/a" }] };
    derive(doc, true, ["local::/a", "local::/z", "local::/c"]);
    expect(doc.worktrees).toEqual(["local::/a", "local::/c", "local::/z"]);
  });

  test("worktrees=false leaves doc.worktrees untouched", () => {
    const kept = ["local::/old"];
    const doc: Record<string, unknown> = { members: [{ wt: "local::/a" }], worktrees: kept };
    derive(doc, false, ["local::/z"]);
    expect(doc.worktrees).toBe(kept);
    expect(doc.worktrees).toEqual(["local::/old"]);
  });
});

describe("derive assignments", () => {
  test("only builders with a non-empty for, shaped {builder, unit, thinker}", () => {
    const doc: Record<string, unknown> = {
      members: [
        { role: "builder", suffix: "u1", owns: ["u1", "u9"], for: "thinker-a" },
        { role: "builder", owns: [], for: "thinker-b" },
        { role: "builder", suffix: "u3", owns: ["u3"], for: "" },
        { role: "builder", suffix: "u4", owns: ["u4"] },
        { role: "thinker", suffix: "t", owns: ["x"], for: "lead" },
      ],
    };
    derive(doc);
    expect(doc.assignments).toEqual([
      { builder: "u1", unit: "u1", thinker: "thinker-a" },
      { builder: null, unit: "", thinker: "thinker-b" },
    ]);
  });
});

describe("derive with no members", () => {
  test("missing or non-array members give empty lists", () => {
    const a: Record<string, unknown> = {};
    derive(a);
    expect(a.worktrees).toEqual([]);
    expect(a.assignments).toEqual([]);
    const b: Record<string, unknown> = { members: "nope" };
    derive(b, true, ["local::/k"]);
    expect(b.worktrees).toEqual(["local::/k"]);
    expect(b.assignments).toEqual([]);
  });
});
