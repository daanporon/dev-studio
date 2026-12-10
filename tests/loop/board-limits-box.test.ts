// show-account-usage-limits U2: an opened account's Limits box and the "no 5-hour limit" cell, rendered on the
// real page from rows shaped like the two probed usage answers (fake values), and the reader behind them.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";
import { limitsOf } from "../../bin/board/board-data.ts";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const lim = (id: string, label: string, window: string, used_pct: number | null, resets_at: number | null) => ({ id, label, window, used_pct, resets_at });
const stored = (...limits: object[]) => limitsOf(JSON.stringify({ state: "reported", limits, at: now - 60 }));
const ULTRA = stored(lim("weekly_all", "7-day · all models", "weekly", 55, now + 3 * 86400), lim("weekly_scoped:fable", "7-day · Fable", "weekly", 100, now + 3 * 86400));
const MAX = stored(lim("session", "5-hour", "session", 100, now - 600), lim("weekly_all", "7-day · all models", "weekly", 42, now + 86400),
  lim("weekly_scoped:fable", "7-day · Fable", "weekly", 1, null));
const account = (name: string, over: object) => ({ agent: "claude", account: name, label: name, plan: "Ultra", disabled: false, limited: false,
  session_pct: null, weekly_pct: 55, session_reset: null, weekly_reset: now + 86400, note: "", users: [], users_other: 0, skills: null,
  resets: { state: "unknown" }, ...over });
const board = (...accounts: object[]) => ({ ...JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8")), project: "fixture", page_version: "v1",
  as_of: { accounts: now }, accounts_summary: { total: accounts.length, free: accounts.length, limited: [], near: [], level: "ok" }, accounts });
// One opened account at a time: its closed row's text and its detail panel.
const opened = async (a: object) => {
  const r = await mount(board(a));
  try {
    expect(r.errors).toEqual([]);
    const row = r.root.querySelector(".arow:not(.head)")!, detail = r.root.querySelector(".ainfo")!;
    const box = [...detail.querySelectorAll(".box")].find((b: any) => b.querySelector("h3").textContent.startsWith("Limits")) as any;
    return { row: row.textContent!, head: box?.querySelector("h3").textContent as string | undefined, lines: box ? [...box.querySelectorAll(".ai-limit")].map((l: any) => l.textContent.replace(/\s+/g, " ")) : [] };
  } finally { await r.window.happyDOM.close(); }
};

test("an Ultra account: the Fable line with its percent left and reset, and no 5-hour limit in the row", async () => {
  const u = await opened(account("ultra", { limits: ULTRA }));
  expect(u.head).toMatch(/^Limitsas of \d\d:\d\d$/);
  expect(u.lines).toHaveLength(2);
  expect(u.lines[0]).toMatch(/^7-day · all models45% leftresets \d\d:\d\d · in 3 days$/);
  expect(u.lines[1]).toMatch(/^7-day · Fable0% leftresets \d\d:\d\d · in 3 days$/);
  expect(u.row).toContain("no 5-hour limit");
  expect(u.row).not.toContain("usage unknown");
});

test("a passed reset says so with no percentage; a session limit keeps today's words", async () => {
  const m = await opened(account("max", { plan: "Max", limits: MAX }));
  expect(m.lines[0]).toMatch(/^5-hourreset since \d\d:\d\d · new figure on the next check$/);
  expect(m.lines[1]).toContain("58% left");
  expect(m.lines[2]).toBe("7-day · Fable99% left");
  expect(m.row).toContain("usage unknown");
  expect(m.row).not.toContain("no 5-hour limit");
});

test("a `-` row has no Limits box and reads as before; so do not_reported and an empty list", async () => {
  for (const limits of [limitsOf(null), limitsOf("-"), limitsOf('{"state":"not_reported"}')]) {
    const n = await opened(account("none", { limits }));
    expect(n.head).toBeUndefined();
    expect(n.row).toContain("usage unknown");
    expect(n.row).not.toContain("no 5-hour limit");
  }
  expect((await opened(account("empty", { limits: stored() }))).head).toBeUndefined();
});

test("limitsOf reads a bad value as unknown, never as no limits", () => {
  for (const v of [undefined, null, "-", "{", "7", '{"state":"reported"}', '{"state":"reported","limits":[1]}', '{"state":"other"}']) expect(limitsOf(v).state).toBe("unknown");
  expect(limitsOf('{"state":"unknown","reason":"malformed"}').reason).toBe("malformed");
});

test("Settings: the 5-hour cell reads no 5-hour limit for an Ultra-shaped row, not for a Max-shaped one", async () => {
  const r = await mount(board(account("ultra", { limits: ULTRA }), account("max", { plan: "Max", limits: MAX })));
  try {
    r.root.querySelector("#accounts")!.querySelector(".amanage")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    const cells = [...r.root.querySelectorAll('.acct-pane [data-l="5-hour"]')].map((c: any) => c.textContent);
    expect(cells).toEqual(["no 5-hour limit", "usage unknown"]);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});
