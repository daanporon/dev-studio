import { describe, expect, test } from "bun:test";
import { render } from "../../bin/commands/doctor.ts";

const ck = (check: string, status: string, detail = "ok", fix = "") => ({ check, status, detail, fix });
const two = [
  { host: "local", checks: [ck("tools", "pass", "git found"), ck("github login", "pass"), ck("repo access", "fail", "no access", "give read access")] },
  { host: "mac", checks: [ck("disk", "fail", "5% free", "free space"), ck("link", "pass", "up")] },
];

describe("doctor render", () => {
  test("one detail column across two hosts", () => {
    const lines = render(two).split("\n");
    expect(lines.find((l) => l.includes("git found"))!.indexOf("git found")).toBe(lines.find((l) => l.includes("5% free"))!.indexOf("5% free"));
  });
  test("FAIL with a fix line at the detail column", () => {
    const out = render(two).split("\n");
    const i = out.findIndex((l) => l.includes("FAIL  repo access"));
    expect(out[i + 1].indexOf("fix: give read access")).toBe(out[i].indexOf("no access"));
  });
  test("headers", () => {
    const h = (cs: ReturnType<typeof ck>[]) => render([{ host: "h", checks: cs }]).split("\n")[0];
    expect(h([ck("a", "pass")])).toBe("h  all pass");
    expect(h([ck("a", "fail"), ck("b", "fail"), ck("c", "fail")])).toBe("h  3 fail");
    expect(h([ck("a", "warn")])).toBe("h  1 warn");
    expect(h([ck("a", "fail"), ck("b", "fail"), ck("c", "warn")])).toBe("h  2 fail, 1 warn");
  });
  test("summary with 1 and 2 hosts", () => {
    expect(render([two[0]]).includes("hosts:")).toBe(false);
    const out = render(two).split("\n");
    expect(out.at(-1)).toBe("2 hosts: 2 fail");
    expect(out.at(-2)).toBe("");
    expect(render([{ host: "a", checks: [ck("x", "pass")] }, { host: "b", checks: [ck("x", "pass")] }]).split("\n").at(-1)).toBe("2 hosts: all pass");
    expect(render([{ host: "a", checks: [ck("x", "warn")] }, { host: "b", checks: [ck("x", "fail")] }]).split("\n").at(-1)).toBe("2 hosts: 1 fail, 1 warn");
  });
  test("no escapes without color, escapes with it", () => {
    expect(render(two)).not.toContain("\x1b");
    expect(render(two, { color: false })).not.toContain("\x1b");
    expect(render(two, { color: true })).toContain("\x1b[");
  });
});
