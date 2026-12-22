// board-main-red-card.test.ts — the red-main card on the real board page in happy-dom, from the store the loop filled:
// under Needs you, with its three answers, and the picked one is posted for the loop's `dismiss`.
import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";
import { HOUR, mainRedFixture, MIN, run, T } from "./main-red-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");

test("the card is under Needs you with its three answers, and the picked one is sent", async () => {
  const f = mainRedFixture([{ project: "shop", topic: "feat", repo: "acme/shop" }]);
  try {
    f.set("acme/shop", [run(3, "failure", T), run(2, "failure", T - MIN), run(1, "success", T - HOUR)]);
    await f.tick(T);
    const out = Bun.spawnSync([join(ROOT, "bin", "board", "board.sh"), "shop", "--json"], { env: { ...process.env, DS_STATE_ROOT: f.dir, DS_WHO: "", DS_MEMBER: "", DS_BACKEND: "" } });
    const board = { ...JSON.parse(out.stdout.toString()), page_version: "v1" };
    expect(board.needs_you.map((n: any) => n.title)).toEqual(["Main is red: tests"]);
    const r = await mount(board, false, {}), w = r.window, posts: any[] = [], base = w.fetch;
    w.fetch = async (url: string, init?: any) => {
      if (init?.method !== "POST") return base(url, init);
      posts.push({ url, ...JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const press = (el: any) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    const rows = [...w.document.querySelectorAll("#needs + .qlist .qnote")] as any[];
    expect(rows.map((row) => row.querySelector(".l2").textContent)).toEqual(["Main is red: tests"]);
    press(rows[0]);
    const answers = () => [...w.document.querySelectorAll(".opts .opt")] as any[];
    await until(() => answers().length);
    expect(answers().map((b) => b.querySelector(".l").textContent)).toEqual(["Start a fix", "Someone else has it", "Ignore until green"]);
    press(answers()[0]);
    const send = () => ([...w.document.querySelectorAll("button.pri")] as any[]).filter((b) => b.textContent === "Send" && !b.disabled);
    await until(() => send().length);
    press(send()[0]);
    await until(() => posts.length);
    expect(posts).toEqual([expect.objectContaining({ url: "api/answer", project: "shop", topic: "_studio", id: f.cards("shop")[0]!.id, answer: "Start a fix" })]);
    expect(r.errors).toEqual([]);
  } finally { f.s.close(); rmSync(f.dir, { recursive: true, force: true }); }
});
