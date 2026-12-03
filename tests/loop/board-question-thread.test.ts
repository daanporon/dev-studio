// question-threads U2: a follow-up question's "Continues:" line and its folded earlier steps, on the real page (happy-dom),
// from the board data of a fixture squad with one plain question and one carrying a two-step `thread`.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildBoard } from "../../bin/board/board-data.ts";
import { mount } from "./board-mount";
import { open } from "../../bin/loop/core/store.ts";

const REPO = join(import.meta.dir, "../..");
const root = mkdtempSync(join(tmpdir(), "zzthread-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ask = (id: string, over: any) => ({ id, asker: "lead", blocking: true, title: "Title " + id, question: "Body of " + id, since: "2026-11-30T10:00:00Z", ...over });
const thread = [
  { id: "a", title: "Which **release** first?", since: "2026-11-28T10:00:00Z", answer: "Fix the `releases`", because: "the operator picked releases" },
  { id: "b", title: "Move the tickets?", since: "2026-11-29T10:00:00Z", answer: null, because: "you asked about **squads** instead" },
];

function board() {
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const waiting_on_you = [ask("plain", {}), ask("next", { follows: "b", thread }), ask("talked", { card_wt: "wtLead" })];
  writeFileSync(join(root, "p", "squads", "t.json"), JSON.stringify({ task_id: "t", repo: "path:/r/p", status: "running", members: [{ role: "lead", wt: "wtLead" }], units: [], worktrees: [], waiting_on_you }));
  const r = spawnSync(join(REPO, "bin/ds"), ["import"], { env: { ...process.env, DS_STATE_ROOT: root }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const store = open(root);
  const at = Date.parse("2026-11-30T11:00:00Z") / 1000;
  store.upsert("observed_chat", { project: "p", wt: "wtLead" }, { turns: JSON.stringify([{ role: "user", text: "ok", at, from: "operator" }, { role: "assistant", text: "yes", at: at + 5 }]), updated_at: at });
  store.close();
  return buildBoard("p", "", root) as any;
}

test("the board data carries follows and thread, empty on a plain question", () => {
  const b = board(), qs = b.squads[0].questions, needs = b.needs_you.filter((n: any) => n.id === "next" || n.id === "plain");
  for (const list of [qs, needs]) {
    const by = Object.fromEntries(list.map((q: any) => [q.id, q]));
    expect(by.plain.follows).toBeNull();
    expect(by.plain.thread).toEqual([]);
    expect(by.next.follows).toBe("b");
    expect(by.next.thread).toEqual(thread);
  }
});

test("the row says what it continues and the card unfolds the earlier steps, newest first; a plain question has neither", async () => {
  const r = await mount(board());
  const w = r.window, d = w.document;
  const wait = () => new Promise((x) => setTimeout(x, 60));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  try {
    await click(d.getElementById("sq-p/t"));
    for (const sel of [".qnote", ".qrow"]) {
      const rows = [...d.querySelectorAll(sel)] as any[];
      const next = rows.find((e) => e.textContent.includes("Title next")), plain = rows.find((e) => e.textContent.includes("Title plain"));
      expect(next.querySelector(".qcont").textContent).toBe("Continues: Move the tickets?");
      expect(plain.querySelector(".qcont")).toBeNull();
    }
    const notes = () => [...d.querySelectorAll(".qnote")] as any[];
    await click(notes().find((e) => e.textContent.includes("Title next")));
    const fold = d.querySelector(".mbox details.qthread") as any;
    expect(fold.open).toBeFalsy();
    expect(fold.querySelector("summary").textContent).toBe("Earlier in this thread (2)");
    const steps = [...fold.querySelectorAll("li")] as any[];
    expect(steps.map((e) => e.textContent.replace(/\s+/g, " ").trim())).toEqual([
      "Move the tickets? — Moved on: you asked about squads instead",
      "Which release first? — You said: Fix the releases",
    ]);
    expect(steps[0].querySelector(".qsaid strong").textContent).toBe("squads");
    expect(steps[1].querySelector(".qstep strong").textContent).toBe("release");
    expect(steps[1].querySelector(".qsaid code").textContent).toBe("releases");
    await click(d.querySelector(".mbox .mclose"));
    await click(notes().find((e) => e.textContent.includes("Title plain")));
    expect(d.querySelector(".mbox")).not.toBeNull();
    expect(d.querySelector(".mbox .qthread")).toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

test("a question discussed in the terminal says since when, in the list, the row and the card; others do not", async () => {
  const b = board(), at = "2026-11-30T11:00:00.000Z";
  for (const list of [b.squads[0].questions, b.needs_you]) {
    const by = Object.fromEntries(list.map((q: any) => [q.id, q]));
    expect(by.talked.discussed_at).toBe(at);
    expect(by.plain.discussed_at).toBeNull();
  }
  const r = await mount(b);
  const w = r.window, d = w.document;
  const wait = () => new Promise((x) => setTimeout(x, 60));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  try {
    await click(d.getElementById("sq-p/t"));
    for (const sel of [".qnote", ".qrow"]) {
      const rows = [...d.querySelectorAll(sel)] as any[];
      const talked = rows.find((e) => e.textContent.includes("Title talked")), plain = rows.find((e) => e.textContent.includes("Title plain"));
      expect(talked.querySelector(".qdisc").textContent).toStartWith("Discussed in the terminal since ");
      expect(plain.querySelector(".qdisc")).toBeNull();
    }
    await click(([...d.querySelectorAll(".qnote")] as any[]).find((e) => e.textContent.includes("Title talked")));
    expect(d.querySelector(".mbox .qdisc").textContent).toStartWith("Discussed in the terminal since ");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});
