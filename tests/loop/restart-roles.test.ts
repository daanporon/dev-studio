// restart-roles.test.ts — canRestartRole: which role names the loop may restart. Pure function, no I/O.
import { describe, expect, test } from "bun:test";
import { canRestartRole } from "../../bin/loop/pause/restart-roles.ts";

describe("canRestartRole", () => {
  test.each(["lead", "thinker", "builder", "tester", "reviewer", "researcher"])("%s can restart", (role) => {
    expect(canRestartRole(role)).toBe(true);
  });

  test("studio cannot restart", () => {
    expect(canRestartRole("studio")).toBe(false);
  });

  test("an unknown name, a different case and the empty string cannot restart", () => {
    expect(canRestartRole("janitor")).toBe(false);
    expect(canRestartRole("Lead")).toBe(false);
    expect(canRestartRole("")).toBe(false);
  });

  test("non-strings cannot restart", () => {
    expect(canRestartRole(undefined)).toBe(false);
    expect(canRestartRole(null)).toBe(false);
    expect(canRestartRole(42)).toBe(false);
    expect(canRestartRole({})).toBe(false);
  });
});
