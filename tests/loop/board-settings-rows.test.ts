// board-settings-rows.test.ts — the one setting row every Settings page draws (DESIGN.md, "Setting row"): a title made
// from the key, the key, the meaning without plan names, the control, and one status line that says where a value
// that is not the default comes from, with undo and reset. The real page runs in happy-dom on a Review fixture.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./board-mount";
import { actions, control, keys, ROOT, row, settingsPage, status } from "./board-settings-dom";

const AT = 1765800000;
const LIMITS = [
  { group: "Review", key: "review_rounds", comment: "how many rounds (review-plan U3: per unit; KTD4)", value: "3", source: "default", env: "" },
  { group: "Review", key: "pr_stale_min", comment: "minutes before a PR reads stale", value: "45", source: "override", env: "",
    changed: { id: 7, by: "board", at: AT, from: "30", undo: true } },
  { group: "Review", key: "review_model", comment: "[host] who reviews", value: "opus", source: "env", env: "DS_LIMIT_REVIEW_MODEL" },
];

async function start() {
  const p = await settingsPage({ hash: "#settings/review", limits: { limits: LIMITS, groups: ["Review"], group_slugs: { Review: "review" } } });
  const posts: any[] = [];
  const base = p.w.fetch;
  p.w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  await until(() => row(p.doc, "review_model"));
  return { ...p, posts };
}

test("a default row has no status line; an override says so, who changed it, and offers undo and reset", async () => {
  const p = await start();
  try {
    expect(keys(p.doc)).toEqual(["review_rounds", "pr_stale_min", "review_model"]);
    expect(status(p.doc, "review_rounds")).toBeNull();
    expect(row(p.doc, "review_rounds").classList.contains("over")).toBe(false);
    const over = row(p.doc, "pr_stale_min");
    expect(over.classList.contains("over")).toBe(true);
    expect(status(p.doc, "pr_stale_min")).toMatch(/^override · changed by board \S+ \S+ /);
    expect(actions(p.doc, "pr_stale_min")).toEqual(["undo", "reset"]);
    await p.click(over.querySelector(".srow-undo"));
    await p.click(over.querySelector(".srow-reset"));
    expect(p.posts.map((x) => x.body)).toEqual([{ project: "p", key: "pr_stale_min", undo: 7 }, { project: "p", key: "pr_stale_min", value: null }]);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
});

test("an env row is read-only and names the env var that sets it", async () => {
  const p = await start();
  try {
    expect(control(p.doc, "review_model")).toBeNull();
    expect(row(p.doc, "review_model").querySelector(".srow-ctl code").textContent).toBe("opus");
    expect(status(p.doc, "review_model")).toBe("env — set by env var DS_LIMIT_REVIEW_MODEL");
    expect(actions(p.doc, "review_model")).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
});

test("a row reads as a title, its key, and its meaning without plan or unit names", async () => {
  const p = await start();
  try {
    const text = (key: string, sel: string) => row(p.doc, key).querySelector(sel)?.textContent ?? null;
    expect([text("review_rounds", ".srow-title"), text("review_rounds", ".srow-key"), text("review_rounds", ".srow-mean")]).toEqual(["Review rounds", "review_rounds", "how many rounds (per unit)"]);
    expect(text("pr_stale_min", ".srow-title")).toBe("PR stale (min)");
    expect(text("review_model", ".srow-mean")).toBe("who reviews");   // the [host] tag is the page's to say, not the meaning's
    expect(row(p.doc, "review_rounds").getAttribute("role")).toBe("listitem");
    expect(p.doc.querySelector("#settings .srows").getAttribute("role")).toBe("list");
  } finally { await p.w.happyDOM.close(); }
});

test("the old table is gone: the only lim class left is the multi-value control inside a row", () => {
  const page = readFileSync(join(ROOT, "web/board.html"), "utf8");
  const used = new Set([...page.matchAll(/(?:\.|class=["'`][^"'`]*?\b)(lim(?:-[a-z]+)?)\b/g)].map((m) => m[1]));
  expect([...used].sort()).toEqual(["lim-multi"]);
});
