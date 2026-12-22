// board-proposal-discuss.test.ts — proposal-discuss U4: the Discuss button on a proposal, mounted on the real page:
// where it sits, the one chat message it posts to the project's Studio, and why it is off.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const proposal = (over: any = {}) => ({ id: "c1", proposal_id: "c1", topic: "prd-1", framing: "The ticket.", from: "Linear", type: "feature", start: null,
  autonomy: "checkpoints", answers: null, repo_ok: true, starting: false, command: null, ...over });
const card = (p: any, squad = "") => ({ squad, label: "fixture", kind: "approval", from: p.from, text: "Proposed squad: " + p.topic, id: null, proposal_id: p.id,
  title: `Start squad ${p.topic}?`, titled: true, choices: [], suggestion: null, why: null, options: [], age_min: null, command: p.command, proposal: p });
const STUDIO = [{ label: "fixture", wt: "wt-s", adopted: true, unread: 0, reply_due: 0, reply_at: null }];

async function open(p: any, studio: any[] = STUDIO, squads: any[] = []) {
  const b = { ...empty, project: "fixture", page_version: "v1", squads, needs_you: [card(p, squads[0]?.topic ?? "")], studio };
  const r = await mount(b, false);
  const w = r.window, d = w.document, posts: any[] = [];
  let held: ((v: any) => void) | null = null, refusal: string | null = null, hold = false;
  w.fetch = async (url: string, init?: any) => {
    const answer = (status: number, body: any) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (init?.method !== "POST") return answer(200, {});
    posts.push({ url: String(url), ...JSON.parse(init.body) });
    if (hold) await new Promise((x) => { held = x; });
    return refusal ? answer(409, { error: refusal }) : answer(202, { ok: true, id: 7 });
  };
  const wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  const until = async (get: () => any) => { for (let k = 0; k < 120 && !get(); k++) await wait(25); return get(); };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const note = () => d.querySelector(".qnote") as any;
  await until(note);
  const labels = (el: any) => [...el.querySelectorAll("button")].map((x: any) => x.textContent.trim());
  return { w, d, posts, wait, until, click, note, labels, button: () => note().querySelector("button.prop-discuss") as any,
    hold: () => { hold = true; }, release: async () => { held?.(null); await wait(); }, refuse: (m: string) => { refusal = m; },
    close: () => w.happyDOM.close() };
}

test("the message names the read command and stays under the chat's 2000 characters with long names", async () => {
  const slug = "s".repeat(64), t = await open(proposal({ topic: slug, from: "p".repeat(500) }));
  try {
    await t.click(t.button());
    const text = t.posts[0].text as string;
    expect(text.length).toBeLessThan(2000);
    expect(text).toStartWith(`Discuss proposed squad ${slug} (c1, proposed by ${"p".repeat(100)})`);
    expect(text).not.toContain("p".repeat(101));
    expect(text).toContain("`~/.dev-studio/bin/ds proposal show fixture - c1`");
    expect(text).toContain("Do not start or dismiss it yourself");
  } finally { await t.close(); }
});

test("Discuss sits before Start…, posts one chat message to the Studio, opens its chat and reads Discussed", async () => {
  const t = await open(proposal());
  try {
    expect(t.labels(t.note())).toEqual(["Discuss", "Start…"]);
    expect(t.button().className).toBe("btn sm prop-discuss");
    expect(t.note().querySelector(".prop-why")).toBeNull();
    t.hold();
    await t.click(t.button());
    expect(t.button().textContent).toBe("Sending…");
    expect(t.button().disabled).toBe(true);
    await t.click(t.button());
    expect(t.posts.length).toBe(1);
    await t.release();
    expect(t.posts[0]).toMatchObject({ url: "api/chat", project: "fixture", topic: "_studio", wt: "wt-s" });
    expect(t.posts[0].text).toContain("ds proposal show fixture - c1`");
    expect(await t.until(() => t.d.querySelector(".chat-modal"))).not.toBeNull();
    expect(t.button().textContent).toMatch(/^Discussed \d\d:\d\d$/);
    expect(t.button().disabled).toBe(false);
    expect(t.button().title).toContain("press again to send it again");
    expect(t.labels(t.note())).toContain("Start…");
  } finally { await t.close(); }
});

test("a watched-folders proposal is discussed as by Watched folders", async () => {
  const t = await open(proposal({ from: "Watched folders" }));
  try {
    await t.click(t.button());
    expect(t.posts[0].text).toContain("(c1, proposed by Watched folders)");
  } finally { await t.close(); }
});

test("a refusal is toasted with the chat route's words and the card stays as it was", async () => {
  const t = await open(proposal());
  try {
    t.refuse("no live member");
    await t.click(t.button());
    expect(t.d.querySelector(".toast")!.textContent).toBe("not sent: no live member");
    expect(t.button().textContent).toBe("Discuss");
    expect(t.d.querySelector(".chat-modal")).toBeNull();
  } finally { await t.close(); }
});

test("off with a visible reason without an adopted Studio for the project, and while the squad is starting", async () => {
  for (const [p, studio, why] of [
    [proposal(), [], "has not adopted this project's Studio"],
    [proposal(), [{ ...STUDIO[0], adopted: false }], "has not adopted this project's Studio"],
    [proposal(), [{ ...STUDIO[0], label: "other" }], "has not adopted this project's Studio"],
    [proposal({ starting: true }), STUDIO, "starting the squad…"],
    [proposal({ id: "c1`; id", proposal_id: "c1`; id" }), STUDIO, "id is not a plain word"],
  ] as const) {
    const t = await open(p, [...studio]);
    try {
      expect(t.button().disabled).toBe(true);
      expect(t.note().querySelector(".prop-why").textContent).toContain(why);
      await t.click(t.button());
      expect(t.posts).toEqual([]);
    } finally { await t.close(); }
  }
});

test("the question window and the squad's Proposed squads box have it too, before the start button", async () => {
  const p = proposal({ id: "s1", proposal_id: "s1", from: "thinker", repo_ok: false, command: "approve-fix.sh fixture sq s1" });
  const sq = { label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [], units: [], prs: [], members: [], proposals: [p] };
  const t = await open(p, STUDIO, [sq]);
  try {
    await t.click(t.note());
    const foot = await t.until(() => t.d.querySelector(".mbox .qfoot")) as any;
    const f = t.labels(foot);
    expect(f.slice(f.indexOf("Dismiss"), f.indexOf("Dismiss") + 3)).toEqual(["Dismiss", "Discuss", "Copy command"]);
    await t.click([...t.d.querySelectorAll(".mbox .mclose")].pop());
    (t.d.getElementById("squads") as any).open = true;
    await t.wait();
    await t.click(t.d.querySelector(".row.squad"));
    const head = await t.until(() => t.d.querySelector(".prop .prop-head")) as any;
    expect(t.labels(head)).toEqual(["Discuss", "Copy command", "Dismiss"]);
    await t.click(head.querySelector("button.prop-discuss"));
    expect(t.posts.map((x: any) => [x.url, x.wt])).toEqual([["api/chat", "wt-s"]]);
    expect(t.posts[0].text).toContain("proposed by sq's thinker");
    expect(t.posts[0].text).toContain("ds proposal show fixture sq s1`");
  } finally { await t.close(); }
});
