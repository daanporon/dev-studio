// The Claude launch line (bin/loop/drivers/claude-launch.ts).
import { expect, test } from "bun:test";

test("the contract's launch line execs claude for every account form; Orca's lines do not exec", async () => {
  const { claudeLine } = await import("../../bin/loop/drivers/claude-launch.ts");
  const base = { gates: "/g", args: ["--model", "opus"], utf8: true, exec: true };
  expect(claudeLine({ ...base, config: { system: true } })).toStartWith("exec env -u CLAUDE_CONFIG_DIR PATH=");
  expect(claudeLine({ ...base, config: { home: "/h" } })).toStartWith("exec env CLAUDE_CONFIG_DIR=");
  expect(claudeLine({ ...base, config: null })).toStartWith("exec env PATH=");
  expect(claudeLine({ ...base, config: null, exec: false })).toStartWith("PATH=");
});

test("a PATH entry with a space stays one word under bash (the Mac's Sublime Text entry)", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const { claudeLine } = await import("../../bin/loop/drivers/claude-launch.ts");
  const root = mkdtempSync(join(tmpdir(), "claude-launch-"));
  try {
    const gates = join(root, "gates dir");
    const spaced = join(root, "x y", "bin");
    const fake = join(root, "fakebin");
    for (const d of [gates, spaced, fake]) mkdirSync(d, { recursive: true });
    writeFileSync(join(fake, "claude"), '#!/bin/sh\nfor a in "$@"; do echo "arg:$a"; done\n');
    chmodSync(join(fake, "claude"), 0o755);
    const line = claudeLine({ config: null, gates, identity: null, exec: true, args: ["one arg", "two"], utf8: true } as never);
    const r = spawnSync("bash", ["-c", line], { env: { PATH: `${spaced}:${fake}:/usr/bin:/bin` }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("arg:--dangerously-skip-permissions\narg:one arg\narg:two\n");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a side host's ~/ path expands in the terminal's shell; another path is quoted whole", async () => {
    const { gatesWord, claudeLine, bashQ } = await import("../../bin/loop/drivers/claude-launch.ts");
    const q = (v: string) => bashQ(v, true);
    expect(gatesWord("~/.dev-studio/bin/hooks/path-gates", q)).toBe('"$HOME"/.dev-studio/bin/hooks/path-gates');
    expect(gatesWord("/ds/gates dir", q)).toBe("/ds/gates\\ dir");
    expect(claudeLine({ config: null, gates: "~/.dev-studio/bin/hooks/path-gates", identity: null, exec: true, args: [], utf8: true } as never))
      .toContain('PATH="$HOME"/.dev-studio/bin/hooks/path-gates:"$PATH" claude');
  });
