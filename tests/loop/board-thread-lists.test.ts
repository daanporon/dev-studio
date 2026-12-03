// board-thread-lists.test.ts — review-thread-gate-routing U5: the unit window shows the threads the squad's Thinker
// settled (folded) and the ones it sent back (open), each with its link and why; a unit with none shows neither.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const unit = (slug: string, threads: unknown) => ({ slug, state: "working", title: slug, about: null, done_text: null, check_text: null, plan: null, plan_unit: null,
  deps: [], dependents: [], ext_deps: [], pr: { num: 7, status: "open", url: "https://example.test/pull/7" }, threads });
const board = {
  ...empty,
  squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [], members: [], exposed: [],
    units: [unit("u1", { settled: [{ url: "https://example.test/t/1", why: "WHY-ONE" }, { url: null, why: "WHY-TWO" }], rejected: [{ url: "https://example.test/t/3", why: "WHY-BACK" }] }),
      unit("u2", null)] }],
  flow: { ...empty.flow, cards: ["u1", "u2"].map((slug) => ({ key: "fixture/sq/" + slug, project: "fixture", squad: "sq", slug, stage: "building" })), merged: [] },
};

test("the unit window lists the Thinker's settled and rejected threads", async () => {
  const r = await mount(board, false);
  const w = r.window, doc = w.document;
  const wait = () => new Promise((x) => setTimeout(x, 30));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const card = (slug: string) => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === slug) as any;
  const items = (cls: string) => [...doc.querySelectorAll(`.ud ${cls} li`)].map((li: any) => [li.querySelector("a")?.getAttribute("href") ?? null, li.textContent]);
  try {
    doc.getElementById("flow").open = true;
    await wait();
    await click(card("u1"));
    const settled = doc.querySelector(".ud .ud-settled") as any;
    expect(settled.querySelector("summary").textContent).toBe("Settled by the Thinker (2)");
    expect(settled.open).toBe(false);
    expect(items(".ud-settled")).toEqual([["https://example.test/t/1", "thread — WHY-ONE"], [null, "thread — WHY-TWO"]]);
    expect(doc.querySelector(".ud .ud-rejected summary")?.textContent).toBe("Rejected by the Thinker (1)");
    expect(items(".ud-rejected")).toEqual([["https://example.test/t/3", "thread — WHY-BACK"]]);
    await click(doc.querySelector(".ud-close"));
    await click(card("u2"));
    expect(doc.querySelector(".ud")).not.toBeNull();
    expect(doc.querySelector(".ud .ud-threads, .ud .ud-settled, .ud .ud-rejected")).toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM?.close?.(); }
}, 30000);
