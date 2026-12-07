// agent-screens.test.ts — U30 (orca-backend-alternatives): Codex's and Muse's states read from real screens.
// The fixtures in tests/fixtures/screens are `tmux capture-pane` captures (escape codes stripped; ids and a
// folder made generic): codex 0.167 and muse 1.4.25, 2026-12-01. Muse's working screen is not captured: its
// login on this host answered a billing 402 before any work began, so Muse reads working from moved output
// alone (readState's `chat_quiet_s` rule); a later capture adds it. claude-trust-folder and
// claude-bypass-warning are the tmux backend's `terminal.read` of claude 2.1.337, 2026-12-07.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codex } from "../../bin/loop/drivers/codex.ts";
import { muse } from "../../bin/loop/drivers/muse.ts";
import { claude } from "../../bin/loop/drivers/claude.ts";
import { readState } from "../../bin/loop/observers/contract.ts";
import { promptDraft, workingOnScreen } from "../../bin/loop/squad/member-ready.ts";
import { scan } from "../../bin/loop/capacity/fingerprints.ts";
import type { Seat } from "../../bin/loop/drivers/types.ts";

const screen = (n: string) => readFileSync(join(import.meta.dir, "../fixtures/screens", `${n}.txt`), "utf8").trimEnd();
const SEAT = { squad: { project: "", topic: "", repo: null, lead_wt: null }, call: () => Promise.reject(new Error("no")), send: () => Promise.reject(new Error("no")) } as unknown as Seat;
const menu = (d: { make(s: Seat): { answerMenu(t: string): string | null } }, n: string) => d.make(SEAT).answerMenu(screen(n));
const NOW = 1_800_000_000;
const read = (tail: string, walk: string, extra: { native?: string | null; out?: number | null } = {}) =>
  readState({ native: extra.native ?? null, out: extra.out ?? null, transcript: null, tail, walk, now: NOW, quiet: 10 });

test("Codex: working shows the interrupt marker; an empty prompt with its hint reads idle", () => {
  expect(workingOnScreen(screen("codex-working"))).toBe(true);
  expect(read(screen("codex-working"), "running")).toBe("working");
  expect(promptDraft(screen("codex-idle"))).toBe("");
  expect(read(screen("codex-idle"), "running")).toBe("idle");
});

test("a typed Codex draft is still a draft", () => {
  expect(promptDraft("› fix the build\n  GPT-6-Luna medium · /work")).toBe("fix the build");
});

test("Muse: an empty prompt reads idle; recent output reads working", () => {
  expect(promptDraft(screen("muse-idle"))).toBe("");
  expect(read(screen("muse-idle"), "running")).toBe("idle");
  expect(read(screen("muse-idle"), "running", { out: NOW - 2 })).toBe("working");
});

test("a menu: Codex's update notice is skipped and its trust prompt answered; Muse and Claude screens match none", () => {
  expect(menu(codex, "codex-update-menu")).toBe("2");
  expect(menu(codex, "codex-trust-menu")).toBe("1");
  for (const n of ["codex-idle", "codex-working", "codex-limit", "muse-idle", "muse-billing", "shell-after-crash"]) expect(menu(codex, n)).toBeNull();
  for (const n of ["codex-update-menu", "codex-trust-menu", "muse-idle"]) { expect(menu(muse, n)).toBeNull(); expect(menu(claude, n)).toBeNull(); }
});

test("Claude's unnumbered folder-trust and Bypass Permissions screens get no answer", () => {
  for (const n of ["claude-trust-folder", "claude-bypass-warning"]) expect([n, menu(claude, n)]).toEqual([n, null]);
});

test("a limit notice marks the account limited, only on its own agent's screen", () => {
  const gate = (agent: string, state = "idle") => ({ agent, state, since: NOW - 3600, lastOutput: NOW - 3600, now: NOW, silentMin: 10 });
  const cx = scan(screen("codex-limit"), gate("codex"));
  expect(cx?.notice).toMatch(/hit your usage limit/);
  expect(cx?.reset).toBe(Math.floor(new Date(2026, 11, 6, 14, 39).getTime() / 1000));
  expect(scan(screen("codex-limit"), gate("claude"))).toBeNull();
  expect(scan(screen("muse-billing"), gate("muse"))?.kind).toBe("credits");
  expect(scan(screen("muse-billing"), gate("codex"))).toBeNull();
});

test("a crash back to the shell: the walk sees no agent, so the member reads idle and never working", () => {
  expect(read(screen("shell-after-crash"), "none")).toBe("idle");
  expect(read(screen("shell-after-crash"), "none", { out: NOW - 1 })).toBe("idle");
  expect(read(screen("shell-after-crash"), "unknown")).toBe("unknown");
});
