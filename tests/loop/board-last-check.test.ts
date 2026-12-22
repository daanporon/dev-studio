// Defects the last check of the board and the chat found: sections forgotten on a reload, rows that open by click only,
// and a picked blocking tab under 4.5:1. The real page mounted in happy-dom on a fixture board.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const squad = (over: any = {}) => ({ label: "fixture", topic: "alpha", name: "Alpha work", status: "running", display_status: "implementing", topic_plan: null, plans: [], members: [], units: [], ...over });
const archived = { label: "fixture", topic: "old", framing: "an old one", progress: { total: 1, done: 1 }, prs: [], plans: [], closed_at: "2026-01-02T00:00:00Z" };
const board = (sq: any = {}, over: any = {}) => ({ ...empty, project: "fixture", projects: [{ label: "fixture" }], squads: [squad(sq)], archived: [archived], needs_you: [], ...over });

async function open(b: any, stored: Record<string, any> = {}) {
  const r = await mount(b, false, {}, (w) => { for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, JSON.stringify(v)); });
  const w = r.window, doc = w.document;
  const q = (sel: string) => doc.querySelector(sel) as any, qa = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  const key = (el: any, k: string) => el.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const openSquad = async () => { q('[id="sq-fixture/alpha"] .caret').click(); await until(() => q('[id="sqd-fixture/alpha"] .detail') !== null); };
  return { w, q, qa, key, openSquad, close: () => w.happyDOM.close() };
}

for (const [id, name] of [["events", "Event log"], ["archived", "Archived squads"]]) {
  test(`${name} is remembered open and closed after a reload`, async () => {
    let t = await open(board());
    let stored: any = null;
    try {
      const d = await until(() => t.q("#" + id));
      expect(d.open).toBe(false);
      d.open = true; d.dispatchEvent(new t.w.Event("toggle"));
      stored = await until(() => t.w.localStorage.getItem("b:" + id));
    } finally { t.close(); }
    expect(JSON.parse(stored)).toBe(true);
    t = await open(board(), { ["b:" + id]: true });
    try {
      const d = await until(() => t.q("#" + id));
      expect(d.open).toBe(true);
      d.open = false; d.dispatchEvent(new t.w.Event("toggle"));
      await until(() => t.w.localStorage.getItem("b:" + id) === "false");
    } finally { t.close(); }
  });
}

for (const [what, over, sel] of [
  ["a plan", { plans: [{ name: "the-plan.md", markdown: "# Made up", mtime: 1 }] }, '.docs[data-docs="plans"] .plan'],
  ["the debrief", { debrief: "# Made up" }, '.docs[data-docs="debrief"] .plan'],
  ["the try it page", { try_it: { markdown: "# Made up", mtime: 1 } }, '.docs[data-docs="tryit"] .plan'],
] as const) for (const k of ["Enter", " "]) {
  test(`${what} opens from the keyboard with ${k === " " ? "Space" : k}`, async () => {
    const t = await open(board(over));
    try {
      await t.openSquad();
      const row = await until(() => t.q(sel));
      expect(row.getAttribute("role")).toBe("button");
      expect(row.getAttribute("tabindex")).toBe("0");
      t.key(row, "a");
      expect(t.qa(".doc-modal").length).toBe(0);
      t.key(row, k);
      await until(() => t.qa(".doc-modal").length === 1);
    } finally { t.close(); }
  });
}

test("a key on the menu button inside an approved plan's row does not open the plan", async () => {
  const t = await open(board({ plans: [{ name: "the-plan.md", markdown: "# Made up", mtime: 1, approved: true }] }));
  try {
    await t.openSquad();
    const btn = await until(() => t.q(".plan-menu-btn"));
    t.key(btn, "Enter");
    await new Promise((r) => setTimeout(r, 100));
    expect(t.qa(".doc-modal").length).toBe(0);
  } finally { t.close(); }
});

test("an open question's row is a button that opens the question with Enter", async () => {
  const need = { id: "q1", label: "fixture", squad: "alpha", kind: "question", title: "Which colour?", text: "Which colour?", from: "lead", age_min: 5, choices: [], options: [] };
  const t = await open(board({ questions: [{ id: "q1", question: "Which colour?", title: "Which colour?", asker: "lead", age_min: 5 }] }, { needs_you: [need] }));
  try {
    await t.openSquad();
    const row = await until(() => t.q(".qrow"));
    expect(row.getAttribute("role")).toBe("button");
    expect(row.getAttribute("tabindex")).toBe("0");
    const before = t.qa(".modal").length;
    t.key(row, "Enter");
    await until(() => t.qa(".modal").length === before + 1);
  } finally { t.close(); }
});

test("a question that cannot be opened is no tab stop", async () => {
  const t = await open(board({ questions: [{ question: "Which colour?", title: "Which colour?", asker: "lead" }] }));
  try {
    await t.openSquad();
    const row = await until(() => t.q(".qrow"));
    expect(row.getAttribute("role")).toBeNull();
    expect(row.getAttribute("tabindex")).toBeNull();
  } finally { t.close(); }
});

const card = (over: any = {}) => ({ id: "n1", project: "fixture", squad: "alpha", text: "a made-up text", title: "a made-up card", age_min: 660, left_min: 60, ...over });

test("a squad's card count opens the squad from the keyboard, and its cards are read and dismissed there", async () => {
  const t = await open(board({ cards: [card(), card({ id: "n2", title: "another card", left_min: null })] }));
  try {
    const posts: any[] = [], base = t.w.fetch.bind(t.w);
    t.w.fetch = async (url: string, init?: any) => {
      if (init?.method !== "POST") return base(url, init);
      posts.push({ url, ...JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const mark = await until(() => t.q(".sqcards"));
    expect(mark.getAttribute("tabindex")).toBe("0");
    expect(mark.textContent).toBe("2");
    t.key(mark, "Enter");
    await until(() => t.qa(".sqcard").length === 2);
    expect(t.q(".sqcardbox h3").textContent).toContain("With its Lead");
    expect(t.qa(".sqcard .moves").map((e) => e.textContent)).toEqual(["moves to Needs you in 60m", "stays here while the squad is suspended or on hold"]);
    const dismiss = t.q(".sqcard button");
    expect([dismiss.tagName, dismiss.textContent]).toEqual(["BUTTON", "Dismiss"]);
    dismiss.click();
    await until(() => t.qa(".sqcard").length === 1);
    expect(posts).toEqual([{ url: "api/answer", project: "fixture", topic: "_studio", id: "n1", answer: "" }]);
  } finally { t.close(); }
});

test("a card that moved to Needs you says how long its Lead has had it", async () => {
  const need = { id: "n1", label: "fixture", squad: "_studio", card_squad: "alpha", kind: "studio", title: "a made-up card", text: "a made-up text", age_min: 5, lead_had_min: 780 };
  const t = await open(board({}, { needs_you: [need] }));
  try {
    const row = await until(() => t.q("#needs + .qlist .qnote"));
    expect(row.querySelector(".l1").textContent).toContain("its Lead has had it 13h");
  } finally { t.close(); }
});

test("the Exposed count opens its squad from the keyboard", async () => {
  const t = await open(board({ exposed_summary: { open: 1, down: 0 } }));
  try {
    const cell = await until(() => t.q('[id="sq-fixture/alpha"] .c-open[role="button"]'));
    expect(cell.getAttribute("tabindex")).toBe("0");
    t.key(cell, "Enter");
    await until(() => t.q('[id="sq-fixture/alpha"] .caret').getAttribute("aria-expanded") === "true");
  } finally { t.close(); }
});

test("an older brief opens from the keyboard", async () => {
  const t = await open(board({}, { briefing_schedule: null, briefings: [{ date: "2026-01-09", markdown: "Made up" }, { date: "2026-01-08" }] }), { "b:briefs": true });
  try {
    // The row's controls are native buttons: a browser turns Enter and Space on them into a click.
    const prev = await until(() => t.q('button[data-brief="prev"]:not([disabled])'));
    expect(prev.tabIndex).toBe(0);
    prev.click();
    await until(() => t.qa('button[data-brief="latest"]').length === 1);
  } finally { t.close(); }
});

const proposalNeed = (over: any) => ({ label: "fixture", squad: "alpha", kind: "approval", id: null, proposal_id: "c1", title: "Start squad made-up?", titled: true, text: "Proposed squad: made-up", choices: [], options: [], command: over.command,
  proposal: { id: "c1", proposal_id: "c1", topic: "made-up", framing: "Made up.", from: "thinker", type: "feature", start: null, ...over } });
for (const [what, need] of [
  ["a held row", { id: "h1", label: "fixture", squad: "alpha", kind: "held", title: "2 held while you were away" }],
  ["a Studio question's row", { id: "s1", label: "fixture", squad: "_studio", kind: "question", title: "Which colour?", text: "Which colour?", choices: [], options: [] }],
  ["a proposal's row", proposalNeed({ repo_ok: true })],
  ["the row of a proposal that is starting", proposalNeed({ repo_ok: true, starting: true })],
  ["the row of another repo's proposal", proposalNeed({ repo_ok: false, command: "approve-fix.sh fixture alpha c1" })],
] as const) for (const k of ["Enter", " "]) {
  test(`${what} in Needs you opens from the keyboard with ${k === " " ? "Space" : k}`, async () => {
    const t = await open(board({}, { needs_you: [need] }));
    try {
      const row = await until(() => t.q('.qnote[role="button"][tabindex="0"]'));
      const before = t.qa(".modal, .overlay, [role=dialog]").length;
      t.key(row, k);
      await until(() => t.qa(".modal, .overlay, [role=dialog]").length > before);
    } finally { t.close(); }
  });
}
test("a key on a button inside a proposal's row does not open the row", async () => {
  const t = await open(board({}, { needs_you: [proposalNeed({ repo_ok: true })] }));
  try {
    const btn = await until(() => t.q(".qnote button"));
    const before = t.qa(".modal, .overlay, [role=dialog]").length;
    t.key(btn, "Enter");
    await new Promise((r) => setTimeout(r, 100));
    expect(t.qa(".modal, .overlay, [role=dialog]").length).toBe(before);
  } finally { t.close(); }
});
test("the testing squad chip does not show a pointer cursor", async () => {
  const t = await open(board({ type: "testing" }));
  try {
    await t.openSquad();
    await until(() => t.qa('.dbar .chip[title="A testing squad"]').length === 1);
    // The mounted page has no stylesheet: put the page's own chip rules in, and let the cascade decide.
    const css = readFileSync(join(ROOT, "web/board.html"), "utf8").split("\n").filter((l) => /^(\.chip|\.dbar (span)?\.chip)\{/.test(l)).join("\n");
    const style = t.w.document.createElement("style");
    style.textContent = css; t.w.document.head.appendChild(style);
    expect(t.w.getComputedStyle(t.q('.dbar .chip[title="A testing squad"]')).cursor).toBe("default");
  } finally { t.close(); }
});

test("a picked tab of a blocking question reads at 4.5:1 or more", () => {
  const page = readFileSync(join(ROOT, "web/board.html"), "utf8");
  const vars = (name: string) => page.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))![1];
  const color = (sel: string, prop: string) => {
    const all = [...page.matchAll(new RegExp(`(?:^|\\n)${sel.replace(/\./g, "\\.")}\\{([^}]*)\\}`, "g"))].map((m) => m[1].match(new RegExp(`(?:^|;)${prop}:([^;]+)`))?.[1]).filter(Boolean);
    return all.pop();
  };
  const hex = (v: string) => (v.startsWith("var(") ? vars(v.slice(6, -1)) : v);
  const lum = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
  const fg = hex(color(".tab.on.blk", "color") ?? color(".tab.blk", "color")!), bg = hex(color(".tab.on", "background")!);
  expect((lum(fg) + 0.05) / (lum(bg) + 0.05)).toBeGreaterThanOrEqual(4.5);
});
