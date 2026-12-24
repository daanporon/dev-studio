// U289: the real board page rendered in a DOM, plus a tag-balance check over every html`` template.
// Why: #587's AccountDetail left two divs open; htm then returns its raw build array, React throws error #31
// only when an account row is opened, and the grep-only tests/board-page.sh let it (and #561's Details) ship.
//   1. render: web/board.html's own script runs in happy-dom on the pinned React/htm builds (no network), fed a
//      fixture board.json; every openable thing (aria-expanded rows, closed <details>) is opened, and nothing may
//      throw or console.error. It names no project, account or squad.
//   2. balance: each html`…` literal is parsed with the real htm; an unclosed tag makes htm return
//      ["tag", props, …children] instead of an element, which is what this flags (with the template's line).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount as mountPage, type Run } from "./board-mount";
import { BACKEND_NAMES } from "../../bin/backend/registry.ts";
import { unitLinks } from "../../bin/board/unit-links.ts";

const root = join(import.meta.dir, "../..");
const page = readFileSync(join(root, "web/board.html"), "utf8");
const nm = (p: string) => readFileSync(join(root, "node_modules", p), "utf8");
const scriptStart = page.indexOf("<script>\n") + "<script>\n".length;
const pageScript = page.slice(scriptStart, page.indexOf("</script>", scriptStart));

// ---- the fixture: one account with a usable free-reset grant, a used one, a disabled one; no emails, no tokens.
const now = Math.floor(Date.now() / 1000);
const grant = { id: "g1", label: "Weekly reset", refills: ["weekly"], total: 2, left: 1, use_by: now + 86400 * 5, usable_now: true };
const account = (over: any) => ({
  agent: "claude", account: "acct-a", label: "acct-a", plan: "max", disabled: false, limited: false, session_pct: 40, weekly_pct: 20,
  session_reset: now + 3600, weekly_reset: now + 86400, note: "", users: [], users_other: 0, skills: "ok", ...over,
});
// board-empty.json is a real `board.sh --json` over an empty state root; the accounts are the fixture's.
const board = {
  ...JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8")),
  project: "fixture", page_version: "v1", as_of: { accounts: now },
  accounts_summary: { total: 3, free: 3, limited: [], near: [], level: "ok" },
  accounts: [
    account({ resets: { state: "reported", count: 1, first_use_by: grant.use_by, grants: [grant] }, reset_last: { outcome: "used", at: now - 600, detail: "ok" } }),
    account({ account: "acct-b", label: "acct-b", resets: { state: "reported", count: 0, grants: [] } }),
    account({ agent: "codex", account: "acct-c", label: "acct-c", disabled: true, resets: { state: "not_reported" } }),
  ],
};

const mount = (b: any = board, open = true) => mountPage(b, open);

test("the board page renders and every openable row and details opens without an error", async () => {
  const r = await mount();
  try {
    expect(r.root.children.length).toBeGreaterThan(0);
    expect(r.opened).toBeGreaterThan(0);
    // An opened account shows its detail panel (the #587 regression: opening one blanked the page).
    expect(r.root.querySelector(".ainfo")).not.toBeNull();
    expect(r.errors).toEqual([]);
    expect(r.root.textContent!.length).toBeGreaterThan(0);
  } finally { await r.window.happyDOM.close(); }
});

// ---- ds-doctor U13, doctor-settings-page U1: Doctor lives in Settings; a failing host puts a dot on the Settings button.
const ck = (check: string, status: string, fix = "") => ({ check, status, detail: check + " " + status, fix });
const settingsBtn = (r: Run) => [...r.root.querySelectorAll("button")].find((x: any) => /Settings/.test(x.textContent) && x.classList.contains("set-open"))! as any;
test("Doctor is a Settings tab: no section or tile on the main page, a red dot on ⚙ and the Doctor entry, which shows fails, fixes and all N checks", async () => {
  const db = { ...board, doctor: { open: null, stuck: null, hosts: [
    { host: "main", age_s: 5, request: 1, failed: null, checks: [ck("git", "pass"), ck("tmux", "warn", "install tmux")] },
    { host: "mac", age_s: 720, request: 1, failed: null, checks: [ck("disk", "fail", "free space: remove old worktrees"), ck("git", "pass")] },
  ] } };
  const r = await mount(db, false);
  try {
    expect(r.errors).toEqual([]);
    expect(r.root.querySelector("#doctor")).toBeNull();
    expect([...r.root.querySelectorAll(".tile")].some((x: any) => /Doctor/.test(x.textContent))).toBe(false);
    const btn = settingsBtn(r);
    expect(btn.querySelector(".set-dot.crit")).not.toBeNull();
    expect(btn.getAttribute("title")).toContain("Doctor: mac disk failing");
    btn.click();
    expect(r.window.location.hash).toBe("#settings");
    for (let k = 0; k < 40 && !r.window.document.querySelector("#settings .set-tab .set-dot"); k++) await new Promise((res) => setTimeout(res, 25));
    const entry = r.window.document.querySelector("#settings .set-tab .set-dot.crit").parentElement;
    expect(entry.textContent).toBe("Doctor");
    entry.click();
    for (let k = 0; k < 40 && !r.window.document.querySelector("#settings .doc-pane"); k++) await new Promise((res) => setTimeout(res, 25));
    const tab = r.window.document.querySelector("#settings .set-tab.on");
    expect(tab.textContent).toBe("Doctor");
    const t = r.window.document.querySelector("#settings .doc-pane").textContent;
    expect(t).toContain("2 hosts: 1 fail, 1 warn");
    expect(t).toContain("FAIL");
    expect(t).toContain("fix: free space: remove old worktrees");
    expect(t).not.toContain("git pass");
    expect(t).toContain("all 2 checks");
    expect(t).toContain("12 min ago");
    expect(t).toContain("Check now");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("with every doctor check passing the Settings button has no dot and opens Settings at General", async () => {
  const db = { ...board, doctor: { open: null, stuck: null, hosts: [{ host: "main", age_s: 5, request: 1, failed: null, checks: [ck("git", "pass")] }] } };
  const r = await mount(db, false, { "api/limits": { limits: [], groups: [] } });
  try {
    const btn = settingsBtn(r);
    expect(btn.querySelector(".set-dot")).toBeNull();
    btn.click();
    expect(r.window.location.hash).toBe("#settings");
    for (let k = 0; k < 40 && !r.window.document.querySelector("#settings .set-tab.on"); k++) await new Promise((res) => setTimeout(res, 25));
    expect(r.window.document.querySelector("#settings .set-tab.on").textContent).toBe("General");
  } finally { await r.window.happyDOM.close(); }
});

// ---- U6: every Flow card opens a details window. Squads: one on the board (with the unit "live"), the rest gone.
const flowCard = (over: any) => ({ key: "fixture/gone/x", project: "fixture", squad: "gone", slug: "x", stage: "building", pr: null, needs_you: false, ask: null, stuck: false, slow: false, group: null, in_stage_s: 60, ...over });
const flowBoard = {
  ...board,
  squads: [{ label: "fixture", topic: "live", status: "running", members: [], display_status: "running", units: [{ slug: "u-live", state: "done", title: "A live unit", deps: [], dependents: [], ext_deps: [] }] }],
  flow: {
    ...board.flow,
    cards: [
      flowCard({ key: "fixture/gone/b1", slug: "b1", stage: "building", pr: { num: 7, url: "https://example.test/pull/7" } }),
      flowCard({ key: "fixture/gone/n1", slug: "n1", stage: "needs_you", needs_you: true, ask: "fixture/gone/q1" }),
    ],
    merged: [
      { key: "fixture/live/u-live", project: "fixture", squad: "live", slug: "u-live", focus: "muted", pr: 5, pr_url: "https://example.test/pull/5", at: now - 600, took_s: 5400 },
      { key: "fixture/gone/m1", project: "fixture", squad: "gone", slug: "m1", pr: 6, pr_url: "https://example.test/pull/6", at: now - 1200, took_s: 3600 },
    ],
  },
};
test("paused-in-swimlanes: the lane header counts paused apart, its paused group starts folded, an unfolded dim card says why and for how long", async () => {
  const pz = (slug: string) => flowCard({ key: "fixture/gone/" + slug, slug, stage: "building", group: "paused", paused: true, paused_s: 90000, note: "paused by you" });
  const pb = { ...flowBoard, flow: { ...flowBoard.flow, cards: [flowCard({ key: "fixture/gone/w1", slug: "w1", stage: "building", group: "coding" }), pz("p1"), pz("p2")],
    counts: { ...flowBoard.flow.counts, building: 1, pr_open: 0, needs_you: 0, merging: 0, queued: 0, paused: 2 } } };
  const r = await mount(pb, false);
  const doc = r.window.document;
  try {
    doc.getElementById("flow").open = true;
    await new Promise((x) => setTimeout(x, 30));
    expect(doc.querySelector("#flow-col-building h4")?.textContent).toContain("1 · 2 paused");
    expect(doc.querySelector("#flow small")?.textContent).toContain("2 paused");
    const g = doc.querySelector('#flow-col-building [data-group="paused"]') as any;
    expect(g.querySelector(".fgl").textContent).toBe("▸ paused");
    expect(g.querySelectorAll(".fcard").length).toBe(0);
    g.querySelector(".fgrp").dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    const c = doc.querySelector('#flow-col-building [data-group="paused"] .fcard.paused') as any;
    expect(c).not.toBeNull();
    expect(c.querySelector(".m").textContent).toContain("paused by you");
    expect(c.querySelector(".m").textContent).toContain("25h");
  } finally { r.window.close?.(); }
});
test("a unit that waits on GitHub PRs: its card sits under 'waiting on other work', and its window links each PR with a ✓ once merged", async () => {
  const ext_deps = [
    { ref: "acme/app#12", status: "open", url: "https://github.com/acme/app/pull/12" },
    { ref: "acme/app#13", status: "merged", url: "https://github.com/acme/app/pull/13" },
    { ref: "peer/api", status: "planned" },
  ];
  const r = await mount({ ...flowBoard,
    squads: [{ ...flowBoard.squads[0], units: [{ slug: "u-wait", state: "blocked", title: "A waiting unit", deps: [], dependents: [], ext_deps }] }],
    flow: { ...flowBoard.flow, merged: [], cards: [flowCard({ key: "fixture/live/u-wait", squad: "live", slug: "u-wait", stage: "queued", group: "waiting on other work", note: "waits on acme/app#12, peer/api" })],
      counts: { ...flowBoard.flow.counts, building: 0, pr_open: 0, needs_you: 0, merging: 0, queued: 1, paused: 0 } } }, false);
  const doc = r.window.document;
  const click = async (el: any) => { el.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  try {
    doc.getElementById("flow").open = true;
    await new Promise((x) => setTimeout(x, 30));
    const group = '#flow-col-queued [data-group="waiting on other work"]';
    await click([...doc.querySelectorAll("#flow-col-queued button")].find((b: any) => b.textContent.includes("not ready"))); // the fold starts closed
    expect(doc.querySelector(group + " .fgl").textContent).toBe("on other work");
    expect(doc.querySelector(group + " .fcard").textContent).toContain("waits on acme/app#12, peer/api");
    await click(doc.querySelector(group + " .fcard"));
    const lines = [...doc.querySelectorAll(".ud-waits li")] as any[];
    expect(lines.map((l) => l.textContent.replace(/\s+/g, " ").trim())).toEqual(["acme/app#12 · open", "✓ acme/app#13", "peer/api · planned"]);
    expect(lines.map((l) => l.querySelector("a")?.getAttribute("href") ?? null)).toEqual(["https://github.com/acme/app/pull/12", "https://github.com/acme/app/pull/13", null]);
  } finally { await r.window.happyDOM.close(); }
});
test("every Flow card opens a details window; a PR number opens the PR, not the window", async () => {
  const r = await mount(flowBoard, false);
  const w = r.window, doc = w.document;
  const opened: string[] = [];
  w.open = (u: string) => { opened.push(u); };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  const card = (slug: string) => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t .tn").textContent.trim() === slug) as any;
  const close = async () => { const b = doc.querySelector(".ud-close"); if (b) await click(b); };
  try {
    doc.getElementById("flow").open = true;
    await new Promise((x) => setTimeout(x, 30));
    // every card, merged included, is a button that opens a dialog
    for (const slug of ["b1", "n1", "u-live", "m1"]) { expect(card(slug).getAttribute("role")).toBe("button"); expect(card(slug).tabIndex).toBe(0); }
    // 1. merged card of a squad on the board: that unit's UnitDetails
    await click(card("u-live"));
    expect(doc.querySelector(".ud-title")?.textContent).toBe("A live unit");
    await close();
    // 2. merged card of a closed squad: FlowCardDetails with the PR link, merged ago and took
    await click(card("m1"));
    expect(doc.querySelector(".fcd")).not.toBeNull();
    expect(doc.querySelector(".fcd-pr a")?.getAttribute("href")).toBe("https://example.test/pull/6");
    expect(doc.querySelector(".fcd-merged")?.textContent).toContain("ago");
    expect(doc.querySelector(".fcd-took")?.textContent).toBe("1h");
    expect(doc.querySelector(".fcd-gone")?.textContent).toContain("no longer on the board");
    expect(doc.querySelector(".fcd-answer")).toBeNull();
    await close();
    // 3. Building card of a gone squad opens the window, not the PR
    await click(card("b1"));
    expect(doc.querySelector(".fcd-stage")?.textContent).toBe("building");
    expect(opened).toEqual([]);
    await close();
    // 4. Needs-you card of a gone squad: Answer
    await click(card("n1"));
    expect(doc.querySelector(".fcd-answer")).not.toBeNull();
    await close();
    // 5. a click on #num opens the PR and not the window (open card and merged card)
    for (const slug of ["b1", "m1"]) { await click(card(slug).querySelector("a")); expect(doc.querySelector(".ud")).toBeNull(); }
    // 6. Enter on a focused merged card opens the window
    card("m1").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    expect(doc.querySelector(".fcd")).not.toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// U291: a member row's button reads Inbox (with its unread count) and opens a panel titled Inbox · <member>.
test("a member with 2 unread messages shows 'Inbox 2' and opens the 'Inbox · <member>' panel", async () => {
  const member = { role: "thinker", label: "thinker", wt: "/w/thinker", state: "idle", unread: 2, reply_due: 0 };
  const squad = { label: "fixture", topic: "one", type: "feature", autonomy: "orchestration", ship_mode: "ce-pipeline", display_status: "working", display_key: "working", phase: "build", status: "active", members: [member], units: [], questions: [] };
  const r = await mount({ ...board, squads: [squad] });
  try {
    const doc = r.window.document;
    const btn = () => [...doc.querySelectorAll("button")].find((b: any) => /^Inbox/.test(b.textContent.trim()));
    const until = async (f: () => any) => { for (let k = 0; k < 40 && !f(); k++) await new Promise((res) => setTimeout(res, 25)); };
    await until(() => doc.querySelector(".row.squad"));
    const sq = doc.querySelector(".row.squad");
    sq.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await until(btn);
    expect(btn()).toBeTruthy();
    expect(btn().textContent.trim()).toBe("Inbox 2");
    expect(btn().getAttribute("title")).toBe("Messages sent to thinker, newest first (view only: nothing is marked read)");
    btn().dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await until(() => doc.querySelector(".mhd"));
    expect(doc.querySelector(".mhd").textContent).toContain("Inbox · thinker");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// ---- board-start-squad-box U1: the Start squad dialog.
async function startDialog(reply: (body: any) => any, b: any = board) {
  const r = await mount(b, false);
  const w = r.window, doc = w.document, posts: any[] = [];
  w.fetch = async (url: string, init?: any) => {
    if (String(url) !== "api/request") return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    const body = JSON.parse(init.body); posts.push(body);
    const x = await reply(body);
    return { ok: x.status < 400, status: x.status, json: async () => x.body, text: async () => JSON.stringify(x.body) };
  };
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const set = async (sel: string, v: string, ev = "input") => { const el = doc.querySelector(sel); el.value = v; el.dispatchEvent(new w.Event(ev, { bubbles: true })); await wait(); };
  const btn = (re: RegExp) => [...doc.querySelectorAll("button")].find((b: any) => re.test(b.textContent.trim())) as any;
  for (let k = 0; k < 80 && !btn(/^Start squad$/); k++) await wait(25); // a loaded host renders late
  await click(btn(/^Start squad$/));
  expect(doc.querySelector('[role="dialog"][aria-label="Start squad"]')).not.toBeNull();
  return { r, w, doc, posts, wait, click, set, btn, text: () => doc.querySelector(".start-text") };
}
const BRIEF = "Line one\n\n\tindented 'q' \"d\" $x `b` \\ é\n- bullet";
test("Start squad: a multi-line brief and the fields are one POST that keeps every newline; a second press does nothing", async () => {
  const d = await startDialog(async () => { await new Promise((x) => setTimeout(x, 60)); return { status: 202, body: { ok: true, id: 7 } }; });
  try {
    expect(d.text().getAttribute("maxlength")).toBeNull();
    await d.set(".start-text", BRIEF); await d.set(".start-slug", "my-topic");
    await d.set(".start-type", "feature", "change"); await d.set(".start-autonomy", "lfg", "change"); await d.set(".start-start", "plan", "change");
    expect(d.doc.querySelector(".start-count").textContent).toContain("4 lines");
    await d.click(d.btn(/^Send$/)); await d.click(d.btn(/^Sending…$/));
    d.text()?.dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    await d.wait(120);
    expect(d.posts).toEqual([{ project: "fixture", action: "start", text: BRIEF, slug: "my-topic", type: "feature", autonomy: "lfg", start: "plan", backend: "orca" }]);
    expect(d.doc.querySelector('[role="dialog"][aria-label="Start squad"]')).toBeNull();
    expect(d.doc.body.textContent).toContain("starting squad… my-topic (request #7)");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});
test("Reload instructions: the loop's answer is the toast, not a Studio request id", async () => {
  const r = await mount(board, false);
  const w = r.window, doc = w.document, posts: any[] = [];
  w.confirm = () => true;
  w.fetch = async (url: string, init?: any) => {
    if (String(url) !== "api/request") return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    posts.push(JSON.parse(init.body));
    const b = { ok: true, action: "reload", wishes: 3 };
    return { ok: true, status: 202, json: async () => b, text: async () => JSON.stringify(b) };
  };
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  try {
    const find = () => [...doc.querySelectorAll("button")].find((b: any) => /Reload dev-studio instructions/.test(b.getAttribute("title") || "")) as any;
    for (let k = 0; k < 80 && !find(); k++) await wait(25);
    find().dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(100);
    expect(posts).toEqual([{ project: "fixture", action: "reload" }]);
    expect(doc.body.textContent).toContain("asked the loop: 3 members re-read their instructions");
    expect(doc.body.textContent).not.toContain("asked the Studio");
  } finally { await w.happyDOM.close(); }
});
test("Start squad: empty, oversized and bad-slug texts say what is wrong and post nothing", async () => {
  const d = await startDialog(() => ({ status: 202, body: { id: 1 } }));
  try {
    await d.click(d.btn(/^Send$/));
    expect(d.doc.querySelector(".start-err")?.textContent).toBe("say what the squad should do: the text is empty");
    await d.set(".start-text", "x".repeat(32 * 1024 + 1));
    expect(d.doc.querySelector(".start-count")?.className).toContain("bad");
    await d.click(d.btn(/^Send$/));
    expect(d.doc.querySelector(".start-err")?.textContent).toBe("the text is 32769 bytes; the limit is 32 KiB (32768 bytes)");
    await d.set(".start-text", "ok"); await d.set(".start-slug", ".bad slug");
    await d.click(d.btn(/^Send$/));
    expect(d.doc.querySelector(".start-err")?.textContent).toBe("topic slug may only use letters, digits, . _ - and must not start with .");
    expect(d.posts).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});
test("Start squad: a 400 keeps the dialog and the text; testing disables Start and leaves it out", async () => {
  const d = await startDialog(() => ({ status: 400, body: { error: "the text has a control character on line 2" } }));
  try {
    await d.set(".start-text", "a\nb"); await d.set(".start-start", "plan", "change");
    await d.set(".start-type", "testing", "change");
    expect(d.doc.querySelector(".start-start").disabled).toBe(true);
    await d.click(d.btn(/^Send$/));
    expect(d.posts).toEqual([{ project: "fixture", action: "start", text: "a\nb", type: "testing", autonomy: "checkpoints", backend: "orca" }]);
    expect(d.doc.querySelector(".start-text").value).toBe("a\nb");
    expect(d.doc.body.textContent).toContain("not sent: the text has a control character on line 2");
    expect(d.btn(/^Send$/)).toBeTruthy();
    // Escape with text asks before discarding
    d.text().dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await d.wait();
    expect(d.doc.querySelector(".start-discard")?.textContent).toContain("Discard this brief?");
    await d.click(d.doc.querySelector(".start-discard-yes"));
    expect(d.doc.querySelector('[role="dialog"][aria-label="Start squad"]')).toBeNull();
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

// ---- the static check
// End of the template literal whose opening backtick is at `i`; `${…}` nests code, which nests templates.
function templateEnd(src: string, i: number): number {
  for (let k = i + 1; k < src.length; k++) {
    const c = src[k];
    if (c === "\\") k++;
    else if (c === "`") return k;
    else if (c === "$" && src[k + 1] === "{") k = exprEnd(src, k + 2);
  }
  throw new Error("unterminated template at offset " + i);
}
// Index of the `}` closing a `${` whose code starts at `i`.
function exprEnd(src: string, i: number): number {
  let depth = 1;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === "`") k = templateEnd(src, k);
    else if (c === '"' || c === "'") { for (k++; src[k] !== c; k++) if (src[k] === "\\") k++; }
    else if (c === "/" && src[k + 1] === "/") k = src.indexOf("\n", k);
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return k;
  }
  throw new Error("unterminated expression at offset " + i);
}
// The literal pieces of a template body (between its backticks) split at each top-level `${…}`.
function pieces(body: string): string[] {
  const out: string[] = []; let from = 0;
  for (let k = 0; k < body.length; k++) {
    if (body[k] === "\\") k++;
    else if (body[k] === "$" && body[k + 1] === "{") { out.push(body.slice(from, k)); k = exprEnd(body, k + 2); from = k + 1; }
  }
  out.push(body.slice(from));
  return out;
}
const cook = (s: string): string => (0, eval)("`" + s + "`");

type Tpl = { line: number; strings: string[] };
function templates(src: string): Tpl[] {
  const found: Tpl[] = [];
  const scan = (from: number, to: number) => {
    for (let k = from; k < to; k++) {
      const c = src[k];
      if (c === "`") {
        const end = templateEnd(src, k);
        if (/\bhtml$/.test(src.slice(Math.max(0, k - 5), k))) found.push({ line: src.slice(0, k).split("\n").length, strings: pieces(src.slice(k + 1, end)) });
        // nested templates live inside the ${…} of this one
        for (let j = k + 1; j < end; j++) {
          if (src[j] === "\\") j++;
          else if (src[j] === "$" && src[j + 1] === "{") { const e = exprEnd(src, j + 2); scan(j + 2, e); j = e; }
        }
        k = end;
      } else if (c === '"' || c === "'") { for (k++; src[k] !== c; k++) if (src[k] === "\\") k++; }
      else if (c === "/" && src[k + 1] === "/") k = src.indexOf("\n", k);
    }
  };
  scan(0, src.length);
  return found;
}

test("every html`` template in web/board.html closes its tags", () => {
  const htm = new Function("module", "exports", nm("htm/dist/htm.js") + "\nreturn module.exports;")({ exports: {} }, {});
  const H = Symbol("h");
  const build = htm.bind((...a: any[]) => ({ [H]: true, a }));
  const tpls = templates(pageScript);
  expect(tpls.length).toBeGreaterThan(100);
  const startLine = page.slice(0, scriptStart).split("\n").length - 1;
  const bad: string[] = [];
  for (const t of tpls) {
    const strings: any = t.strings.map(cook); strings.raw = strings;
    const res = build(strings, ...t.strings.slice(1).map(() => null));
    // htm's signature for an unclosed tag: the raw build array, tag name first, then its props.
    if (Array.isArray(res) && typeof res[0] === "string" && /^[A-Za-z][\w.:-]*$/.test(res[0]) && res.length > 1 && (res[1] === null || (typeof res[1] === "object" && !(H in res[1]))))
      bad.push(`web/board.html:${startLine + t.line}: unclosed <${res[0]}> in html\`${t.strings[0].slice(0, 60).replace(/\s+/g, " ")}…`);
  }
  expect(bad).toEqual([]);
});

test("the tag-balance check flags a template that leaves a tag open", () => {
  const htm = new Function("module", "exports", nm("htm/dist/htm.js") + "\nreturn module.exports;")({ exports: {} }, {});
  const res = htm.bind((...a: any[]) => a)`<div class="ainfo"><div class="ai-sec"><span>x</span></div>`;
  expect(Array.isArray(res) && res[0] === "div").toBe(true);
});

// ---- unit-detail-cleanup U2: the window's heading, status line, filled rows only and bottom bar, on three units.
const udUnit = (slug: string, over: any) => ({ slug, state: "planned", title: null, about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [], builder_wt: null, builder: null, tier: null, pr: null, held: false, ...over });
const udBoard = {
  ...board,
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null,
    plans: [{ name: "sq-plan.md", mtime: now - 3600, markdown: "# plan\n\nU6 text" }],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    exposed: [{ id: 1, name: "stack", url: "http://localhost:3000", role: "builder-u6", state: "open", status: "up", reach: "remote", age_s: 60, legacy: false },
      { id: 2, name: "old", url: "http://localhost:3001", role: "builder-u6", state: "down", status: "down", reach: "down", age_s: 60, legacy: false }],
    units: [
      udUnit("u1-titled", { state: "done", title: "A titled unit", dependents: ["adhoc-done", "u9-bare"] }),
      udUnit("adhoc-done", { state: "done", about: "Fixes the stale lane label on the flow card. It also renames a key.", deps: ["u1-titled"], pr: { num: 24508, status: "merged", url: "https://example.test/pull/24508" }, done_at: now - 7200, builder_wt: "wt-gone", tier: "std" }),
      udUnit("u6-building", { state: "working", title: "Building unit", done_text: "it opens.", check_text: "tests/x.sh", plan: "/p/sq-plan.md", plan_unit: "U6", deps: ["u1-titled"], builder_wt: "wt-b", tier: "hard·sonnet-5.5 ⚠opus-5.5", builder: { model_label: "sonnet-5.5", model: "opus-5.5", model_mismatch: true } }),
      udUnit("u9-bare", { deps: ["u1-titled", "u6-building"] }),
    ],
  }],
  flow: { ...board.flow, cards: ["u6-building", "u9-bare"].map((slug) => flowCard({ key: "fixture/sq/" + slug, squad: "sq", slug, stage: "building" })), merged: [{ key: "fixture/sq/adhoc-done", project: "fixture", squad: "sq", slug: "adhoc-done", pr: 24508, pr_url: "https://example.test/pull/24508", at: now - 7200, took_s: 60 }] },
};
test("the unit window: title, status line, only filled rows, Builder model, Plan link, buttons in the bottom bar", async () => {
  const r = await mount(udBoard, false);
  const w = r.window, doc = w.document;
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  const card = (slug: string) => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === slug) as any;
  const rows = () => [...doc.querySelectorAll(".ud dd")].map((d: any) => d.className);
  const text = (sel: string) => doc.querySelector(sel)?.textContent ?? "";
  try {
    doc.getElementById("flow").open = true;
    await new Promise((x) => setTimeout(x, 30));
    // 1. done ad-hoc unit: title from about, status line, What it did, titled Needs/none, no Builder/Plan/Done/Check rows
    console.log("STEP1"); await click(card("adhoc-done")); console.log("STEP1b");
    expect(text(".ud-title")).toBe("Fixes the stale lane label on the flow card");
    expect(text(".ud-slug")).toBe("adhoc-done");
    expect(text(".ud-status")).toContain("done");
    expect(text(".ud-status")).toContain("#24508 · merged");
    expect(text(".ud-merged")).toBe("merged 2h ago");
    expect(rows()).toEqual(["ud-about", "ud-waits"]);
    expect(doc.querySelector(".ud dt")?.textContent).toBe("What it did");
    expect(text(".ud-waits")).toContain("✓ A titled unit");
    expect(doc.querySelector(".ud-bar")).toBeNull(); // done: no button applies
    expect(text(".ud").includes("not stored") || text(".ud").includes("add-unit")).toBe(false);
    await click(doc.querySelector(".ud-close"));
    // 2. building plan unit: title, Done when, Check, Needs ✓, Builder with tier and the running model + the set one, Plan link, buttons in the bar
    await click(card("u6-building"));
    expect(text(".ud-title")).toBe("Building unit");
    expect(text(".ud-slug")).toBe("u6-building · plan U6");
    expect(rows()).toEqual(["ud-done", "ud-check", "ud-waits", "ud-builder", "ud-runs", "ud-plan"]);
    expect(text(".ud-waits")).toContain("✓ A titled unit");
    expect(text(".ud-builder")).toContain("builder-u6 · working · hard · sonnet-5.5 (set: opus-5.5)");
    // U2 (exposed-optimise): the Builder row lists its open entries as links, never the down one
    const bl = [...doc.querySelectorAll(".ud-builder a")];
    expect(bl.map((x: any) => x.textContent)).toEqual(["stack"]);
    expect((bl[0] as any).getAttribute("href")).toBe("http://localhost:3000/");
    // ... and Show in squad lands on its crew row: the chip counts the open entry, the ⋯ menu opens it, no Down entry in it
    await click(doc.querySelector(".ud-show"));
    expect(text(".link-chip")).toContain("1");
    const row = doc.querySelector(".link-chip")?.closest(".m") as any;
    await click(row.querySelector(".acts-btn:not(.member-chat)"));
    const items = [...row.querySelectorAll(".mlink-item")];
    expect(items.map((x: any) => x.textContent)).toEqual(["open stack"]);
    expect((items[0] as any).getAttribute("href")).toBe("http://localhost:3000/");
    doc.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await click(card("u6-building"));
    const bar = doc.querySelector(".ud-bar");
    expect(bar?.querySelector(".ud-chat")).not.toBeNull();
    expect(bar?.querySelector(".ud-cancel")).not.toBeNull();
    expect([...bar!.querySelectorAll("button")].map((x: any) => [...x.classList].find((c: any) => c.startsWith("ud-")))).toEqual(["ud-show", "ud-chat", "ud-cancel"]);
    expect(doc.querySelector(".ud-planlink")?.textContent).toBe("sq-plan.md");
    await click(doc.querySelector(".ud-planlink"));
    expect(doc.querySelector(".ud")).toBeNull();
    expect(doc.querySelector(".mbox .mhd span")?.textContent).toBe("sq-plan.md");
    doc.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    // 3. bare planned unit: title from the slug, only Needs (titles, state for an open dep), Cancel in the bar
    await click(card("u9-bare"));
    expect(text(".ud-title")).toBe("bare");
    expect(rows()).toEqual(["ud-waits", "ud-runs"]);
    expect(text(".ud-waits")).toContain("Building unit · working");
    expect(doc.querySelector(".ud-bar .ud-cancel")).not.toBeNull();
    expect(doc.querySelector(".ud-chat")).toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// ---- unit-resource-usage U1: the window's Machine row: the Builder's sample now and the unit's totals.
test("the unit window's Machine row: live and totals, a stale sample, a done unit, no figures", async () => {
  const sample = { rss_kb: 3145728, mem_kb: 2097152, cpu_pct: 142.4, procs: 5, psi_cpu: 3, psi_mem: null, at: now - 10 };
  const totals = { cpu_h: 1.25, peak_cpu_pct: 310, peak_rss_kb: 4194304 };
  const open = async (resources: any, over: Record<string, any>, slug: string, check: (row: any) => void) => {
    const sq = udBoard.squads[0];
    const r = await mount({ ...udBoard, squads: [{ ...sq, members: [{ ...sq.members[0], resources }], units: sq.units.map((u: any) => ({ ...u, ...(over[u.slug] || {}) })) }] }, false);
    const w = r.window, doc = w.document;
    try {
      doc.getElementById("flow").open = true;
      await new Promise((x) => setTimeout(x, 30));
      const card = [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === slug) as any;
      card.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
      await new Promise((x) => setTimeout(x, 30));
      expect(doc.querySelector(".ud")).not.toBeNull();
      check(doc.querySelector("dd.ud-res"));
      expect(r.errors).toEqual([]);
    } finally { await w.happyDOM.close(); }
  };
  await open(sample, { "u6-building": { cpu: totals } }, "u6-building", (row) => {
    expect(row.previousElementSibling?.textContent).toBe("Machine");
    expect(row.querySelector(".ud-res-now")?.textContent).toBe("now: CPU 142% · RAM 2.0G · 5 processes");
    expect(row.querySelector(".ud-res-total")?.textContent).toBe("So far: 1.3 CPU-h · peak CPU 310% · peak RAM 4.0G");
    const tip = row.querySelector("span")?.getAttribute("title");
    for (const part of ["100% = one core", "counted once", "CPU pressure 3", "Sampled at "]) expect(tip).toContain(part);
    expect(tip).not.toContain("Memory pressure");
  });
  await open({ ...sample, mem_kb: null, cpu_pct: null, at: now - 300 }, { "u6-building": { cpu: { cpu_h: 0.05, peak_cpu_pct: null, peak_rss_kb: null } } }, "u6-building", (row) => {
    expect(row.querySelector(".ud-res-now")?.textContent).toBe("last measured 5m ago: CPU — · RAM 3.0G · 5 processes");
    expect(row.querySelector(".ud-res-total")?.textContent).toBe("So far: 0.05 CPU-h");
    expect(row.querySelector("span")?.getAttribute("title")).toContain("RAM now is RSS");
  });
  await open(sample, { "adhoc-done": { cpu: totals, builder_wt: "wt-b" } }, "adhoc-done", (row) => {
    expect(row.textContent).toBe("Used: 1.3 CPU-h · peak CPU 310% · peak RAM 4.0G");
  });
  await open(null, {}, "u9-bare", (row) => expect(row).toBeNull());
});

// ---- hold-cancels-queue-undo-approval U3: the Plans list's approved chip and "Take back approval".
test("the Plans list: an approved plan shows its chip and a menu item that opens the confirm", async () => {
  const sq = { ...udBoard.squads[0], plans: [
    { name: "sq-a-plan.md", mtime: now - 3600, markdown: "# a", approved: true, queued: 2, started: 1 },
    { name: "sq-b-plan.md", mtime: now - 7200, markdown: "# b", approved: false, revoked_at: "2026-11-18T10:00:00Z", queued: 0, started: 0 }] };
  const r = await mount({ ...udBoard, squads: [sq] }, false);
  const w = r.window, doc = w.document;
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  try {
    doc.getElementById("squads").open = true;
    await new Promise((x) => setTimeout(x, 30));
    await click(doc.querySelector(".row.squad"));
    expect(doc.querySelectorAll(".plan-approved").length).toBe(1);
    expect(doc.querySelectorAll(".plan-menu-btn").length).toBe(1);
    expect(doc.querySelector(".plan-revoked")?.textContent).toBe("approval taken back");
    await click(doc.querySelector(".plan-menu-btn"));
    await click(doc.querySelector(".plan-revoke"));
    expect(doc.querySelector(".revoke-what")?.textContent).toContain("2 queued Builders are dropped, 1 started Builder is paused");
    const go = doc.querySelector(".revoke-go") as any;
    expect(go.disabled).toBe(true);
    const why = doc.querySelector(".revoke-why") as any;
    why.value = "misread ok"; why.dispatchEvent(new w.Event("input", { bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    expect((doc.querySelector(".revoke-go") as any).disabled).toBe(false);
    await click(doc.querySelector(".revoke-keep"));
    expect(doc.querySelector(".revoke-what")?.textContent).not.toContain("paused");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// ---- debrief-in-needs-you pages U1: the Try it group sits in Documents, after the debrief, and opens like a plan.
test("Documents: a squad's Try it page shows as its own group and opens", async () => {
  const sq = { ...udBoard.squads[0], debrief: "set out: x", try_it: { name: "sq-try-it.md", mtime: now - 600, markdown: "# Try it — sq\n\n1. Open the board; see the squad." } };
  const r = await mount({ ...udBoard, squads: [sq] }, false);
  const w = r.window, doc = w.document;
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  try {
    doc.getElementById("squads").open = true;
    await new Promise((x) => setTimeout(x, 30));
    await click(doc.querySelector(".row.squad"));
    const groups = [...doc.querySelectorAll(".docbox .docs")].map((g: any) => g.getAttribute("data-docs"));
    expect(groups.slice(0, 2)).toEqual(["debrief", "tryit"]);
    await click(doc.querySelector('.docs[data-docs="tryit"] .plan'));
    expect(doc.querySelector(".mbox .mhd span")?.textContent).toBe("sq — try it");
    expect(doc.querySelector(".mbox")?.textContent).toContain("Open the board; see the squad.");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("Documents: a squad without a Try it page has no Try it group", async () => {
  const r = await mount({ ...udBoard, squads: [{ ...udBoard.squads[0], try_it: null }] }, false);
  const w = r.window, doc = w.document;
  try {
    doc.getElementById("squads").open = true;
    await new Promise((x) => setTimeout(x, 30));
    doc.querySelector(".row.squad").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    expect(doc.querySelector('.docs[data-docs="tryit"]')).toBeNull();
  } finally { await r.window.happyDOM.close(); }
});

test("the dim ★ on a Merged card is grey at full opacity, not the bright ★'s colour (U6)", async () => {
  const bright = { ...flowBoard.flow.cards[0], focus: "on", key: "fixture/gone/bright", slug: "bright" };
  const r = await mount({ ...flowBoard, flow: { ...flowBoard.flow, cards: [bright, ...flowBoard.flow.cards] } }, false);
  const doc = r.window.document;
  const css = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8").match(/<style>([\s\S]*?)<\/style>/)![1];
  const st = doc.createElement("style"); st.textContent = css; doc.head.appendChild(st);
  doc.getElementById("flow").open = true;
  await new Promise((x) => setTimeout(x, 30));
  const dim = doc.querySelector('.fcard[data-key="fixture/live/u-live"] .umark.focus.held') as any;
  expect(dim).not.toBeNull();
  expect(dim.getAttribute("title")).toBe("focus squad");
  expect(doc.querySelector('.fcard[data-key="fixture/gone/m1"] .umark')).toBeNull();
  const color = (el: any) => r.window.getComputedStyle(el).color;
  expect(Number(r.window.getComputedStyle(dim).opacity || 1)).toBe(1);
  expect(color(dim)).not.toBe(color(doc.querySelector(".fcard .umark.focus:not(.held)")));
});

test("the board's top bar keeps clear of the phone's status bar (the Home Screen app runs under the clock)", () => {
  const css = page.match(/<style>([\s\S]*?)<\/style>/)![1];
  // .wrap holds the top bar: both its widths keep their own top padding or the inset, whichever is more.
  expect(css).toMatch(/\n\.wrap\{[^}]*padding-top:max\(24px,env\(safe-area-inset-top\)\)\}/);
  expect(css).toContain(".wrap{padding:16px;padding-top:max(16px,env(safe-area-inset-top))}");
  // Scrolled content and the sticky reload bar stay out from under the clock too.
  expect(css).toMatch(/\.wrap::before\{[^}]*position:fixed[^}]*height:env\(safe-area-inset-top,0px\)/);
  expect(css).toContain(".reloadbar{position:sticky;top:env(safe-area-inset-top,0px);");
  // Full-height popups: the full-screen chat above 600px, and the pause-role dialog's header (the phone rule pads .mhd).
  expect(css).toContain(".mbox.chat.full>.mhd:first-child{padding-top:max(12px,env(safe-area-inset-top))}");
  expect(page).toContain('<div class="mhd">${title}');
  expect(page).toContain('title=${html`<b>Pause role ${m.label}');
});

test("the ★ and ⚡ come before the unit name, outside the part that is cut (U7)", async () => {
  const slug = "u7-marks-in-front-of-the-unit-nm"; // 32 characters
  expect(slug.length).toBe(32);
  const card = { ...flowBoard.flow.cards[0], key: "fixture/live/" + slug, slug, focus: "on", urgent: true };
  const sq = { ...flowBoard.squads[0], units: [{ slug, state: "building", focus: "on", urgent: true, title: "t", deps: [], dependents: [], ext_deps: [], tier: "standard" }] };
  const r = await mount({ ...flowBoard, squads: [sq], flow: { ...flowBoard.flow, cards: [card, ...flowBoard.flow.cards] } }, false);
  const doc = r.window.document;
  const css = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8").match(/<style>([\s\S]*?)<\/style>/)![1];
  const st = doc.createElement("style"); st.textContent = css; doc.head.appendChild(st);
  doc.getElementById("flow").open = true; doc.getElementById("squads").open = true;
  await new Promise((x) => setTimeout(x, 30));
  const before = (a: any, b: any) => !!(a.compareDocumentPosition(b) & 4); // b follows a
  const ell = (el: any) => r.window.getComputedStyle(el).textOverflow;
  const t = doc.querySelector(`.fcard[data-key="fixture/live/${slug}"] .t`) as any;
  expect(before(t.querySelector(".umark.urgent"), t.querySelector(".tn"))).toBe(true);
  expect(before(t.querySelector(".umark.focus"), t.querySelector(".tn"))).toBe(true);
  expect(t.querySelector(".tn").textContent).toBe(slug);
  expect(ell(t.querySelector(".tn"))).toBe("ellipsis");
  expect(ell(t.querySelector(".umark"))).not.toBe("ellipsis");
  doc.querySelector(".row.squad")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
  await new Promise((x) => setTimeout(x, 30));
  const un = doc.querySelector(".detail .u .un") as any;
  expect(before(un.querySelector(".umark.focus"), un.querySelector(".unit-open"))).toBe(true);
  expect(before(un.querySelector(".umark.urgent"), un.querySelector(".unit-open"))).toBe(true);
  expect(ell(un.querySelector(".unit-open"))).toBe("ellipsis");
  expect(ell(un.querySelector(".umark"))).not.toBe("ellipsis");
  expect(doc.querySelector('.fcard[data-key="fixture/gone/m1"] .umark')).toBeNull();
});

// ---- debrief-on-archive U2: a `sweep-debrief-<topic>-<n>` card opens the archived squad's debrief; Mark read answers the _studio card.
test("a Debrief card shows 'Debrief · <topic>', opens the archived debrief and Mark read posts the _studio answer", async () => {
  const card = { squad: "_studio", label: "fixture", kind: "studio", card_squad: null, id: "sweep-debrief-wrap-1", debrief: "wrap", from: "loop", title: "Debrief: wrap", titled: true,
    text: "Wrapped up cleanly — written at archive by the Lead.", choices: [], options: ["Mark read"], act: null, age_min: 1, about: null };
  const archived = { topic: "wrap", closed_at: "2026-11-20T10:00:00Z", type: "feature", framing: "f", progress: { total: 1, done: 1 }, prs: [], label: "fixture", file: "wrap.json", lavish: [] };
  const r = await mount({ ...board, needs_you: [card], archived: [archived] }, false);
  const w = r.window, doc = w.document, posts: any[] = [];
  w.fetch = async (url: string, init?: any) => {
    if (String(url) === "api/answer") posts.push(JSON.parse(init.body));
    const got = String(url).startsWith("api/closed-squad?") ? { debrief: "Wrapped up cleanly.\n\nUNIQUE-DEBRIEF-BODY" } : {};
    return { ok: true, status: 200, json: async () => got, text: async () => "{}" };
  };
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  try {
    for (let k = 0; k < 80 && !doc.querySelector(".qnote"); k++) await wait(25);
    const note = doc.querySelector(".qnote");
    expect(note.textContent).toContain("Debrief · wrap");
    note.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    expect(doc.body.textContent).toContain("UNIQUE-DEBRIEF-BODY");
    expect(posts).toEqual([]); // opening it is not reading it
    const mark = [...doc.querySelectorAll(".qnote button")].find((b: any) => b.textContent.trim() === "Mark read") as any;
    mark.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    expect(posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ project: "fixture", topic: "_studio", id: "sweep-debrief-wrap-1", answer: "Mark read" });
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// debrief-in-needs-you U3: an old-id card (`loop-debrief-…` with reason `debrief-<topic>`) is a Debrief card like the new one.
test("an old-id and a new-id Debrief card both show in Needs you, with linked PRs; Open falls back to the card text; Mark read answers only its card", async () => {
  const mk = (id: string, topic: string, extra: any = {}) => ({ squad: "_studio", label: "fixture", kind: "studio", card_squad: null, id, debrief: topic, reason: `debrief-${topic}`, from: null,
    title: "Debrief: " + topic, titled: true, text: `1. Set out to do ${topic}.\n2. Shipped #123 and #45.`, choices: [], options: ["Mark read"], act: null, age_min: 3000, about: null, repo_slug: "o/r", ...extra });
  const oldC = mk("loop-debrief-oldy-1uy1p7zj2un2e", "oldy"), newC = mk("sweep-debrief-newy-1", "newy");
  const archived = { topic: "newy", closed_at: "2026-11-20T10:00:00Z", type: "feature", framing: "f", progress: { total: 1, done: 1 }, prs: [], label: "fixture", file: "newy.json", lavish: [] };
  const r = await mount({ ...board, needs_you: [oldC, newC], archived: [archived] }, false);
  const w = r.window, doc = w.document, posts: any[] = [];
  w.fetch = async (url: string, init?: any) => {
    if (String(url) === "api/answer") posts.push(JSON.parse(init.body));
    const got = String(url).startsWith("api/closed-squad?") ? { debrief: "NEWY-ARCHIVED-BODY" } : {};
    return { ok: true, status: 200, json: async () => got, text: async () => "{}" };
  };
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  try {
    for (let k = 0; k < 80 && doc.querySelectorAll(".qnote").length < 2; k++) await wait(25);
    const notes = [...doc.querySelectorAll(".qnote")] as any[];
    expect(notes.map((n) => n.querySelector(".sq").textContent)).toEqual([expect.stringContaining("Debrief · oldy"), expect.stringContaining("Debrief · newy")]);
    expect(notes[0].querySelectorAll('a[href="https://github.com/o/r/pull/123"]').length).toBe(1);
    expect(notes[0].querySelector(".lndet.dbr")).not.toBeNull();
    expect(doc.querySelectorAll(".sqcard").length).toBe(0);
    notes[1].querySelector('[data-ev="open-debrief"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    expect(doc.body.textContent).toContain("NEWY-ARCHIVED-BODY");
    notes[0].querySelector('[data-ev="open-debrief"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    expect(doc.body.textContent).toContain("The full debrief of this squad is not on the board.");
    expect(doc.body.textContent).toContain("Set out to do oldy.");
    notes[0].querySelector('[data-ev="mark-read"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    expect(posts).toEqual([expect.objectContaining({ topic: "_studio", id: "loop-debrief-oldy-1uy1p7zj2un2e", answer: "Mark read" })]);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// chat-with-studio U1, studio-robot-corner: the Studio's robot, its new-reply dot and the way into the chat, on the real page.
const studio = (over: any = {}) => ({ label: "fixture", wt: "/w/st", handle: "term_s", adopted: true, unread: 0, reply_due: 0, working: false, reply_at: null,
  agent: "claude", walk: null, model_label: null, account: null, account_label: null, ctx: null, ctx_level: null, ...over });
const bots = (r: Run) => [...r.root.querySelectorAll(".studio-bot")] as any[];
const wait = (ms = 60) => new Promise((x) => setTimeout(x, ms));
const openBubble = async (r: Run) => { bots(r)[0].click(); await wait(); };
const openStudioChat = async (r: Run) => { await openBubble(r); (r.root.querySelector(".studio-bub .studio-chat") as any).click(); await wait(); };

test("chat-with-studio U1: an adopted Studio's robot sleeps without a dot, and Open chat in its bubble opens the chat on _studio", async () => {
  const r = await mountPage({ ...board, studio: [studio()] }, false, { "api/chat": { agent: "claude", source: "transcript", turns: [], sends: [] } });
  try {
    expect(bots(r).length).toBe(1);
    expect(r.root.querySelectorAll(".hdr .studio-bot, .hdr .studio-acts").length).toBe(0);
    expect(bots(r)[0].getAttribute("aria-label")).toBe("Studio, resting");
    expect(bots(r)[0].dataset.state).toBe("idle");
    expect(r.root.querySelectorAll(".studio-new-dot").length).toBe(0);
    await openStudioChat(r);
    expect(r.urls).toContain("api/chat?project=fixture&topic=_studio&wt=%2Fw%2Fst");
    expect(r.root.querySelector(".chat .mhd")!.textContent).toContain("Chat · Studio ▾");
    expect(r.root.querySelectorAll(".studio-bub").length).toBe(0);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("chat-with-studio U1: unread mail gives no badge, a reply newer than the seen mark gives a dot until the panel was open", async () => {
  const at = Math.floor(Date.now() / 1000);
  const turns = [{ role: "assistant", text: "hello", at }];
  const b = { ...board, studio: [studio({ unread: 1, reply_due: 2, working: true, reply_at: at })] };
  const r = await mountPage(b, false, { "api/chat": { agent: "claude", source: "transcript", turns, sends: [] } });
  try {
    // first visit: no mark, so reply_at becomes the mark and there is no dot
    expect(r.root.querySelectorAll(".studio-bot .msg-badge, .studio-new-dot").length).toBe(0);
    expect(bots(r)[0].getAttribute("aria-label")).toBe("Studio, working");
    expect(bots(r)[0].dataset.state).toBe("work");
  } finally { await r.window.happyDOM.close(); }
  const r2 = await mountPage({ ...b, studio: [studio({ reply_at: at + 100 })] }, false, { "api/chat": { agent: "claude", source: "transcript", turns: [{ role: "assistant", text: "newer", at: at + 100 }], sends: [] } });
  try {
    r2.window.localStorage.setItem("b:chat-seen:fixture//w/st", JSON.stringify(at));
    await openStudioChat(r2);   // opening re-renders; the panel loads and marks the newer reply seen
    const seen = () => r2.window.localStorage.getItem("b:chat-seen:fixture//w/st");
    for (let k = 0; k < 80 && seen() !== JSON.stringify(at + 100); k++) await wait(25);   // a loaded host can take past one wait
    expect(seen()).toBe(JSON.stringify(at + 100));
    (r2.root.querySelector(".chat .mhd .mclose") as any).click(); await wait();
    expect(r2.root.querySelectorAll(".chat").length).toBe(0);
    expect(r2.root.querySelectorAll(".studio-new-dot").length).toBe(0);
  } finally { await r2.window.happyDOM.close(); }
});

test("chat-with-studio U1: a non-adopted Studio's robot says why on a click; a host-wide board has one robot that lists the Studios by project", async () => {
  const r = await mountPage({ ...board, studio: [studio({ adopted: false, handle: null })] }, false);
  try {
    expect(bots(r)[0].classList.contains("off")).toBe(true);
    expect(bots(r)[0].getAttribute("aria-label")).toBe("Studio, not available");
    await openBubble(r);
    expect(r.root.querySelector(".studio-bub .studio-why")!.textContent).toContain("has not adopted");
    expect(r.root.querySelectorAll(".studio-bub textarea").length).toBe(0);
  } finally { await r.window.happyDOM.close(); }
  const r2 = await mountPage({ ...board, project: "", studio: [studio({ label: "a", wt: "/w/a" }), studio({ label: "b", wt: "/w/b" })] }, false);
  try {
    expect(bots(r2).length).toBe(1);
    await openBubble(r2);
    expect([...r2.root.querySelectorAll(".studio-pick b")].map((x: any) => x.textContent)).toEqual(["a", "b"]);
    expect(r2.root.querySelectorAll(".studio-bub textarea").length).toBe(0);
    (r2.root.querySelectorAll(".studio-pick")[1] as any).click(); await wait();
    expect(r2.root.querySelectorAll(".studio-bub textarea").length).toBe(1);
  } finally { await r2.window.happyDOM.close(); }
});

// ---- orca-backend-alternatives U9: the dialog shows the Studio's backend and sends the backend picked.
test("Start squad: Backend is a line showing the project's backend, follows the project, offers no choice, and is sent", async () => {
  const b = { ...board, projects: [{ ...(board.projects?.[0] ?? {}), label: "fixture", studio_backend: "tmux" }, { label: "other", studio_backend: "orca" }] };
  const d = await startDialog(() => ({ status: 202, body: { ok: true, id: 3 } }), b);
  try {
    expect(d.doc.querySelector(".start-backend").textContent).toBe("tmux (the Studio's)");
    expect(d.doc.querySelector("select.start-backend")).toBeNull();
    await d.set(".start-project", "other", "change");
    expect(d.doc.querySelector(".start-backend").textContent).toBe("orca (the Studio's)");
    await d.set(".start-project", "fixture", "change");
    await d.set(".start-text", "go");
    await d.click(d.btn(/^Send$/));
    expect(d.posts).toEqual([{ project: "fixture", action: "start", text: "go", type: "feature", autonomy: "checkpoints", backend: "tmux" }]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("Settings shows the project's backend with one line on what changing it does", async () => {
  const b = { ...board, projects: [{ ...(board.projects?.[0] ?? {}), label: "fixture", studio_backend: "tmux" }] };
  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] }, "api/roles": { roles: [] }, "api/skills": { roles: [] } });
  try {
    r.window.location.hash = "#settings";
    for (let k = 0; k < 40 && !r.window.document.querySelector(".set-backend"); k++) await new Promise((res) => setTimeout(res, 25));
    const t = r.window.document.querySelector(".set-backend").textContent;
    expect(t).toContain("Backend: tmux");
    expect(t).toContain("ds up fixture --backend");
    expect(t).toContain("already running keep theirs");
  } finally { await r.window.happyDOM.close(); }
});

test("a squad off its project's backend (orca when unset) shows its backend chip, with the worktree tool only when it is not the backend's default", async () => {
  const sq = (topic: string, over: any) => ({ label: "fixture", topic, type: "feature", autonomy: "orchestration", ship_mode: "ce-pipeline", display_status: "working", display_key: "working", phase: "build", status: "active", members: [], units: [], questions: [], ...over });
  const r = await mount({ ...board, squads: [sq("plain", { backend: "orca", worktree_provider: "orca", provider_default: true }),
    sq("ontmux", { backend: "tmux", worktree_provider: "git", provider_default: true }), sq("ontree", { backend: "tmux", worktree_provider: "treehouse", provider_default: false })] }, false);
  try {
    const doc = r.window.document;
    for (let k = 0; k < 40 && doc.querySelectorAll(".row.squad").length < 3; k++) await new Promise((res) => setTimeout(res, 25));
    const rowOf = (t: string) => [...doc.querySelectorAll(".row.squad")].find((e: any) => e.textContent.includes(t)) as any;
    expect(rowOf("plain").querySelector(".sqbackend")).toBeNull();
    expect(rowOf("ontmux").querySelector(".sqbackend").textContent).toBe("tmux");
    expect(rowOf("ontree").querySelector(".sqbackend").textContent).toBe("tmux · treehouse");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("a squad row shows the backend chip only when its backend differs from the project's", async () => {
  for (const [project, squad, chip] of [["herdr", "herdr", null], ["orca", "herdr", "herdr"], ["herdr", "orca", "orca"]] as const) {
    const s = { label: "fixture", topic: "one", type: "feature", autonomy: "orchestration", ship_mode: "ce-pipeline", display_status: "working", display_key: "working", phase: "build", status: "active", members: [], units: [], questions: [], backend: squad, worktree_provider: squad, provider_default: true };
    const r = await mount({ ...board, projects: [{ ...(board.projects?.[0] ?? {}), label: "fixture", studio_backend: project }], squads: [s] }, false);
    try {
      const doc = r.window.document;
      for (let k = 0; k < 40 && !doc.querySelector(".row.squad"); k++) await new Promise((res) => setTimeout(res, 25));
      expect(doc.querySelector(".row.squad")).not.toBeNull();
      expect([project, squad, doc.querySelector(".row.squad .sqbackend")?.textContent ?? null]).toEqual([project, squad, chip]);
      expect(r.errors).toEqual([]);
    } finally { await r.window.happyDOM.close(); }
  }
});

// ---- archive-leftovers U3: a leftover shows its check: look first with the commits and files, safe, or not checked.
test("a squad's Leftovers block shows look first with commits, files and Keep it; a safe one and an unchecked one", async () => {
  const lo = (wt: string, check: any) => ({ wt, path: "/w/" + wt, branch: "work-" + wt, n_files: 0, files: [], unpushed: 0, reason: "kept: 1 uncommitted, 2 unpushed", waits_on: "old text", unit: "u1", pr: "12", age_min: 5, check });
  const check = (over: any) => ({ at: now - 120, safe: false, commits: [{ sha: "aaaa1111bbbb", title: "first change" }, { sha: "cccc2222dddd", title: "second change" }], differ: ["src/only-here.ts"], n_differ: 1, target: "origin/main", target_sha: "e".repeat(40), head: "f".repeat(40), fingerprint: "fp1", checked_age_s: 180, ...over });
  const squad = { label: "fixture", topic: "one", type: "feature", autonomy: "orchestration", ship_mode: "ce-pipeline", display_status: "working", display_key: "working", phase: "build", status: "active", members: [], units: [], questions: [],
    leftovers: [lo("look", check({})), lo("safe", check({ safe: true, commits: [], differ: [], n_differ: 0 })), lo("none", null)] };
  const r = await mount({ ...board, squads: [squad] });
  try {
    const doc = r.window.document;
    const until = async (f: () => any) => { for (let k = 0; k < 40 && !f(); k++) await new Promise((res) => setTimeout(res, 25)); };
    await until(() => doc.querySelector(".row.squad"));
    doc.querySelector(".row.squad").dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await until(() => doc.querySelector(".lo"));
    const rows = [...doc.querySelectorAll(".lo")].map((e: any) => e.textContent as string);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("look first");
    expect(rows[0]).toContain("first change");
    expect(rows[0]).toContain("second change");
    expect(rows[0]).toContain("src/only-here.ts");
    expect(rows[0]).toContain("PR #12");
    expect(rows[0]).toContain("checked 3m ago");
    expect(rows[0]).toContain("Keep it");
    expect(rows[1]).toContain("safe, removing on the next check");
    expect(rows[2]).toContain("not checked yet");
    expect(doc.querySelector(".box h3")!.parentElement!.textContent).not.toContain("waits on");
    const keep = [...doc.querySelectorAll(".lo a")].find((a: any) => /Keep it/.test(a.textContent)) as any;
    expect(keep.getAttribute("title")).toContain("git -C /w/look push origin HEAD:refs/heads/work-look");
    expect(keep.getAttribute("title")).toContain("git -C /w/look diff --binary HEAD > ~/.dev-studio/state/fixture/pages/one/leftovers/look.patch");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// archive-leftovers U4: Remove on a look-first leftover asks first (commits, files, the patch line) and posts the
// check's fingerprint; on a safe one it posts at once; a finished press shows its outcome on the row.
test("Remove on a leftover: look first confirms with the commits and posts the fingerprint; safe posts at once", async () => {
  const lo = (wt: string, check: any, remove: any = null) => ({ wt, path: "/w/" + wt, branch: "work-" + wt, n_files: 0, files: [], unpushed: 0, reason: "kept", waits_on: null, unit: "u1", pr: null, age_min: 5, check, remove });
  const check = (over: any) => ({ at: now - 120, safe: false, commits: [{ sha: "aaaa1111bbbb", title: "first change" }], differ: ["src/only-here.ts"], n_differ: 1, target: "origin/main", target_sha: "e".repeat(40), head: "f".repeat(40), fingerprint: "0123456789abcdef01234567", checked_age_s: 60, ...over });
  const squad = { label: "fixture", topic: "one", type: "feature", autonomy: "orchestration", ship_mode: "ce-pipeline", display_status: "working", display_key: "working", phase: "build", status: "active", members: [], units: [], questions: [],
    leftovers: [lo("look", check({})), lo("safe", check({ safe: true, commits: [], differ: [], n_differ: 0, fingerprint: "89abcdef0123456789abcdef" })),
      lo("gone", check({}), { id: 9, at: now - 30, done_at: now - 20, result: { ok: false, state: "refused", error: "refused: the tree changed since you looked" } })] };
  const r = await mount({ ...board, squads: [squad] });
  const w = r.window, doc = w.document, posts: any[] = [];
  w.fetch = async (url: string, init?: any) => {
    if (String(url) === "api/leftover-remove") { posts.push(JSON.parse(init.body)); return new w.Response(JSON.stringify({ ok: true, id: posts.length }), { status: 202 }); }
    return new w.Response("{}", { status: 404 });
  };
  const until = async (f: () => any) => { for (let k = 0; k < 40 && !f(); k++) await new Promise((res) => setTimeout(res, 25)); };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  try {
    await until(() => doc.querySelector(".row.squad"));
    await click(doc.querySelector(".row.squad"));
    await until(() => doc.querySelector(".lo"));
    const rows = () => [...doc.querySelectorAll(".lo")] as any[];
    expect(rows()[2].textContent).toContain("not removed: the tree changed since you looked");
    await click(rows()[0].querySelector(".lo-rm"));
    expect(posts).toEqual([]);
    const ask = doc.querySelector(".lo-confirm") as any;
    expect(ask.textContent).toContain("first change");
    expect(ask.textContent).toContain("src/only-here.ts");
    expect(ask.querySelector(".lo-save").textContent).toBe("uncommitted edits are lost; commits stay on branch work-look");
    await click(ask.querySelector(".lo-go"));
    expect(posts).toEqual([{ project: "fixture", topic: "one", wt: "look", fingerprint: "0123456789abcdef01234567" }]);
    expect(doc.querySelector(".lo-confirm")).toBeNull();
    expect(rows()[0].textContent).toContain("removing…");
    await click(rows()[1].querySelector(".lo-rm"));
    expect(doc.querySelector(".lo-confirm")).toBeNull();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual({ project: "fixture", topic: "one", wt: "safe", fingerprint: "89abcdef0123456789abcdef" });
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// collapsible-archived-table-section U1: archived squads have their own closed section under the Event log.
test("archived squads sit in a closed section after the Event log, not in the Squads table", async () => {
  const mk = (topic: string, n: number) => ({ topic, closed_at: "2026-11-20T10:00:00Z", type: "feature", framing: "f", progress: { total: 1, done: 1 },
    prs: [{ num: n, status: "merged" }], plans: [], lavish: [], leftovers: [{ wt: "wt-" + topic, path: "/tmp/" + topic, branch: "br", n_files: 1, files: ["a.txt"], unpushed: 0, reason: "kept", waits_on: null, unit: "u1", age_min: 5 }] });
  const r = await mount({ ...board, archived: [mk("gone-one", 901), mk("gone-two", 902)] }, false);
  const w = r.window, doc = w.document;
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  try {
    for (let k = 0; k < 80 && !doc.querySelector("#archived"); k++) await wait(25);
    const sec = doc.querySelector("details#archived") as any;
    expect(doc.querySelector("#events").compareDocumentPosition(sec) & w.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sec.hasAttribute("open")).toBe(false);
    expect(sec.querySelector("summary").textContent).toContain("2 squads");
    const squads = doc.querySelector("#squads");
    expect(squads.querySelector(".arch")).toBeNull();
    expect(squads.textContent).not.toContain("gone-one");
    expect(squads.textContent).not.toContain("Archived (");
    sec.open = true;
    sec.dispatchEvent(new w.Event("toggle"));
    await wait(100);
    const rows = [...sec.querySelectorAll(".row.squad")] as any[];
    expect(rows.map((e) => e.querySelector(".topic").textContent)).toEqual(["gone-one", "gone-two"]);
    rows[0].dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    const detail = sec.querySelector(".detail");
    expect(detail.textContent).toContain("Documents");
    expect(detail.textContent).toContain("Leftovers");
    expect(detail.querySelector(".item").textContent).toContain("901");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

test("with no archived squads there is no Archived section", async () => {
  const r = await mount({ ...board, archived: [] }, false);
  const w = r.window, doc = w.document;
  try {
    for (let k = 0; k < 80 && !doc.querySelector("#events"); k++) await new Promise((x) => setTimeout(x, 25));
    expect(doc.querySelector("#events")).toBeTruthy();
    expect(doc.querySelector("#archived")).toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// archive-leftovers U2: an archived squad's box lists its kept worktrees in the same Leftovers block as a live squad.
test("an archived squad's box shows the Leftovers block", async () => {
  const archived = { topic: "oldsq", closed_at: "2026-11-20T10:00:00Z", type: "feature", framing: "f", progress: { total: 1, done: 1 }, prs: [], plans: [], lavish: [],
    leftovers: [{ wt: "wt-arch", path: "/tmp/wt-arch-UNIQUE", branch: "br-arch", n_files: 1, files: ["a.txt"], unpushed: 0, reason: "kept", waits_on: null, unit: "u1", age_min: 5 }] };
  const r = await mount({ ...board, archived: [archived] }, false);
  const w = r.window, doc = w.document;
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  try {
    for (let k = 0; k < 80 && !doc.querySelector("#archived"); k++) await wait(25);
    const sec = doc.querySelector("details#archived") as any;
    sec.open = true;
    sec.dispatchEvent(new w.Event("toggle"));
    await wait(100);
    const row = [...doc.querySelectorAll("#archived .row.squad")].find((e: any) => e.textContent.includes("oldsq")) as any;
    expect(row).toBeTruthy();
    row.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    expect(doc.body.textContent).toContain("Leftovers");
    expect(doc.body.textContent).toContain("/tmp/wt-arch-UNIQUE");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// ---- board-actions-as-wishes U2: the update banner follows the loop's `update` request; Show commits is a dialog.
const upBoard = (u: any) => ({ ...board, project: "fixture", update: { behind: 0, branch: "main", commits: [], classes: [], need: "none", state: "ok", stale: false, ahead: 0, dirty: false, last_update: null, squads_behind: null, pending: null, others: [], workers: 0, project: "fixture", run: null, ...u } });
const banner = (r: any) => r.root.querySelector("#ds-update");
const bannerText = (r: any) => (banner(r)?.textContent ?? "").replace(/\s+/g, " ").trim();
test("update banner: running, done with warnings, and failed with its log path", async () => {
  const run = (o: any) => ({ id: 1, state: "pulling", why: null, line: null, error: null, warnings: [], squads_line: null, log: null, age_min: 2, ...o });
  const a = await mountPage(upBoard({ run: run({}) }), false);
  try { expect(bannerText(a)).toContain("Dev-studio update running — pulling… (2 min)"); expect(banner(a).textContent).not.toContain("waiting for the Studio"); } finally { await a.window.happyDOM.close(); }
  const b = await mountPage(upBoard({ run: run({ state: "done", line: "advanced a -> b", squads_line: "update-squads: [fixture] reload — instructions — 7 wishes", warnings: ["update: WARNING disk low"] }) }), false);
  try { expect(bannerText(b)).toContain("advanced a -> b — 7 workers on older code reload"); expect(bannerText(b)).toContain("update: WARNING disk low"); } finally { await b.window.happyDOM.close(); }
  const d = await mountPage(upBoard({ run: run({ state: "done", line: "already current (fe92a557…)", squads_line: "update-squads: [fixture] restart — code, instructions, skills — 25 wish(es) (one a reload of the Studio)" }) }), false);
  try { expect(bannerText(d)).toContain("already current (fe92a55) — 25 workers on older code restart once idle; the Studio reloads"); } finally { await d.window.happyDOM.close(); }
  const e = await mountPage(upBoard({ run: run({ state: "done", line: "already current (fe92a557…)" }) }), false);
  try { expect(bannerText(e)).toContain("already current (fe92a55)"); expect(bannerText(e)).not.toContain("workers"); } finally { await e.window.happyDOM.close(); }
  const c = await mountPage(upBoard({ run: run({ state: "failed", line: "DS-UPDATE: refused: dirty", log: "/x/state/loop/update/3.log" }) }), false);
  try { expect(bannerText(c)).toContain("Dev-studio update failed: DS-UPDATE: refused: dirty"); expect(bannerText(c)).toContain("/x/state/loop/update/3.log"); expect(banner(c).className).toContain("err"); } finally { await c.window.happyDOM.close(); }
});
test("update banner: Show commits opens a dialog with each commit and Esc closes it; the banner itself stays short", async () => {
  const commits = [{ sha: "a1", title: "feat: first thing", classes: ["code"] }, { sha: "b2", title: "fix: second thing", classes: ["skills"] }];
  const r = await mountPage(upBoard({ behind: 3, commits, classes: ["code", "skills"], need: "restart" }), false);
  try {
    const before = bannerText(r);
    expect(before).not.toContain("feat: first thing");
    expect(r.root.querySelector('[role="dialog"]')).toBeNull();
    const btn = [...banner(r).querySelectorAll("button")].find((x: any) => x.textContent.trim() === "Show commits") as any;
    btn.click();
    await new Promise((x) => setTimeout(x, 20));
    const dlg = r.root.querySelector('[role="dialog"]') as any;
    expect(dlg).not.toBeNull();
    expect(dlg.textContent).toContain("feat: first thing");
    expect(dlg.textContent).toContain("fix: second thing");
    expect(dlg.textContent).toContain("and 1 more");
    expect(dlg.querySelectorAll(".utag").length).toBe(2);
    r.window.document.dispatchEvent(new r.window.KeyboardEvent("keydown", { key: "Escape" }));
    await new Promise((x) => setTimeout(x, 20));
    expect(r.root.querySelector('[role="dialog"]')).toBeNull();
  } finally { await r.window.happyDOM.close(); }
});

// permission-prompt-needs-you U1: the command is a code block on the row and in the card, and both say it is answered in the role's terminal.
test("a safety-check prompt shows its command as a code block and says to answer it in the role's terminal", async () => {
  const shown = 'echo start\nrm -- "$HOME/.ds-none"';
  const card = { squad: "sq", label: "fixture", kind: "blocking", id: "picker-00002222", since: "2026-11-20T10:00:00Z", from: "builder-u1", title: "builder-u1 asks: run this command?", titled: true,
    text: "```\n" + shown + "\n```", source: "picker", picker_kind: "permission", picker_answerable: false, shown, cwd: "/tmp/wt-builder",
    choices: [{ label: "Yes", does: "let it run this once" }, { label: "No", does: "refuse it" }], options: ["Yes", "No"], age_min: 1 };
  const r = await mount({ ...board, needs_you: [card] }, false);
  const w = r.window, doc = w.document;
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  try {
    for (let k = 0; k < 80 && !doc.querySelector(".qnote"); k++) await wait(25);
    const note = doc.querySelector(".qnote");
    expect(note.querySelector("pre.qcmd").textContent).toBe(shown);
    expect(note.textContent).toContain("Answer it in builder-u1's terminal");
    expect(note.textContent).not.toContain("```");
    note.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait(100);
    const body = doc.querySelector(".qbody");
    expect(body.querySelector("pre.qcmd").textContent).toBe(shown);
    // U5: why, where to answer it, and the screen's options as plain text, no option rows.
    expect(body.textContent).toContain("The board can't check this command. Answer it in builder-u1's terminal.");
    expect(body.textContent).toContain("On the screen: 1. Yes · 2. No");
    expect(body.querySelectorAll(".opt").length).toBe(0);
    expect(note.textContent).toContain("The board can't check this command");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// ---- unit-info-link U2: a unit's links as a chip in its Work units row and a "More info" row in its window.
test("a unit's links: a chip and +N in its row, More info in its window, nothing for a unit without links", async () => {
  const urls = ["https://linear.app/acme/issue/ABC-1/x", "https://example.org/page"];
  const links = unitLinks([...urls, "javascript:alert(1)"]);
  const sq = { ...udBoard.squads[0], units: [
    udUnit("u1-linked", { state: "working", links, check_text: "tests/x.sh" }),
    udUnit("u2-plain", { links: [] }),
    udUnit("u3-done", { state: "done", links }),
  ] };
  const r = await mount({ ...board, squads: [sq] }, false);
  const w = r.window, doc = w.document;
  const wait = () => new Promise((x) => setTimeout(x, 30));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true })); await wait(); };
  const row = (slug: string) => doc.querySelector(`.detail .u .un[title="${slug}"]`) as any;
  try {
    const st = doc.createElement("style"); st.textContent = page.match(/<style>([\s\S]*?)<\/style>/)![1]; doc.head.appendChild(st);
    doc.getElementById("squads").open = true;
    await wait();
    await click(doc.querySelector(".row.squad"));
    const un = row("u1-linked"), a = un.querySelector("a.ulink");
    expect(a.textContent).toBe("ABC-1");
    expect(a.getAttribute("href")).toBe(urls[0]);
    expect([a.getAttribute("target"), a.getAttribute("rel")]).toEqual(["_blank", "noopener noreferrer"]);
    expect([a.getAttribute("title"), a.getAttribute("aria-label")]).toEqual(["Open ABC-1 in a new tab", "Open ABC-1 in a new tab"]);
    expect(un.querySelector(".ulinks").textContent).toBe("ABC-1 +1");
    expect(un.querySelector(".ulink-more").getAttribute("title")).toBe("example.org");
    // a sibling after the title button, never inside it; it keeps its width while the title is cut
    expect(un.querySelector(".unit-open a")).toBeNull();
    expect(!!(un.querySelector(".unit-open").compareDocumentPosition(a) & 4)).toBe(true);
    expect(w.getComputedStyle(un.querySelector(".ulinks")).flexShrink).toBe("0");
    expect(row("u2-plain").innerHTML).toBe('<button class="unit-open" aria-haspopup="dialog">u2-plain</button>');
    a.addEventListener("click", (e: any) => e.preventDefault()); // happy-dom would otherwise navigate
    await click(a);
    expect(doc.querySelector(".ud")).toBeNull();
    await click(un.querySelector(".unit-open"));
    expect([...doc.querySelectorAll(".ud dd")].map((d: any) => d.className).slice(0, 2)).toEqual(["ud-check", "ud-links"]);
    expect([...doc.querySelectorAll(".ud dt")][1].textContent).toBe("More info");
    expect([...doc.querySelectorAll(".ud-links a")].map((x: any) => [x.textContent, x.getAttribute("href"), x.getAttribute("title"), x.getAttribute("target"), x.getAttribute("rel")]))
      .toEqual([["ABC-1", urls[0], urls[0], "_blank", "noopener noreferrer"], ["example.org", urls[1], urls[1], "_blank", "noopener noreferrer"]]);
    expect(doc.body.innerHTML).not.toContain("javascript:alert");
    await click(doc.querySelector(".ud-close"));
    await click(row("u2-plain").querySelector(".unit-open"));
    expect(doc.querySelector(".ud-links")).toBeNull();
    await click(doc.querySelector(".ud-close"));
    // a finished unit's chip is dimmed
    await click(doc.querySelector(".box.units .gtog"));
    expect(Number(w.getComputedStyle(row("u3-done").querySelector(".ulinks")).opacity)).toBeLessThan(1);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// issue #125 U7: the strip is the rows marked `strip`; the Manage panel lists every account and folder-only login.
const u7Board = {
  ...board,
  accounts: [
    account({ account: "system", label: "Own", tag: "system", strip: true, default: false }),
    account({ account: "u-o1", label: "orca@example.com", tag: "Orca + ds", strip: true, default: true, folder: "/x/orca", source: "orca", login_short: "abcd1234", dup_folders: ["/x/orca", "/x/orca2"] }),
    account({ account: "gone", label: "Gone", tag: "ds only", strip: true, folder: "/x/gone", folder_missing: true }),
    account({ account: "idle", label: "Idle", tag: "ds only", disabled: true, strip: false }),
    account({ account: "busy", label: "Busy", tag: "ds only", disabled: true, strip: true, users_other: 1 }),
  ],
  account_folders: [{ agent: "claude", tag: "folder only", folder: "/x/lone", login_short: "ffff0000", dup_folders: null }],
};
const texts = (el: any, sel: string) => [...el.querySelectorAll(sel)].map((n: any) => n.textContent.trim());

test("accounts: the strip's tags, warnings, default chip and hidden count; Manage opens the Accounts tab with every account and its switch", async () => {
  const r = await mount(u7Board);
  try {
    const sec = r.root.querySelector("#accounts")!;
    expect(texts(sec, ".arow:not(.head) .al .t")).toEqual(["Own", "orca@example.com", "Gone", "Busy"]);
    expect(texts(sec, ".arow .bdg.where")).toEqual(["system", "Orca + ds", "ds only", "ds only"]);
    const defaults = [...sec.querySelectorAll(".arow .al")].filter((al: any) => [...al.querySelectorAll(".bdg")].some((b: any) => b.textContent === "default"));
    expect(defaults).toHaveLength(1);
    expect((defaults[0] as any).textContent).toContain("orca@example.com");
    expect(texts(sec, ".arow .awarn")).toEqual(["same login in two or more folders: /x/orca and /x/orca2", "folder missing: /x/gone · picks skip this account"]);
    expect(sec.querySelector("summary small")!.textContent).toBe("4 · 5-hour and 7-day usage left · 2 hidden");
    expect(texts(sec, ".afacts")).toContain("u-o1 · folder /x/orca · source orca · login abcd1234");
    sec.querySelector(".amanage")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    for (const end = Date.now() + 3000; !r.root.querySelector(".acct-pane") && Date.now() < end;) await new Promise((res) => setTimeout(res, 10));
    expect(r.window.location.hash).toBe("#settings/accounts");
    const panel = r.root.querySelector(".acct-pane")!;
    expect(r.root.querySelector(".set-tab.on")!.textContent).toBe("Accounts");
    expect([...r.root.querySelectorAll("#settings .pane-head p")].map((e: any) => e.textContent)).toEqual(["This host: every project", "Not part of this project's Export/Import."]);
    expect(r.root.querySelectorAll(".modal")).toHaveLength(1);
    expect(texts(panel, ".trow .al .t")).toEqual(["Own", "orca@example.com", "Gone", "Idle", "Busy", "/x/lone"]);
    expect(texts(panel, ".trow .bdg.where")).toEqual(["folder only"]);
    expect(texts(panel, ".trow .lu").filter((x) => /login/.test(x) && !/same login/.test(x)).slice(0, 1)).toEqual(["system login"]);
    expect([...panel.querySelectorAll(".trow:not(.thead)")].map((m: any) => m.querySelector(".abtn")?.textContent ?? null)).toEqual(["Disable", "Disable", "Disable", "Enable", "Enable", null]);
    expect(texts(panel, ".awarn")).toHaveLength(2);
    // Settings adds its Escape listener in an effect that can run after the pane shows: an earlier Escape is lost, so press again.
    for (const end = Date.now() + 3000; r.root.querySelector(".acct-pane") && Date.now() < end;) {
      r.root.querySelector(".acct-pane .abtn")?.dispatchEvent(new r.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((res) => setTimeout(res, 50));
    }
    expect(r.root.querySelector(".acct-pane")).toBeNull();
    expect(r.window.location.hash).toBe("");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("accounts: Settings shows a table with plan and usage, and a second table for login folders", async () => {
  const r = await mount({
    ...board,
    accounts: [
      account({ account: "max", label: "Maxer", plan: "Max", session_pct: 9, weekly_pct: 33, tag: "ds only" }),
      account({ agent: "muse", account: "out", label: "Outer", plan: null, session_pct: 50, weekly_pct: 40, credits: { notice: "balance too low", link: "https://example.test/billing" }, tag: "ds only", resets: { state: "not_reported" } }),
      account({ agent: "codex", account: "off", label: "Offy", plan: null, disabled: true, session_pct: 50, weekly_pct: 100, tag: "ds only" }),
    ],
    account_folders: [{ agent: "claude", tag: "folder only", folder: "/x/lone", login_short: null, dup_folders: null }],
    account_kinds: [{ agent: "claude" }],
  });
  try {
    // the board's Accounts section: an out-of-credits account shows that, not its usage numbers (U16)
    const arows = [...r.root.querySelector("#accounts")!.querySelectorAll(".arow:not(.head)")] as any[];
    const outRow = arows.find((x) => x.textContent.includes("Outer"))!;
    expect(outRow.querySelector(".unk.wide")!.textContent).toContain("out of credits");
    expect(outRow.querySelector(".unk.wide")!.textContent).toContain("balance too low");
    expect(outRow.textContent).not.toContain("50% left");
    expect(outRow.textContent).not.toContain("usage unknown");
    expect(arows.find((x) => x.textContent.includes("Maxer"))!.textContent).toContain("91% left");
    r.root.querySelector("#accounts")!.querySelector(".amanage")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 30));
    const pane = r.root.querySelector(".acct-pane")!;
    const [t1, t2] = [...pane.querySelectorAll(".acct-tbl")] as any[];
    expect(texts(t1, ".thead [role=columnheader]")).toEqual(["Agent", "Account", "Plan", "5-hour", "7-day", "Free resets", "Hosts", "State"]);
    const rows = [...t1.querySelectorAll(".trow:not(.thead)")] as any[];
    expect(texts(pane, ".acct-h")).toEqual(["Login folders no account uses"]);
    expect(rows.map((x) => texts(x, ".tplan")[0])).toEqual(["Max", "—", "—"]);
    expect(rows[0].textContent).toContain("91% left");
    expect(rows[0].textContent).toContain("67% left");
    expect(rows[1].querySelector(".usage-none")!.textContent).toBe("out of credits · balance too low · fix the billing");
    expect(rows.map((x) => texts(x, ".bdg.acct-off"))).toEqual([[], [], ["disabled"]]);
    expect(rows[1].textContent).not.toContain("50% left");
    expect(rows[1].textContent).not.toContain("usage unknown");
    expect(rows[2].classList.contains("dis")).toBe(true);
    expect(rows[2].textContent).toContain("0% left");
    expect(rows.map((x) => x.querySelector(".abtn")?.textContent)).toEqual(["Disable", "Disable", "Enable"]);
    expect(texts(t2, ".thead [role=columnheader]")).toEqual(["Agent", "Folder", "Where"]);
    expect(t2.querySelector(".acct-add-folder")!.textContent).toBe("Add");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("accounts: Settings lists every account in one table, disabled ones last, with one badge per host", async () => {
  const r = await mount({
    ...board,
    accounts: [
      account({ agent: "muse", account: "m", label: "muse-one", disabled: true, credits: { notice: "out of credits" }, tag: "ds only", hosts: ["main"], host_folders: { main: "/x/m" }, resets: { state: "not_reported" } }),
      account({ account: "o1", label: "orca-one", tag: "Orca + ds", hosts: ["main"], host_folders: { main: "/x/o1" } }),
      account({ agent: "codex", account: "c", label: "codex-one", disabled: true, tag: "ds only", hosts: ["main"], host_folders: { main: "/x/c" } }),
      account({ account: "o2", label: "orca-two", tag: "Orca + ds", hosts: ["main"], host_folders: { main: "/x/o2" } }),
      account({ account: "sys", label: "sys", tag: "system", hosts: ["main", "macbook-pro"], host_folders: { main: "/x/.claude", "macbook-pro": "/Users/me/.claude" } }),
    ],
    account_folders: [{ agent: "codex", tag: "macbook-pro", folder: "/Users/me/.codex", login_short: "abcd1234", dup_folders: null, host: "macbook-pro" }],
    account_kinds: [{ agent: "claude" }],
  });
  try {
    r.root.querySelector("#accounts")!.querySelector(".amanage")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    const pane = r.root.querySelector(".acct-pane")!;
    const [top, lone] = [...pane.querySelectorAll(".acct-tbl")] as any[];
    const rows = [...top.querySelectorAll(".trow:not(.thead)")] as any[];
    expect(rows.map((x) => texts(x, ".t")[0])).toEqual(["orca-one", "orca-two", "sys", "muse-one", "codex-one"]);
    expect(rows.map((x) => texts(x, ".bdg.acct-off"))).toEqual([[], [], [], ["disabled"], ["disabled"]]);
    expect(texts(pane, ".acct-h")).toEqual(["Login folders no account uses"]);
    expect(rows.map((x) => x.querySelector(".abtn")?.textContent)).toEqual(["Disable", "Disable", "Disable", "Enable", "Enable"]);
    const sys = [...top.querySelectorAll(".trow:not(.thead)")].find((x: any) => x.textContent.includes("sys")) as any;
    expect(texts(sys, ".bdg.where")).toEqual(["main", "macbook-pro"]);
    expect((sys.querySelectorAll(".bdg.where")[1] as any).getAttribute("title")).toBe("/Users/me/.claude");
    expect(pane.textContent).not.toContain("· main");
    expect(pane.querySelector(".acct-hosts")).toBeNull();
    expect(pane.textContent).not.toContain("login not on the list");
    expect(rows[3].querySelector(".usage-none")!.textContent).toBe("out of credits");
    expect(texts(lone, "code")).toEqual(["ds account add"]);
    expect(lone.textContent).toContain("login abcd1234 · log in there with Add account → Host, or run ds account add on main");
    expect(lone.textContent).not.toContain("a login folder no account uses");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("accounts: only disabled accounts still render in the table", async () => {
  const r = await mount({ ...board, accounts: [account({ account: "d", label: "only-off", disabled: true })], account_folders: [] });
  try {
    r.root.querySelector("#accounts")!.querySelector(".amanage")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    const pane = r.root.querySelector(".acct-pane")!;
    expect(texts(pane, ".acct-list .trow:not(.thead) .t")).toEqual(["only-off"]);
    expect(texts(pane, ".acct-list .bdg.acct-off")).toEqual(["disabled"]);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("accounts: with no accounts the section and its Manage button are still there", async () => {
  const r = await mount({ ...board, accounts: [], account_folders: [] });
  try {
    const sec = r.root.querySelector("#accounts")!;
    expect(sec.querySelector(".amanage")).not.toBeNull();
    expect(sec.querySelector(".acct-tbl")).toBeNull();
    sec.querySelector(".amanage")!.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 30));
    const pane = r.root.querySelector(".acct-pane")!;
    expect(pane.textContent).toContain("no accounts yet");
    expect(pane.querySelector(".acct-add")).not.toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// issue #125 U9: the Accounts tab's Add, pending adds and Move. `posts` is what the page sent.
async function accountsTab(b: any, reply: (path: string, body: any) => any = () => ({ status: 202, body: { ok: true, id: 7 } })) {
  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] } });
  const w = r.window, doc = w.document, posts: [string, any][] = [], asked: string[] = [];
  w.fetch = async (url: string, init?: any) => {
    if (!init?.body) return { ok: true, status: 200, json: async () => (String(url).startsWith("board.json") ? b : { limits: [], groups: [] }), text: async () => "{}" };
    const body = JSON.parse(init.body); posts.push([String(url), body]);
    const x = reply(String(url), body);
    return { ok: x.status < 400, status: x.status, json: async () => x.body, text: async () => JSON.stringify(x.body) };
  };
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const type = async (el: any, v: string) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await wait();
  };
  const submit = async (form: any) => { form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait(); };
  w.location.hash = "#settings/accounts";
  for (let k = 0; k < 80 && !doc.querySelector(".acct-pane"); k++) await wait(25);
  return { r, w, doc, posts, asked, wait, click, type, submit };
}
const addBoard = { ...u7Board, account_kinds: [{ agent: "claude" }, { agent: "codex" }] };

test("accounts: a folder-only row's Add opens the dialog on that folder; the add is one POST with the board's project", async () => {
  const d = await accountsTab(addBoard);
  try {
    await d.click(d.doc.querySelector(".acct-add-folder"));
    const dlg = d.doc.querySelector('[role="dialog"][aria-label="Add account"]') as any;
    expect(texts(dlg, ".add-agent option")).toEqual(["claude", "codex"]);
    expect(dlg.querySelector(".add-dir").value).toBe("/x/lone");
    expect(dlg.querySelector(".add-name").value).toBe("");
    expect(dlg.querySelector('button[type="submit"]').disabled).toBe(true);
    await d.type(dlg.querySelector(".add-name"), "lone");
    await d.submit(dlg);
    expect(d.posts).toEqual([["api/account-add", { project: "fixture", agent: "claude", name: "lone", dir: "/x/lone" }]]);
    // The popup takes the form's place, on an existing folder with no steps.
    expect(d.doc.querySelectorAll(".add-name").length).toBe(0);
    expect(d.doc.querySelector(".login-dlg .login-body")!.textContent).toContain("Adding…");
    expect(d.doc.querySelectorAll(".login-dlg .login-steps").length).toBe(0);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("accounts: Add account sends no dir, a refusal stays in the dialog, and Escape closes only the dialog", async () => {
  const d = await accountsTab(addBoard, () => ({ status: 409, body: { error: "an add of claude:two is already in progress (request #3)" } }));
  try {
    await d.click(d.doc.querySelector(".acct-add"));
    const dlg = d.doc.querySelector(".acct-dlg form") as any;
    await d.type(dlg.querySelector(".add-name"), "two");
    await d.submit(dlg);
    expect(d.posts).toEqual([["api/account-add", { project: "fixture", agent: "claude", name: "two" }]]);
    expect(dlg.querySelector('[role="alert"]').textContent).toBe("an add of claude:two is already in progress (request #3)");
    dlg.querySelector(".add-name").dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await d.wait();
    expect(d.doc.querySelector(".acct-dlg")).toBeNull();
    expect(d.doc.querySelector(".acct-pane")).not.toBeNull();
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

const pendingAdd = (over: any) => ({ id: 5, agent: "claude", name: "two", project: "fixture", state: "waiting_login", queued: false, flow: "paste",
  url: "https://example.test/login", device_code: null, why: null, line: null, text: null, error: null, ...over });

test("accounts: a paste add continued in the popup has its link and a box that is emptied once sent and never echoes the code", async () => {
  const d = await accountsTab({ ...addBoard, account_adds: [pendingAdd({})] }, () => ({ status: 202, body: { ok: true } }));
  try {
    const row = d.doc.querySelector(".acct-pane .acct-pending") as any;
    expect(row.textContent).toContain("waiting for login");
    await d.click(row.querySelector(".acct-continue"));
    const dlg = d.doc.querySelector(".login-dlg") as any;
    expect(dlg.querySelector("a").getAttribute("href")).toBe("https://example.test/login");
    const box = dlg.querySelector(".acct-paste input");
    expect([box.getAttribute("autocomplete"), box.getAttribute("spellcheck")]).toEqual(["off", "false"]);
    box.value = "SENTINEL-code";
    await d.submit(dlg.querySelector(".acct-paste"));
    expect(d.posts).toEqual([["api/account-login-code", { request: 5, code: "SENTINEL-code" }]]);
    expect(box.value).toBe("");
    expect(dlg.querySelector('[role="status"]').textContent).toBe("Checking the code…");
    expect(d.doc.body.innerHTML.includes("SENTINEL")).toBe(false);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("accounts: each add the popup is not showing is one line that says its state; a javascript: url is not linked", async () => {
  const d = await accountsTab({ ...addBoard, account_adds: [
    pendingAdd({ id: 6, agent: "codex", flow: "device", device_code: "WXYZ-1234" }),
    pendingAdd({ id: 4, state: "done", url: null, text: "already there as system" }),
    pendingAdd({ id: 3, state: "failed", url: null, error: "no credentials file" }),
    pendingAdd({ id: 2, state: "queued", queued: true, url: null }),
    pendingAdd({ id: 1, url: "javascript:alert(1)" }),
  ] });
  try {
    const rows = [...d.doc.querySelectorAll(".acct-pane .acct-pending")] as any[];
    expect(texts(d.doc, ".acct-pane .acct-pending .al .bdg")).toEqual(["waiting for login", "added", "failed", "queued", "waiting for login"]);
    expect(rows.map((x) => x.querySelectorAll(".acct-continue").length)).toEqual([1, 0, 0, 1, 1]);
    expect(rows[1].textContent).toContain("already there as system");
    expect(rows[2].textContent).toContain("no credentials file");
    await d.click(rows[4].querySelector(".acct-continue"));
    expect(d.doc.querySelectorAll(".login-dlg a").length).toBe(0);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

// issue #125 U14: the main board's Accounts section lists the open adds too, above the table and with no account rows.
test("accounts section: an open add shows there (paste, device, and with zero account rows)", async () => {
  const adds = [pendingAdd({ id: 5 }), pendingAdd({ id: 6, agent: "codex", flow: "device", device_code: "WXYZ-1234" })];
  const r = await mount({ ...addBoard, account_adds: adds }, false);
  try {
    const sec = r.root.querySelector("#accounts")! as any;
    const rows = [...sec.querySelectorAll(".acct-pending")] as any[];
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain("waiting for login");
    expect(rows.map((x) => x.querySelectorAll(".acct-continue").length)).toEqual([1, 1]);
    expect(sec.querySelectorAll(".acct-pending input, .acct-pending a, .dcode").length).toBe(0);
    expect(sec.querySelector(".acct-pending").compareDocumentPosition(sec.querySelector(".acct-tbl")) & 4).toBe(4);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
  const z = await mount({ ...addBoard, accounts: [], account_adds: [pendingAdd({})] }, false);
  try {
    expect(z.root.querySelector("#accounts .acct-pending")).not.toBeNull();
    expect(z.errors).toEqual([]);
  } finally { await z.window.happyDOM.close(); }
});

test("accounts: Move's confirm carries the rotation warning and sends force only when confirmed", async () => {
  const move = { force: true, warning: "ROTATION-RISK", pending: null };
  const d = await accountsTab({ ...addBoard, accounts: [account({ account: "u-o1", label: "orca@example.com", source: "orca", move })], account_folders: [] });
  try {
    const btn = d.doc.querySelector(".acct-move") as any;
    let answer = false;
    d.w.confirm = (t: string) => { d.asked.push(t); return answer; };
    await d.click(btn);
    expect(d.posts).toEqual([]);
    expect(d.asked[0]).toContain("Warning: ROTATION-RISK.");
    expect(d.asked[0]).toContain("Orca still lists this account");
    answer = true;
    await d.click(btn);
    expect(d.posts).toEqual([["api/account-move", { agent: "claude", account: "u-o1", force: true }]]);
    expect(btn.textContent).toBe("Moving…");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

// issue #125 U8: a moved account (source ds) whose login is still in Orca's folder: the warning says dev-studio uses
// its own copy, names the token-rotation risk and how to end it.
test("accounts: a moved account's duplicate warning names its own copy and the rotation risk", async () => {
  const r = await mount({ ...board, accounts: [account({ account: "u-m1", label: "moved@example.com", tag: "Orca + ds", strip: true, default: true,
    folder: "/x/ds/claude/u-m1", source: "ds", login_short: "abcd1234", dup_folders: ["/x/ds/claude/u-m1", "/x/orca"] })], account_folders: [] });
  try {
    expect(texts(r.root.querySelector("#accounts")!, ".arow .awarn")).toEqual(["same login in two or more folders: /x/ds/claude/u-m1 and /x/orca"
      + " · dev-studio uses its own copy (/x/ds/claude/u-m1); the first copy to refresh the token logs the other out · remove the account in Orca to end this"]);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// ---- lavish-legacy-document-opening U2: a review page links the editor while its session is there, the page view
// once it ended; a gone one links its saved copy, or says "gone" with no link.
test("Documents: review pages link the session, the page view, the saved copy, or say gone", async () => {
  const page = (name: string, key: string, over: any) => ({ key, name, dir: ".lavish", mtime: now - 600, url: "http://127.0.0.1:1/s", status: "open", ...over });
  const sq = { ...udBoard.squads[0], lavish: [
    page("open.html", "aaaaaaaaaaaaaaa1", {}),
    page("ended.html", "aaaaaaaaaaaaaaa2", { status: "ended" }),
    page("copied.html", "aaaaaaaaaaaaaaa3", { status: "ended", gone: true, saved: "p/pages/t/rescued/b/.lavish/copied.html" }),
    page("lost.html", "aaaaaaaaaaaaaaa4", { gone: true })] };
  const r = await mount({ ...udBoard, squads: [sq] }, false);
  const w = r.window, doc = w.document;
  try {
    doc.getElementById("squads").open = true;
    await new Promise((x) => setTimeout(x, 30));
    doc.querySelector(".row.squad").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    const rows = [...doc.querySelectorAll('.docs[data-docs="pages"] .plan')] as any[];
    const row = (name: string) => rows.find((e) => e.textContent.includes(name));
    expect(row("open.html").getAttribute("href")).toBe("/lavish/aaaaaaaaaaaaaaa1");
    expect(row("ended.html").getAttribute("href")).toBe("/review/aaaaaaaaaaaaaaa2");
    expect(row("copied.html").getAttribute("href")).toBe("/page/p/pages/t/rescued/b/.lavish/copied.html");
    expect(row("lost.html").getAttribute("href")).toBeNull();
    expect(row("lost.html").tagName).toBe("SPAN");
    expect(row("lost.html").textContent).toContain("gone");
    expect(rows.filter((e) => e.querySelector(".page-view")).map((e) => e.getAttribute("href"))).toEqual(["/review/aaaaaaaaaaaaaaa2"]);
    expect(row("ended.html").querySelector(".page-view").textContent).toBe("page");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// ---- dismiss-proposed-fixes U2 + squad-proposal-handoff U3: a proposal in the squad box and on its Needs you card.
const BRIEFING = "Review **parity** of the port.\n\n- first point";
const proposal = (over: any = {}) => ({ id: "s1", proposal_id: "s1", topic: "fix-one", framing: BRIEFING, from: "thinker", type: "feature", start: "brainstorm", autonomy: "lfg", answers: null, repo_ok: true, starting: false,
  command: "~/.dev-studio/bin/commands/approve-fix.sh 'fixture' 'sq' 's1'", ...over });
async function proposalPage(prop: any, cards?: any[]) {
  const card = prop && { squad: "sq", label: "fixture", kind: "approval", from: prop.from ?? "thinker", text: "Proposed squad: " + prop.topic, id: null, proposal_id: prop.id, title: `Start squad ${prop.topic}?`, titled: true,
    choices: [], suggestion: null, why: null, options: [], age_min: null, command: prop.command, proposal: prop };
  const r = await mount({ ...udBoard, squads: [{ ...udBoard.squads[0], proposals: prop ? [prop] : [] }], needs_you: cards ?? [card] }, false);
  const w = r.window, doc = w.document, posts: any[] = [];
  let refusal: string | null = null;
  w.fetch = async (url: string, init?: any) => {
    if (String(url) === "api/proposal" || String(url) === "api/request") {
      posts.push({ url: String(url), ...JSON.parse(init.body) });
      const x = refusal ? { status: 409, body: { error: refusal } } : { status: 202, body: { ok: true, id: 7 } };
      return { ok: x.status < 400, status: x.status, json: async () => x.body, text: async () => JSON.stringify(x.body) };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
  };
  const wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const btns = (el: any) => [...el.querySelectorAll("button")].map((b: any) => b.textContent.trim());
  const btn = (el: any, label: string) => [...el.querySelectorAll("button")].find((b: any) => b.textContent.trim() === label) as any;
  const dialog = () => doc.querySelector('[role="dialog"][aria-label="Start squad"]') as any;
  for (let k = 0; k < 80 && !doc.querySelector(".qnote"); k++) await wait(25); // a loaded host renders late
  const openBox = async () => { (doc.getElementById("squads") as any).open = true; await wait(); await click(doc.querySelector(".row.squad")); return doc.querySelector(".prop") as any; };
  return { r, w, doc, posts, wait, click, btns, btn, dialog, openBox, refuse: (m: string | null) => { refusal = m; } };
}

// ---- squad-proposal-handoff U12: a project's own proposals (an MCP client's): squad "", `from` the client name.
const own = (id: string, over: any = {}) => proposal({ id, proposal_id: id, topic: null, from: "hermes", start: null, autonomy: "checkpoints", command: null, framing: "Look at " + id + ".", ...over });
const ownCard = (p: any) => ({ squad: "", label: "fixture", kind: "approval", from: p.from, text: p.topic ? "Proposed squad: " + p.topic : "Proposed squad", id: null, proposal_id: p.id,
  title: p.topic ? `Start squad ${p.topic}?` : "Start a new squad?", titled: true, choices: [], suggestion: null, why: null, options: [], age_min: null, command: null, proposal: p });

test("two slug-less project proposals are two cards naming the client; Start… on the second prefills it with the project-level ref", async () => {
  const d = await proposalPage(null, [ownCard(own("c1")), ownCard(own("c2"))]);
  try {
    const notes = [...d.doc.querySelectorAll(".qnote")] as any[];
    expect(notes.map((n) => n.querySelector(".sqn").textContent)).toEqual(["hermes (MCP)", "hermes (MCP)"]);
    expect(notes[1].querySelector(".sqx")?.textContent ?? "").not.toContain("from hermes");
    expect(notes[1].querySelector(".prop-from").textContent).toBe("proposed by hermes (MCP) · feature squad · start: auto · autonomy: checkpoints");
    expect(d.btns(notes[1])).toEqual(["Discuss", "Start…"]);
    await d.click(notes[1]);
    const tabs = [...d.doc.querySelectorAll(".mbox .tab")] as any[];
    expect(tabs.map((t) => t.textContent.trim())).toEqual(["□ hermes (MCP): Start a new squad?", "□ hermes (MCP): Start a new squad?"]);
    expect(tabs.map((t) => t.classList.contains("on"))).toEqual([false, true]);
    const foot = d.doc.querySelector(".qfoot");
    expect(d.btns(foot)).toEqual(expect.arrayContaining(["Dismiss", "Start…"]));
    expect(d.btns(foot)).not.toContain("Show squad");
    await d.click(d.btn(foot, "Start…"));
    const dlg = d.dialog();
    expect(dlg.querySelector(".start-text").value).toBe("Look at c2.");
    expect(dlg.querySelector(".start-from").textContent).toBe("From the proposal by hermes (MCP) — edit anything before you start");
    await d.click(dlg.querySelector(".start-go"));
    expect(d.posts).toEqual([{ url: "api/request", project: "fixture", action: "start", text: "Look at c2.", type: "feature", autonomy: "checkpoints", backend: "orca", proposal: { topic: "", id: "c2" } }]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});
// proposal-home U2: filed by a squad role of another project.
test("a squad source's project proposal names the role, with no (MCP), and Dismiss says its Lead is told", async () => {
  const d = await proposalPage(null, [ownCard(own("c1", { topic: "parity", from: "other/sq thinker" }))]);
  try {
    const note = d.doc.querySelector(".qnote") as any;
    expect(note.querySelector(".sqn").textContent).toBe("other/sq thinker");
    expect(note.querySelector(".prop-from").textContent).toBe("proposed by other/sq thinker · feature squad · start: auto · autonomy: checkpoints");
    await d.click(note);
    await d.click(d.btn(d.doc.querySelector(".qfoot"), "Dismiss"));
    const box = d.doc.querySelector('[aria-label="Dismiss proposed squad parity"]') as any;
    expect(box.querySelector(".revoke-what").textContent).toBe("parity leaves the board. The Lead of the squad that proposed it is told not to propose it again.");
    expect(box.querySelector(".mut").textContent).toBe("(optional, the Lead is told this)");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});
// linear-watch U2: filed by the Linear watch, whose source the board names `Linear`.
test("a Linear proposal's card says by Linear, with no (MCP), and Dismiss says it is not proposed again", async () => {
  const d = await proposalPage(null, [ownCard(own("c1", { topic: "prd-26962", from: "Linear", framing: "Linear ticket PRD-26962: Fix the export" }))]);
  try {
    const note = d.doc.querySelector(".qnote") as any;
    expect(note.querySelector(".sqn").textContent).toBe("Linear");
    expect(note.querySelector(".prop-from").textContent).toBe("proposed by Linear · feature squad · start: auto · autonomy: checkpoints");
    await d.click(note);
    await d.click(d.btn(d.doc.querySelector(".qfoot"), "Dismiss"));
    const box = d.doc.querySelector('[aria-label="Dismiss proposed squad prd-26962"]') as any;
    expect(box.querySelector(".revoke-what").textContent).toBe("prd-26962 leaves the board. The loop does not propose this Linear ticket again.");
    expect(box.querySelector(".mut").textContent).toBe("(optional, kept with the proposal)");
    expect(box.textContent).not.toContain("MCP");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});
test("a watched-folders proposal's card says by Watched folders, with no (MCP), and Dismiss says its changes are not proposed again", async () => {
  const d = await proposalPage(null, [ownCard(own("c1", { topic: "rounding", from: "Watched folders", start: "investigate", framing: "The rounding changed." }))]);
  try {
    const note = d.doc.querySelector(".qnote") as any;
    expect(note.querySelector(".sqn").textContent).toBe("Watched folders");
    expect(note.querySelector(".prop-from").textContent).toBe("proposed by Watched folders · feature squad · start: investigate · autonomy: checkpoints");
    await d.click(note);
    expect(["Start…", "Discuss", "Dismiss"].filter((x) => !d.btns(d.doc.querySelector(".qfoot")).includes(x))).toEqual([]);
    await d.click(d.btn(d.doc.querySelector(".qfoot"), "Dismiss"));
    const box = d.doc.querySelector('[aria-label="Dismiss proposed squad rounding"]') as any;
    expect(box.querySelector(".revoke-what").textContent).toBe("rounding leaves the board. The changes in it are not proposed again.");
    expect(box.querySelector(".mut").textContent).toBe("(optional, kept with the proposal)");
    expect(d.doc.body.textContent).not.toContain("(MCP)");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});
test("Dismiss on a project proposal says what the client sees, and posts topic \"\"", async () => {
  const d = await proposalPage(null, [ownCard(own("c1", { topic: "parity" }))]);
  try {
    await d.click(d.doc.querySelector(".qnote"));
    await d.click(d.btn(d.doc.querySelector(".qfoot"), "Dismiss"));
    const box = d.doc.querySelector('[aria-label="Dismiss proposed squad parity"]') as any;
    expect(box.querySelector(".revoke-what").textContent).toBe("parity leaves the board. hermes (MCP) sees that you dismissed it.");
    expect(box.querySelector(".mut").textContent).toBe("(optional, hermes (MCP) can read this)");
    expect(box.textContent).not.toContain("Lead");
    await d.click(box.querySelector(".dismiss-go"));
    expect(d.posts).toEqual([{ url: "api/proposal", project: "fixture", topic: "", id: "c1" }]);
    expect(d.doc.querySelector(".toast").textContent).toBe("dismiss hermes (MCP) requested (#7)");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a proposal: the squad box and the Needs you card show its briefing, with Start… and Dismiss; Dismiss with a reason posts api/proposal", async () => {
  const d = await proposalPage(proposal());
  try {
    const box = await d.openBox();
    expect(box.closest(".box").querySelector("h3").textContent).toBe("Proposed squads");
    expect(d.btns(box)).toEqual(expect.arrayContaining(["Start…", "Dismiss"]));
    const note = d.doc.querySelector(".qnote") as any;
    for (const el of [box, note]) {
      expect(el.querySelector(".prop-brief strong").textContent).toBe("parity");
      expect(el.querySelector(".prop-from").textContent).toBe("proposed by sq's thinker · feature squad · start: brainstorm · autonomy: lfg");
    }
    expect(note.querySelector(".l2").textContent).toBe("Start squad fix-one?");
    expect(d.btns(note)).toContain("Start…");
    await d.click(box.querySelector(".prop-dismiss"));
    expect((d.doc.querySelector(".dismiss-why") as any).getAttribute("placeholder")).toBe("not now");
    expect((d.doc.querySelector(".dismiss-go") as any).disabled).toBe(false); // the reason is optional
    await d.click(d.doc.querySelector(".mclose"));
    await d.click(note);
    const foot = d.doc.querySelector(".qfoot");
    expect(d.btns(foot)).toEqual(expect.arrayContaining(["Start…", "Dismiss"]));
    expect(d.btns(foot)).not.toContain("Approve");
    await d.click(d.btn(foot, "Dismiss"));
    const why = d.doc.querySelector(".dismiss-why") as any;
    why.value = "later"; why.dispatchEvent(new d.w.Event("input", { bubbles: true }));
    await d.wait();
    await d.click(d.doc.querySelector(".dismiss-go"));
    expect(d.posts).toEqual([{ url: "api/proposal", project: "fixture", topic: "sq", id: "s1", why: "later" }]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a proposal's briefing stays inside its card: clipped on the Needs you list, scrolling in the squad box", async () => {
  const d = await proposalPage(proposal());
  try {
    // The mount loads no CSS: without the page's style every computed value is empty.
    const page = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");
    const st = d.doc.createElement("style"); st.textContent = page.match(/<style>([\s\S]*?)<\/style>/)![1]; d.doc.head.appendChild(st);
    await d.openBox();
    const overflow = (sel: string) => d.w.getComputedStyle(d.doc.querySelector(sel)).overflow;
    expect(overflow(".qnote .prop-brief")).toBe("hidden");
    expect(overflow(".prop .prop-brief")).toBe("auto");
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("Start… opens the Start squad dialog filled from the proposal, over its card; an unedited close asks nothing; Send posts the proposal ref", async () => {
  const d = await proposalPage(proposal());
  try {
    await d.click(d.btn(d.doc.querySelector(".qnote"), "Start…"));
    const dlg = d.dialog();
    expect(d.doc.querySelector(".qfoot")).not.toBeNull(); // the card stays open underneath
    const val = (sel: string) => (dlg.querySelector(sel) as any).value;
    expect([val(".start-text"), val(".start-slug"), val(".start-type"), val(".start-start"), val(".start-autonomy")]).toEqual([BRIEFING, "fix-one", "feature", "brainstorm", "lfg"]);
    expect(dlg.querySelector(".start-project")).toBeNull();
    expect(dlg.querySelector(".start-proj").textContent).toBe("fixture");
    expect(dlg.querySelector(".start-from").textContent).toBe("From the proposal by sq's thinker — edit anything before you start");
    // Escape in the dialog closes only the dialog, and asks nothing for the filled-in text.
    dlg.querySelector(".start-text").dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await d.wait();
    expect(d.dialog()).toBeNull();
    expect(d.doc.querySelector(".qfoot")).not.toBeNull();
    // An edited text asks first.
    await d.click(d.btn(d.doc.querySelector(".qfoot"), "Start…"));
    const text = d.dialog().querySelector(".start-text") as any;
    text.value = BRIEFING + "\nmore"; text.dispatchEvent(new d.w.Event("input", { bubbles: true }));
    await d.wait();
    await d.click(d.dialog().querySelector(".mclose"));
    expect(d.doc.querySelector(".start-discard")).not.toBeNull();
    await d.click(d.doc.querySelector(".start-discard-yes"));
    expect(d.dialog()).toBeNull();
    // A refusal keeps the dialog and shows the server's words; the accepted start closes it.
    await d.click(d.btn(d.doc.querySelector(".qfoot"), "Start…"));
    d.refuse("already starting proposal s1");
    await d.click(d.dialog().querySelector(".start-go"));
    for (let k = 0; k < 80 && !d.doc.querySelector(".toast"); k++) await d.wait(25); // a loaded host shows the refusal late
    expect(d.dialog()).not.toBeNull();
    expect((d.doc.querySelector(".toast") as any).textContent).toContain("already starting proposal s1");
    d.refuse(null);
    await d.click(d.dialog().querySelector(".start-go"));
    expect(d.dialog()).toBeNull();
    expect(d.posts[1]).toEqual({ url: "api/request", project: "fixture", action: "start", text: BRIEFING, slug: "fix-one", type: "feature", autonomy: "lfg", start: "brainstorm", backend: "orca", proposal: { topic: "sq", id: "s1" } });
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a proposal from the squad box without from or start fields: the dialog takes the defaults; a testing one has no start", async () => {
  const d = await proposalPage(proposal({ from: null, type: "testing", start: null, autonomy: null }));
  try {
    const box = await d.openBox();
    expect(box.querySelector(".prop-from").textContent).toBe("proposed by sq · testing squad · autonomy: checkpoints");
    await d.click(d.btn(box, "Start…"));
    const dlg = d.dialog();
    expect([".start-type", ".start-autonomy"].map((s) => dlg.querySelector(s).value)).toEqual(["testing", "checkpoints"]);
    expect(dlg.querySelector(".start-from").textContent).toBe("From the proposal by sq — edit anything before you start");
    await d.click(dlg.querySelector(".start-go"));
    expect(d.posts[0]).toEqual({ url: "api/request", project: "fixture", action: "start", text: BRIEFING, slug: "fix-one", type: "testing", autonomy: "checkpoints", backend: "orca", proposal: { topic: "sq", id: "s1" } });
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a starting proposal has Start… disabled; another repo's has a copy button instead", async () => {
  for (const prop of [proposal({ starting: true }), proposal({ repo_ok: false })]) {
    const d = await proposalPage(prop);
    try {
      const box = await d.openBox();
      const note = d.doc.querySelector(".qnote") as any;
      await d.click(note);
      for (const el of [box, note, d.doc.querySelector(".qfoot") as any]) {
        if (prop.starting) expect(d.btn(el, "Start…").disabled).toBe(true);
        else { expect(d.btns(el)).toContain("Copy command"); expect(d.btns(el)).not.toContain("Start…"); }
      }
      for (const el of [box, note]) expect(el.textContent).toContain(prop.starting ? "starting fix-one…" : "another repo — start it from a terminal");
      expect(d.r.errors).toEqual([]);
    } finally { await d.w.happyDOM.close(); }
  }
});

test("a squad start that failed stays on the page with its reason", async () => {
  const text = "starting a squad: tidy-up — failed: no account with room";
  const r = await mount({ ...board, requests: [{ label: "fixture", file: "squad-start-9", text, error: "no account with room", age_min: 3 }] });
  try {
    expect(r.root.textContent).toContain(text);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("studio bubble: Discuss with typed text posts it to the Studio's chat once and opens the chat on _studio", async () => {
  const r = await mountPage({ ...board, studio: [studio()] }, false, { "api/chat": { agent: "claude", source: "transcript", turns: [], sends: [] } });
  try {
    const posted: any[] = [], inner = r.window.fetch;
    r.window.fetch = async (url: any, o?: any) => {
      if (String(url) !== "api/chat" || !o) return inner(url, o);
      posted.push(JSON.parse(o.body));
      return { ok: true, status: 202, json: async () => ({ id: 8 }) } as any;
    };
    await openBubble(r);
    const box = r.root.querySelector(".studio-bub .studio-in") as any;
    box.value = "walk me through it"; box.dispatchEvent(new r.window.Event("input", { bubbles: true })); await wait();
    (r.root.querySelector(".studio-bub .studio-chat") as any).click(); await wait();
    expect(posted).toEqual([{ project: "fixture", topic: "_studio", wt: "/w/st", text: "walk me through it" }]);
    expect(r.urls).toContain("api/chat?project=fixture&topic=_studio&wt=%2Fw%2Fst");
    expect(r.root.querySelectorAll(".studio-bub").length).toBe(0);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});
