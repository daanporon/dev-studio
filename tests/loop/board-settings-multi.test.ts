// board-settings-multi.test.ts — a setting with a set of values (ticket_watch_events, the day keys) draws one toggle chip
// per value and saves the pressed ones in canonical form. Split from board-settings-page.test.ts (the settings rows plan,
// KTD7) so the unit that rebuilds these controls owns its own file. The real page runs in happy-dom.
import { expect, test } from "bun:test";
import { row, settingsPage as start } from "./board-settings-dom";

const pressed = (b: any) => b.getAttribute("aria-pressed") === "true";

// ticket_watch_events is one chip per value; a change saves the comma list in canonical order.
const EVENTS = { group: "Review", key: "ticket_watch_events", comment: "what the watch hands on", value: "mentions", source: "default", env: "", multi: ["assigned", "comments", "mentions"], ticked: ["mentions"] };

test("a multi-choice setting draws chips and saves the ticked values in canonical order", async () => {
  const p = await start({ extra: {} });
  const posts: any[] = [];
  const f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => {
    if (init?.method === "POST" && String(url) === "api/limits") posts.push(JSON.parse(init.body));
    return String(url).startsWith("api/limits?") ? Promise.resolve({ ok: true, status: 200, json: async () => ({ limits: [EVENTS], groups: ["Review"] }) }) : f(url, init);
  };
  try {
    await p.click(() => p.gear());
    await p.click(() => p.item("Review"));
    const boxes = () => [...p.doc.querySelectorAll('#settings .set-chips[aria-label="ticket_watch_events"] button.chip')] as any[];
    expect(boxes().map((b) => [b.textContent.trim(), pressed(b)])).toEqual([["assigned", false], ["comments", false], ["mentions", true]]);
    await p.click(boxes()[0]);
    expect(boxes().map(pressed)).toEqual([true, false, true]);
    const save = [...p.doc.querySelectorAll("#settings button")].find((b: any) => /^Save/.test(b.textContent)) as any;
    await p.click(save);
    expect(posts.map((b) => [b.key, b.value])).toEqual([["ticket_watch_events", "assigned,mentions"]]);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
});

// The day keys are weekday chips: any saved spelling shows as pressed chips, a change saves the canonical form.
const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAYS = { group: "Review", key: "briefing_days", comment: "days the brief is sent", value: "mon-wed,fri", source: "default", env: "", multi: WEEK, week: true, ticked: ["mon", "tue", "wed", "fri"] };

test("a day setting shows its range as ticked days and saves daily, mon-fri or a list", async () => {
  const p = await start({ extra: {} });
  const posts: any[] = [];
  const f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => {
    if (init?.method === "POST" && String(url) === "api/limits") {
      const body = JSON.parse(init.body);
      posts.push(body);
      if (body.value === "") return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: "briefing_days must be daily, or days" }) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    }
    return String(url).startsWith("api/limits?") ? Promise.resolve({ ok: true, status: 200, json: async () => ({ limits: [DAYS], groups: ["Review"] }) }) : f(url, init);
  };
  try {
    await p.click(() => p.gear());
    await p.click(() => p.item("Review"));
    const boxes = () => [...p.doc.querySelectorAll('#settings .set-chips[aria-label="briefing_days"] button.chip')] as any[];
    const ticked = () => boxes().filter(pressed).map((b) => b.textContent.trim().toLowerCase());
    expect(boxes().map((b) => b.textContent)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    const toggle = async (...days: string[]) => { for (const d of days) await p.click(boxes()[WEEK.indexOf(d)]); };
    const save = () => [...p.doc.querySelectorAll("#settings button")].find((b: any) => /^Save/.test(b.textContent)) as any;
    const saved = async () => { await p.click(save()); return posts.at(-1).value; };
    expect(ticked()).toEqual(["mon", "tue", "wed", "fri"]);
    await toggle("sat"); await toggle("sat");
    expect(save()).toBeFalsy();   // back to what is saved: nothing to save
    await toggle("thu", "sat", "sun");
    expect(await saved()).toBe("daily");
    await toggle("sat");   // the saved mock row is unchanged, so each case starts from it
    await toggle("sat", "thu");
    expect(await saved()).toBe("mon-fri");
    await toggle("sun");
    expect(await saved()).toBe("mon,tue,wed,fri,sun");
    await toggle("mon", "tue", "wed", "fri");
    expect(ticked()).toEqual([]);
    expect(await saved()).toBe("");
    expect(row(p.doc, "briefing_days").querySelector(".err").textContent).toContain("briefing_days must be daily");
  } finally { await p.w.happyDOM.close(); }
});
