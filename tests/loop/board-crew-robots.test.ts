// The Crew list of an opened squad, mounted on the real page: each row starts with the member's robot, saying what the dot said.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));

async function firstCell(member: any) {
  const board = {
    ...empty, project: "fixture", page_version: "v1",
    squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [], units: [],
      members: [{ label: "m1", wt: "wt-1", role: "builder", ...member }] }],
  };
  const r = await mount(board, false);
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  try {
    for (let i = 0; i < 200 && !doc.querySelectorAll(".row.squad").length; i++) await wait(25);
    doc.querySelector(".row.squad")!.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    for (let i = 0; i < 200 && !doc.querySelectorAll(".crew .m:not(.head)").length; i++) await wait(25);
    const e: any = doc.querySelector(".crew .m:not(.head)")?.firstElementChild;
    expect(r.errors).toEqual([]);
    return { cls: e?.getAttribute("class"), state: e?.getAttribute("data-state"), say: e?.getAttribute("aria-label"), tip: e?.getAttribute("title") };
  } finally { await w.happyDOM.close(); }
}

for (const [name, member, state, say] of [
  ["working", { state: "working" }, "work", "working"],
  ["idle", { state: "idle" }, "idle", "idle"],
  ["needs you", { state: "working", terminals: 2 }, "need", "2 live sessions in one worktree"],
  ["paused", { state: "paused", pause: { state: "paused" } }, "pause", "Paused"],
  ["pausing and still working", { state: "pausing", working: true, pause: { state: "pausing" } }, "work", "Pausing"],
  ["pausing and at rest", { state: "pausing", pause: { state: "pausing" } }, "pause", "Pausing"],
  ["resuming", { state: "resuming", pause: { state: "resuming" } }, "pause", "Resuming"],
  ["broken", { state: "gone", broken: true }, "broken", "stopped unexpectedly"],
] as [string, any, string, string][]) test(`a ${name} member's Crew row starts with its robot`, async () => {
  expect(await firstCell(member)).toEqual({ cls: "robot", state, say, tip: say });
});

test("a role without a robot keeps the dot in its Crew row", async () => {
  expect((await firstCell({ role: "other", state: "working" })).cls).toStartWith("dot");
});
