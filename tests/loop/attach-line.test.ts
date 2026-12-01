// attach-line.test.ts — attachLine (bin/lib/attach-line.ts): the command a person runs to reach an agent on a
// backend with no focus verb. Pure strings; the herdr binary is a made-up file named by DS_HERDR_BIN.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachLine } from "../../bin/lib/attach-line.ts";
import { herdrPlace } from "../../bin/backend/herdr.ts";

let dir = "";
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.DS_HERDR_BIN;
  dir = mkdtempSync(join(tmpdir(), "attach-line-"));
});
afterEach(() => {
  if (saved === undefined) delete process.env.DS_HERDR_BIN;
  else process.env.DS_HERDR_BIN = saved;
  rmSync(dir, { recursive: true, force: true });
});

describe("attachLine", () => {
  test("tmux with an id selects its window and pane", () => {
    expect(attachLine("tmux", "proj", "/r", "%3", "/p")).toBe(
      "tmux -L ds-proj attach -t %3 " + "\\;" + " select-window -t %3 " + "\\;" + " select-pane -t %3",
    );
  });
  test("tmux without an id only attaches", () => {
    expect(attachLine("tmux", "proj", "/r", "", "/p")).toBe("tmux -L ds-proj attach");
  });
  test("tmux maps odd project characters to - in the socket name", () => {
    expect(attachLine("tmux", "my proj/x:y", "/r", "", "/p")).toBe("tmux -L ds-my-proj-x-y attach");
    expect(attachLine("tmux", "a_b.c-d", "/r", "", "/p")).toBe("tmux -L ds-a_b.c-d attach");
  });
  test("herdr with an id adds the terminal suffix", () => {
    const bin = join(dir, "herdr");
    writeFileSync(bin, "");
    process.env.DS_HERDR_BIN = bin;
    const h = herdrPlace("/r", "proj");
    expect(attachLine("herdr", "proj", "/r", "t1", "/p")).toBe(
      `HERDR_SOCKET_PATH=${h.socket} HERDR_SESSION=${h.session} ${bin}   (terminal t1)`,
    );
  });
  test("herdr without an id has no suffix", () => {
    const bin = join(dir, "herdr");
    writeFileSync(bin, "");
    process.env.DS_HERDR_BIN = bin;
    const h = herdrPlace("/r", "proj");
    expect(attachLine("herdr", "proj", "/r", "", "/p")).toBe(`HERDR_SOCKET_PATH=${h.socket} HERDR_SESSION=${h.session} ${bin}`);
  });
  test("herdr falls back to the bare name when DS_HERDR_BIN names a missing file", () => {
    process.env.DS_HERDR_BIN = join(dir, "missing");
    const h = herdrPlace("/r", "proj");
    expect(attachLine("herdr", "proj", "/r", "", "/p")).toBe(`HERDR_SOCKET_PATH=${h.socket} HERDR_SESSION=${h.session} herdr`);
  });
  test("orca-lite points at the folder in the Orca UI", () => {
    expect(attachLine("orca-lite", "proj", "/r", "", "/work/p")).toBe("open /work/p in the Orca UI");
    expect(attachLine("orca-lite", "proj", "/r", "t9", "/work/p")).toBe("open /work/p in the Orca UI (terminal t9)");
  });
  test("any other backend gets the generic line", () => {
    expect(attachLine("foo", "proj", "/r", "", "/work/p")).toBe("attach to /work/p on foo");
    expect(attachLine("foo", "proj", "/r", "t2", "/work/p")).toBe("attach to /work/p (terminal t2) on foo");
  });
});
