// tmux-submit.test.ts — U45: a long poke to a tmux terminal is submitted, even when the program drops an Enter
// that comes while it takes in the paste; a retry never types the text twice; a contract poke failure carries the
// backend's error. A fake TUI (fixtures/fake-tui.py) in a real tmux pane stands for a slow Claude.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasInputBox, inputBoxHolds, tmuxBackend } from "../../bin/backend/tmux.ts";

const TMUX = Bun.which("tmux"), PY = Bun.which("python3");
const TUI = join(import.meta.dir, "fixtures", "fake-tui.py");

describe("inputBoxHolds", () => {
  const rule = "─".repeat(20);
  test("sees the text's last line in the box, not in the history above it", () => {
    expect(inputBoxHolds(`${rule}\n> one\n  two\n${rule}\n`, "one\ntwo")).toBe(true);
    expect(inputBoxHolds(`submitted: two\n${rule}\n> \n${rule}\n`, "one\ntwo")).toBe(false);
    expect(inputBoxHolds(`${rule}\n> [Pasted text #1 +20 lines]\n${rule}\n`, "x")).toBe(true);
  });
  test("a screen with no box says no", () => {
    expect(inputBoxHolds("$ echo hi\nhi\n", "echo hi")).toBe(false);
  });
});

if (!TMUX || !PY) {
  console.log("tmux-submit.test.ts: skipped, no tmux or python3");
  test.skip("tmux submit (no tmux or python3 on PATH)", () => {});
} else {
  const dir = mkdtempSync(join(tmpdir(), "ds-tmuxsub-"));
  const b = tmuxBackend({ socket: join(dir, "t.sock"), server: { name: `test-tmuxsub-${process.pid}`, log: join(dir, "s.log") }, shell: "/bin/sh", settleMs: 150, settleCapMs: 3000 });
  afterAll(async () => { await b.killServer(); rmSync(dir, { recursive: true, force: true }); });
  const text = Array.from({ length: 40 }, (_, i) => `line ${i} of a long multi-line poke`).join("\n");
  const start = async (busy: number, mode = "") => {
    const t = await b.call("terminal.create", { cwd: dir, label: "tui" });
    if (!t.ok) throw new Error("create failed");
    const id = t.terminal.id;
    await b.call("terminal.send", { id, text: `exec python3 ${TUI} ${busy} ${mode}`, submit: true });
    await shows(id, hasInputBox);
    return id;
  };
  const screen = async (id: string) => { const r = await b.call("terminal.read", { id, screen: true }); return r.ok ? r.text : ""; };
  // Waits for the screen itself, never a fixed time: a loaded runner is slow to draw.
  const shows = async (id: string, ok: (s: string) => boolean) => {
    const end = Date.now() + 15_000;
    let s = await screen(id);
    while (!ok(s) && Date.now() < end) { await Bun.sleep(100); s = await screen(id); }
    expect(ok(s)).toBe(true);
  };

  describe("a long poke to a slow TUI", () => {
    test("is submitted although the TUI is busy for a while after the paste", async () => {
      const id = await start(0.5);
      const r = await b.call("terminal.send", { id, text, submit: true });
      expect(r.ok).toBe(true);
      const s = await screen(id);
      expect(s).toContain("submitted: ");
      expect(inputBoxHolds(s, text)).toBe(false);
    }, 30_000);

    test("is submitted by a second Enter when the first was dropped", async () => {
      const id = await start(0, "dropfirst");
      const r = await b.call("terminal.send", { id, text, submit: true });
      expect(r.ok).toBe(true);
      expect((await screen(id)).match(/submitted: /g)?.length).toBe(1);
    }, 30_000);

    test("a retry whose text is already in the box presses Enter only", async () => {
      const id = await start(0.1, "mark");
      await b.call("terminal.send", { id, text }); // typed, no Enter: the state a failed poke leaves
      await shows(id, (s) => inputBoxHolds(s, text) && s.includes("ready for keys"));
      const r = await b.call("terminal.send", { id, text, submit: true });
      expect(r.ok).toBe(true);
      const s = await screen(id);
      expect(s.match(/submitted: /g)?.length).toBe(1);
      expect(s).toContain(`submitted: ${text.length} chars`);
    }, 30_000);

    test("fails with 'typed but not submitted' when the box never clears", async () => {
      const id = await start(60); // busy for a minute: every Enter is dropped
      const r = await b.call("terminal.send", { id, text: "short text", submit: true });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.message).toContain("typed but not submitted");
    }, 30_000);
  });

  describe("a launch line to a shell pane", () => {
    test("adds no settle and no check (U45b): only the old submit delay", async () => {
      const t = await b.call("terminal.create", { cwd: dir, label: "sh" });
      if (!t.ok) throw new Error("create failed");
      await b.call("terminal.send", { id: t.terminal.id, text: ":", submit: true }); // warm the pane
      const long = `echo ${"x".repeat(3000)} >/dev/null`;
      const t0 = Date.now();
      const r = await b.call("terminal.send", { id: t.terminal.id, text: long, submit: true });
      const took = Date.now() - t0;
      expect(r.ok).toBe(true);
      expect(took).toBeLessThan(100 + 400); // the 100 ms delay plus tmux calls, far under one 150 ms settle x several
    }, 30_000);
  });
}
