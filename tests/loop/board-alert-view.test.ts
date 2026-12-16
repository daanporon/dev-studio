// board-alert-view.test.ts — a system alert's parts (bin/board/alert-view.ts) and how the page shows them in Needs you
// and in the alert's window. Real page in happy-dom (board-mount).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alertView } from "../../bin/board/alert-view";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const board = { ...JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8")), project: "fixture", page_version: "v1" };

const PATH = "/srv/made-up/build-caches/very-long-folder-name/layers-and-more";
const TITLE = "Disk / low: 40.0 GB free (8%)";
const PARTS = ["Docker build cache: 500 GB (480 GB reclaimable)", `Host tidy ${PATH} (fixture): 12.0 GB (not judged)`,
  "Host tidy /srv/a; b (fixture): 8.0 GB (≥ keep; still in use)", "Docker images: 7.0 GB (2.0 GB reclaimable)",
  "Docker volumes: 5.0 GB (1.0 GB reclaimable)", "/srv/cache: 4.0 GB", "/srv/tmp: 3.0 GB", "Docker containers: 900 MB (0 MB reclaimable)"];
// The wording of bin/loop/reconcilers/disk-pressure.ts.
const ADVICE = "What to do: `docker builder prune` for the build cache, the Host tidy card for old worktrees and caches, and cleanup_tmp_globs / cleanup_trim_globs to let the loop clear a cache folder.";
const CLEARS = "Nothing is deleted for you; the card clears once free space is back above 18%.";
const DISK = `${TITLE}. Biggest consumers: ${PARTS.map((p, i) => `${i + 1}. ${p}`).join("; ")}. ${ADVICE} ${CLEARS}`;

test("the disk text gives one item per consumer, the advice line, and only the closing sentence besides", () => {
  expect(alertView(DISK, TITLE)).toEqual({ lead: ADVICE, items: PARTS, rest: CLEARS });
});

test("the disk text with no sizes read keeps that sentence under Details", () => {
  expect(alertView(`${TITLE}. No consumer sizes read yet. ${ADVICE} ${CLEARS}`, TITLE)).toEqual({ lead: ADVICE, items: [], rest: `No consumer sizes read yet. ${CLEARS}` });
});

test("a text with no list leads with its first sentence and keeps the whole text", () => {
  const text = "Orca 1.2.3 stopped answering at 10:00. Restart it on the host.";
  expect(alertView(text, "Orca is down")).toEqual({ lead: "Orca 1.2.3 stopped answering at 10:00.", items: [], rest: text });
  expect(alertView("Needs you: 1 removable.\nPress Remove", "Host tidy: fixture").lead).toBe("Needs you: 1 removable.");
  expect(alertView("Biggest consumers: 1. Docker build cache: 500 GB.", "Disk low").lead).toBe("Biggest consumers: 1. Docker build cache: 500 GB.");
  expect(alertView("Orca is down", "Orca is down")).toEqual({ lead: "", items: [], rest: "" });
});

const item = (over: any) => ({ squad: "_studio", label: "fixture", kind: "studio", card_squad: null, id: "a1", title: TITLE, titled: true, text: DISK, choices: [], options: [], act: null, age_min: 3, about: null, from: null, why: "free 8% < 15%", alert: alertView(DISK, TITLE), ...over });
const rig = async (rows: any[]) => {
  const r = await mount({ ...board, needs_you: rows, loop_notes: [] }, false);
  const w = r.window, doc = w.document, posts: any[] = [], copied: string[] = [];
  w.fetch = async (url: string, init?: any) => {
    if (init && init.body && /^api\/(answer|request)$/.test(String(url))) posts.push({ url: String(url), ...JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ id: 7 }), text: async () => "{}" };
  };
  Object.defineProperty(w, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(w.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { copied.push(t); } } });
  const wait = (ms = 60) => new Promise((x) => setTimeout(x, ms));
  const click = (el: any) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  for (let k = 0; k < 80 && doc.querySelectorAll(".qnote").length === 0; k++) await wait(25);
  const texts = (sel: string) => [...doc.querySelectorAll(sel)].map((e: any) => e.textContent.trim());
  return { r, w, doc, posts, copied, wait, click, texts };
};
const HINT = "click one to answer";

test("the card shows the advice line with a closed Details, a cut path copies whole, and the window shows the path whole", async () => {
  const { r, w, doc, posts, copied, wait, click, texts } = await rig([item({})]);
  try {
    expect(texts(".qnote .al-lead")[0]).toContain("What to do: docker builder prune");
    const det = doc.querySelector(".qnote details.al-more");
    expect(det.open).toBe(false);
    expect(det.querySelectorAll("li").length).toBe(8);
    expect(det.textContent).toContain("Why: free 8% < 15%");
    expect(det.textContent).not.toContain(PATH);
    click(det.querySelector("summary")); await wait();
    const copy = det.querySelector('button[aria-label="Copy the full path"]');
    click(copy); await wait();
    expect(copied).toEqual([PATH]);
    expect(doc.querySelector(".modal")).toBeNull(); // neither Details nor copy opens the card
    expect(doc.body.textContent).not.toContain(HINT);
    expect(texts(".qnote button.btn")).toEqual(["Dismiss"]);

    click(doc.querySelector(".qnote")); await wait();
    const body = doc.querySelector(".modal .qbody");
    expect(body.querySelector("details.al-more").open).toBe(false);
    expect(body.querySelectorAll("li").length).toBe(8);
    expect(body.textContent).toContain(PATH);
    // Enter on Details opens it; it does not dismiss the alert
    body.querySelector("summary").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); await wait();
    expect(posts).toEqual([]);
    const dismiss = [...doc.querySelectorAll(".modal .qfoot button")].find((b: any) => b.textContent === "Dismiss") as any;
    expect(dismiss.className).toBe("btn pri");
    expect([...doc.querySelectorAll(".modal .qfoot button")].filter((b: any) => /\bpri\b/.test(b.className)).length).toBe(1);
    click(doc.querySelector(".modal .mclose")); await wait();
    click(doc.querySelector(".qnote button.btn")); await wait(100);
    expect(posts).toEqual([expect.objectContaining({ url: "api/answer", topic: "_studio", id: "a1", answer: "" })]);
    expect(doc.querySelectorAll(".qnote").length).toBe(0); // gone at once, with no new board data
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

test("an alert with an action shows it first, then Show squad, then Dismiss, with one amber button in the window", async () => {
  const act = { action: "restart", label: "Restart", topic: "one" };
  const { r, w, doc, posts, wait, click, texts } = await rig([item({ act, card_squad: "one" })]);
  try {
    expect(texts(".qnote button.btn")).toEqual(["Restart", "Show squad", "Dismiss"]);
    click(doc.querySelector(".qnote")); await wait();
    const foot = [...doc.querySelectorAll(".modal .qfoot button")].filter((b: any) => !/[←→]/.test(b.textContent)) as any[];
    expect(foot.map((b) => b.textContent)).toEqual(["Restart", "Show squad", "Dismiss"]);
    expect(foot.filter((b) => /\bpri\b/.test(b.className)).map((b) => b.textContent)).toEqual(["Restart"]);
    // Enter never dismisses a card whose main button is its action
    doc.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); await wait();
    expect(posts).toEqual([]);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

test("the hint says to click one to answer only when a row can be answered, and a squad's question card is unchanged", async () => {
  const question = item({ squad: "one", kind: "question", id: "q1", title: "Which one?", text: "Which one should it be?", alert: undefined, why: null });
  const { r, w, doc } = await rig([item({}), question]);
  try {
    expect(doc.body.textContent).toContain(HINT);
    const card = [...doc.querySelectorAll(".qnote")].find((c: any) => c.textContent.includes("Which one?")) as any;
    expect(card.querySelector(".al")).toBeNull();
    expect(card.querySelector(".lndet").textContent).toBe("Which one should it be?");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});
