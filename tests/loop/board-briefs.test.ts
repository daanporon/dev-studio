// The Briefs section: one brief under a row with previous, the date and its month calendar, next and Latest.
// The real page mounted in happy-dom on a fixture board. Assertions are on counts and text, never on elements.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
// Newest first. 9 Jan 2026 is a Friday and 12 Jan a Monday; there is a brief in November and none in December.
const DATES = ["2026-01-13", "2026-01-12", "2026-01-09", "2026-01-08", "2025-11-20"];
const briefings = (dates = DATES) => dates.map((date, i) => (i ? { date } : { date, markdown: "Body of " + date }));
const stored = Object.fromEntries(DATES.map((d) => ["api/briefing?project=fixture&date=" + d, { markdown: "Body of " + d }]));

async function open(over: any = {}, before?: (w: any) => void) {
  const b: any = { ...empty, project: "fixture", projects: [{ label: "fixture" }], briefing_schedule: null, briefings: briefings(), ...over };
  const r = await mount(b, false, stored, (w) => { w.localStorage.setItem("b:briefs", "true"); before?.(w); });
  const w = r.window, doc = w.document;
  const q = (sel: string) => doc.querySelector(sel) as any, n = (sel: string) => doc.querySelectorAll(sel).length;
  const click = async (sel: string) => (await until(() => q(sel))).click();
  const body = () => String(q("#briefs .brief-panel")?.textContent ?? "");
  const shows = (d: string) => until(() => body().includes("Body of " + d));
  const openCal = async () => { await click('[data-brief="date"]'); await until(() => n(".brief-cal") === 1); };
  const focused = () => String(doc.activeElement?.getAttribute("data-date") ?? doc.activeElement?.getAttribute("data-brief") ?? "");
  const poll = () => doc.dispatchEvent(new w.Event("visibilitychange"));
  await until(() => n("#briefs") === 1);
  return { b, w, q, n, click, body, shows, openCal, focused, poll, close: () => w.happyDOM.close() };
}
const disabled = (t: any, k: string) => t.q(`[data-brief="${k}"]`).disabled;

test("previous skips a weekend; each arrow is disabled at its end of the list", async () => {
  const t = await open();
  try {
    await t.shows("2026-01-13");
    expect(disabled(t, "next")).toBe(true);
    expect(t.n('[data-brief="latest"]')).toBe(0);
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-12");
    expect(t.n('[data-brief="latest"]')).toBe(1);
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-09");
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-08");
    await t.click('[data-brief="prev"]');
    await t.shows("2025-11-20");
    await until(() => disabled(t, "prev"));
    expect(disabled(t, "next")).toBe(false);
    await t.click('[data-brief="latest"]');
    await t.shows("2026-01-13");
  } finally { t.close(); }
});

test("the list of days is gone", async () => {
  const t = await open();
  try {
    await t.shows("2026-01-13");
    expect(t.n("#briefs .brief-panel")).toBe(1);
    expect(t.n("#briefs .brief-day, #briefs .brief-week")).toBe(0);
  } finally { t.close(); }
});

test("a calendar pick loads that day; a day without a brief is disabled", async () => {
  const t = await open();
  try {
    await t.openCal();
    expect(t.n(".bcal-day:not([disabled])")).toBe(4);
    expect(t.q('[data-date="2026-01-10"]').disabled).toBe(true);
    expect(t.q('[data-date="2026-01-08"]').getAttribute("aria-label")).toContain("8 January 2026");
    await t.click('[data-date="2026-01-08"]');
    await t.shows("2026-01-08");
    expect(t.n(".brief-cal")).toBe(0);
  } finally { t.close(); }
});

test("month arrows stop at the first and last month with a brief", async () => {
  const t = await open();
  try {
    await t.openCal();
    expect(t.q('[data-cal="next"]').disabled).toBe(true);
    await t.click('[data-cal="prev"]');
    await until(() => t.q(".bcal-head b").textContent === "December 2025");
    expect(t.q('[data-cal="prev"]').disabled).toBe(false);
    await t.click('[data-cal="prev"]');
    await until(() => t.q(".bcal-head b").textContent === "November 2025");
    expect(t.q('[data-cal="prev"]').disabled).toBe(true);
  } finally { t.close(); }
});

test("the calendar opens on the shown day's month with focus on that day, and has a name", async () => {
  const t = await open();
  try {
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-12");
    await t.openCal();
    await until(() => t.focused() === "2026-01-12");
    expect(t.q(".brief-cal").getAttribute("aria-label")).toBe("Choose a day with a brief");
  } finally { t.close(); }
});

test("Escape closes the calendar and returns focus to the date", async () => {
  const t = await open();
  try {
    await t.openCal();
    await until(() => t.focused() === "2026-01-13");
    await new Promise((r) => t.w.setTimeout(r, 50));
    await until(() => {
      t.w.document.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return t.n(".brief-cal") === 0;
    });
    expect(t.focused()).toBe("date");
  } finally { t.close(); }
});

test("a click outside closes the calendar, a click inside does not", async () => {
  const t = await open();
  try {
    await t.openCal();
    const down = (el: any) => el.dispatchEvent(new t.w.Event("pointerdown", { bubbles: true }));
    await new Promise((r) => t.w.setTimeout(r, 100));
    down(t.q(".bcal-head b"));
    await new Promise((r) => t.w.setTimeout(r, 100));
    expect(t.n(".brief-cal")).toBe(1);
    await until(() => { down(t.w.document.body); return t.n(".brief-cal") === 0; });
  } finally { t.close(); }
});

test("a new brief moves the newest view along and leaves a picked older day", async () => {
  const t = await open();
  try {
    await t.shows("2026-01-13");
    t.b.briefings = briefings(["2026-01-14", ...DATES]);
    t.poll();
    await t.shows("2026-01-14");
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-13");
    t.b.briefings = briefings(["2026-01-15", "2026-01-14", ...DATES]);
    t.poll();
    await until(() => t.q("#briefs summary").textContent.includes("15 Jan"));
    expect(t.body()).toContain("Body of 2026-01-13");
  } finally { t.close(); }
});

for (const how of ["the next arrow", "the calendar"]) {
  test(`after reaching the newest with ${how}, a new brief still moves the view along`, async () => {
    const t = await open();
    try {
      await t.click('[data-brief="prev"]');
      await t.shows("2026-01-12");
      if (how === "the calendar") { await t.openCal(); await t.click('[data-date="2026-01-13"]'); }
      else await t.click('[data-brief="next"]');
      await t.shows("2026-01-13");
      t.b.briefings = briefings(["2026-01-14", ...DATES]);
      t.poll();
      await t.shows("2026-01-14");
    } finally { t.close(); }
  });
}

test("Read on the card shows the newest after an older day was picked", async () => {
  const need = { id: "brief-2026-01-13", label: "fixture", project: "fixture", squad: "_studio", kind: "question", title: "New morning brief", titled: true, text: "New morning brief", choices: [], options: ["Mark read"], act: null, age_min: 1, about: null };
  const t = await open({ needs_you: [need] });
  try {
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-12");
    const read = await until(() => [...t.w.document.querySelectorAll("button")].find((x: any) => x.textContent.trim() === "Read") as any);
    read.click();
    await t.shows("2026-01-13");
  } finally { t.close(); }
});

test("a change of project goes back to the newest and drops the loaded briefs", async () => {
  const t = await open();
  try {
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-12");
    t.b.project = "other";
    t.b.briefings = briefings();
    t.poll();
    await t.shows("2026-01-13");
    // The other project has no stored answer for this day: a kept brief would show fixture's text.
    await t.click('[data-brief="prev"]');
    await until(() => t.q('[data-brief="date"]').textContent.includes("12 Jan"));
    await new Promise((r) => t.w.setTimeout(r, 400));
    expect(t.body()).not.toContain("Body of 2026-01-12");
  } finally { t.close(); }
});

test("a failed load shows its error on that day only, and Try again loads it", async () => {
  let fail = true;
  const t = await open({}, (w) => {
    const real = w.fetch.bind(w);
    w.fetch = async (url: any, ...a: any[]) => (fail && String(url).includes("date=2026-01-12") ? { ok: false, status: 500, json: async () => ({ error: "made-up failure" }) } : real(url, ...a));
  });
  try {
    await t.click('[data-brief="prev"]');
    await until(() => t.q(".brief-err")?.textContent.includes("made-up failure"));
    await t.click('[data-brief="prev"]');
    await t.shows("2026-01-09");
    expect(t.n(".brief-err")).toBe(0);
    await t.click('[data-brief="next"]');
    await until(() => t.n(".brief-err") === 1);
    fail = false;
    await t.click('[data-brief="retry"]');
    await t.shows("2026-01-12");
    expect(t.n(".brief-err")).toBe(0);
  } finally { t.close(); }
});

for (const [heading, repeated] of [
  ["Tue 13 Jan", false], ["Tuesday 13 Jan", false], ["Tue, 13 Jan", false], ["Tuesday, 13 January 2026", false],
  ["Mon 12 Jan", true], ["Tue 13 Feb", true], ["Needs you", true],
] as const) {
  test(`a first heading "${heading}" ${repeated ? "stays" : "is not repeated"}`, async () => {
    const t = await open({ briefings: [{ date: "2026-01-13", markdown: `# ${heading}\n\nBody of 2026-01-13` }] });
    try {
      await t.shows("2026-01-13");
      expect(t.body().includes(heading)).toBe(repeated);
      expect(t.n("#briefs .brief-panel .bhead")).toBe(0);
    } finally { t.close(); }
  });
}

for (const [heading, repeated] of [["Thu 17 Sep", false], ["Thursday 17 Sept", false], ["Thu 17 Oct", true]] as const) {
  test(`in September a first heading "${heading}" ${repeated ? "stays" : "is not repeated"}`, async () => {
    const t = await open({ briefings: [{ date: "2026-09-17", markdown: `# ${heading}\n\nBody of 2026-09-17` }] });
    try {
      await t.shows("2026-09-17");
      expect(t.body().includes(heading)).toBe(repeated);
    } finally { t.close(); }
  });
}
