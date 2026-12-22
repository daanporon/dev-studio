// board-self-start-card.test.ts — the two cards of a plan that started by itself, on the real board page in happy-dom, from the
// store the loop filled: what was started with OK and Stop it, and after Stop it what merged, what is held and how to release it.
import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";
import { LINE, ROOT, selfStartRig, T, type Rig } from "./self-start-fixture.ts";

const [U1, U2] = ["u1-add-the-note", "u2-show-the-note"];
const boardOf = (f: Rig) => {
  const env = { ...process.env, DS_STATE_ROOT: f.root, DS_WHO: "", DS_MEMBER: "", DS_BACKEND: "", DS_NOW: String(T + 500) };
  return { ...JSON.parse(Bun.spawnSync([join(ROOT, "bin", "board", "board.sh"), "shop", "--json"], { env }).stdout.toString()), page_version: "v1" };
};
async function started(): Promise<Rig> {
  const f = selfStartRig();
  f.pick("q-dir");
  expect(f.start().code).toBe(0);
  expect(f.register().code).toBe(0);
  await f.tick(T + 10);
  return f;
}
// The page on that store: its Needs-you titles, and the opened first card with its text, its answers and what a press posts.
async function page(f: Rig) {
  const board = boardOf(f), r = await mount(board, false, {}), w = r.window, d = w.document, posts: any[] = [], base = w.fetch;
  w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    posts.push({ url, ...JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const press = (el: any) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const all = (sel: string) => [...d.querySelectorAll(sel)] as any[];
  const rows = all("#needs + .qlist .qnote");
  return {
    r, posts, press, all, away: board.away ?? [], titles: rows.map((row) => row.querySelector(".l2").textContent),
    open: async () => { press(rows[0]); await until(() => all(".qbody").length); return all(".qbody")[0].textContent as string; },
    answers: () => all(".opts .opt").map((b) => b.querySelector(".l").textContent),
    send: async (n: number) => {
      press(all(".opts .opt")[n]);
      const send = () => all("button.pri").filter((b) => b.textContent === "Send" && !b.disabled);
      await until(() => send().length);
      press(send()[0]);
      await until(() => posts.length);
    },
  };
}
const over = (f: Rig) => { f.s.close(); rmSync(f.root, { recursive: true, force: true }); };

test("the started card is under Needs you with what you get, the steps, the pick, the Thinker's line, OK and Stop it", async () => {
  const f = await started();
  try {
    const p = await page(f), card = f.cards()[0]!;
    expect(p.titles).toEqual(["Started by itself: note"]);
    const text = await p.open();
    for (const part of ["The squad feat builds it now.", "What you get: a note on the page.", "Steps: 1) Add the note; 2) Show the note.",
      'Your pick: "Where does the note go?": on the page.', `The Thinker says: ${LINE}`]) expect(text).toContain(part);
    expect(p.answers()).toEqual(["OK", "Stop it"]);
    await p.send(1);
    expect(p.posts).toEqual([expect.objectContaining({ url: "api/answer", project: "shop", topic: "_studio", id: card.id, answer: "Stop it" })]);
    expect(p.r.errors).toEqual([]);
    // A self-start is told by its own card, never by the list of what happened while the operator was away.
    expect(p.away).toEqual([]);
    expect(p.r.window.document.body.textContent).not.toContain("While you were away");
  } finally { over(f); }
});

test("the started card stays after the work merged, and then says so", async () => {
  const f = await started();
  try {
    f.pr(U1, 7, { state: "MERGED" }); f.pr(U2, 8, { state: "MERGED" });
    await f.tick(T + 100);
    const p = await page(f);
    expect(p.titles).toEqual(["Started by itself: note"]);
    expect(await p.open()).toContain("Its work has merged.");
    expect(p.answers()).toEqual(["OK", "Stop it"]);
  } finally { over(f); }
});

test("after Stop it the Stopped card names the merged PR, the held PR, the paused unit and how to release them", async () => {
  const f = await started();
  try {
    f.pr(U1, 7, { state: "MERGED" }); f.pr(U2, 8);
    await f.tick(T + 100);
    f.press(f.cards()[0]!, "Stop it");
    await f.tick(T + 200);
    const p = await page(f);
    expect(p.titles).toEqual(["Stopped: note"]);
    const text = await p.open();
    for (const part of [`Already merged: #7 (${U1}).`, `Held open PRs: #8 (${U2}).`, "Paused units: none.", "Not started: none.", "approve the plan again when the Thinker asks, or have its units cancelled", "It stays while a PR is held."])
      expect(text).toContain(part);
    expect(p.answers()).toEqual([]);
    expect(p.away).toEqual([]);
    expect(p.r.errors).toEqual([]);

    // Dismissed while a PR is held: refused, and the card stays.
    const card = f.cards()[0]!, result = f.press(card, "dismiss");
    await f.tick(T + 300);
    expect(result()).toMatchObject({ kept: card.id, spend_refused: "a PR of the stopped plan is still held" });
    expect(f.cards().map((c) => c.id)).toEqual([card.id]);

    // The held PR is closed: a new card says so, and OK takes it away.
    f.s.db.run("UPDATE observed_prs SET state = 'CLOSED' WHERE pr = 8");
    await f.tick(T + 400);
    expect(f.cards().map((c) => [String(c.question).includes("Held open PRs: none."), c.options])).toEqual([[true, ["OK"]]]);
    f.press(f.cards()[0]!, "OK");
    await f.tick(T + 500);
    expect(f.cards()).toEqual([]);
  } finally { over(f); }
});

test("the Stopped card names a unit that had not started, a paused one and a closed one, each in one list", async () => {
  const f = await started();
  try {
    f.press(f.cards()[0]!, "Stop it");
    await f.tick(T + 100);
    const said = () => f.cards().map((c) => String(c.question));
    expect(said()[0]).toContain(`Paused units: none. Not started: ${U1}, ${U2}.`);

    // U1's PR was closed without a merge, and no Builder of it is paused: it is still named.
    f.pr(U1, 7, { state: "CLOSED" });
    await f.tick(T + 200);
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain(`Held open PRs: none. Paused units: none. Not started: ${U1}, ${U2}.`);
  } finally { over(f); }
});

test("a paused unit with no PR is under Paused units, not under Not started", async () => {
  const f = await started();
  try {
    f.pr(U1, 7);
    f.s.db.run("UPDATE units SET pr = NULL WHERE slug = ?", [U1]);
    f.press(f.cards()[0]!, "Stop it");
    await f.tick(T + 100);
    const p = await page(f);
    expect(await p.open()).toContain(`Paused units: ${U1}. Not started: ${U2}.`);
  } finally { over(f); }
});

test("the Stopped card goes when the plan's units are cancelled", async () => {
  const f = await started();
  try {
    f.pr(U2, 8);
    f.press(f.cards()[0]!, "Stop it");
    await f.tick(T + 100);
    expect(f.cards().map((c) => c.kind)).toEqual(["plan_stopped"]);
    f.s.db.run("UPDATE units SET status = 'cancelled' WHERE squad = 'feat'");
    await f.tick(T + 200);
    expect(f.cards()).toEqual([]);
  } finally { over(f); }
});
