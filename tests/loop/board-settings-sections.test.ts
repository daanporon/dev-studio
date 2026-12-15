// board-settings-sections.test.ts — settings-screen-layout-redesign U2: one page per settings group, one Save bar for
// all of them, and a question before unsaved edits are left behind. The real page runs in happy-dom.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitsJson } from "../../bin/board/board-data.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open as openStore } from "../../bin/loop/core/store.ts";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const row = (group: string, key: string, value = "1", extra: any = {}) => ({ group, key, comment: "about " + key, value, source: "default", env: "", ...extra });
const LIMITS = [row("PRs & merging", "auto_merge", "off"), row("PRs & merging", "pr_cap", "3", { source: "override" }), row("Review", "review_rounds", "3"), row("Self-review", "self_review", "off")];
const API = { limits: LIMITS, groups: ["PRs & merging", "Review", "Self-review"], group_slugs: { "PRs & merging": "prs", Review: "review", "Self-review": "self-review" } };

const ROLES = { roles: [{ role: "builder", agent: "claude", model: "opus", effort: "", spawn: "always", fallbacks: "", plan: "", source: "default" }],
  catalog: [{ agent: "claude", model: "opus", label: "Opus", efforts: ["high"] }], plans: {} };

const SKILLS = { groups: ["g"], roles: [{ role: "builder", override: false, other: { level: "on" }, hooks: [], mcp: [],
  skills: [{ name: "alpha", group: "g", level: "on" }, { name: "beta", group: "g", level: "on" }],
  summary: { required: 0, on: 2, name_only: 0, off: 0, user_invocable_only: 0, saved_tokens: 0 } }] };

async function start({ hash = "", refuse = [] as string[], api = API as any, backend = "" } = {}) {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", ...(backend ? { projects: [{ label: "p", studio_backend: backend }] } : {}) };
  let from = "";   // the address a Back started on: a browser fires no hashchange when it lands on the same one
  const r = await mount(board, false, { "api/limits": api, "api/roles": ROLES, "api/skills": SKILLS }, (w) => {
    w.addEventListener("hashchange", (e: any) => { if (w.location.href === from) e.stopImmediatePropagation(); });
    if (hash) w.location.hash = hash;
    if (backend) { w.Notification = Object.assign(function () {}, { permission: "granted" }); try { w.isSecureContext = true; } catch (e) {} }   // a browser that may notify: the switch shows its three states
    const f = w.fetch;
    w.fetch = (url: string, init?: any) => (String(url).startsWith("api/") && !/^api\/(limits|roles|skills|messages)/.test(String(url)) ? new Promise(() => {}) : f(url, init));
  });
  const w = r.window, doc = w.document, posts: any[] = [], asked: string[] = [], base = w.fetch;
  w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    const body = JSON.parse(init.body);
    posts.push(body);
    const no = refuse.includes(body.key);
    return { ok: !no, status: no ? 400 : 200, json: async () => (no ? { error: "bad value" } : { ok: true }) };
  };
  const answer = { ok: false };
  w.confirm = (m: string) => { asked.push(m); return answer.ok; };
  const $ = (sel: string) => doc.querySelector(sel) as any;
  const all = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  // A function waits for the element it finds (the page shows its groups once its reads answer); an element is clicked at once.
  const click = async (el: any) => { el = typeof el === "function" ? await until(el) : el; el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  const item = (name: string) => all("#settings .set-tab").find((b) => b.textContent === name);
  const open = async () => { await click(() => $(".set-open")); await until(() => item("Review")); };   // the groups come with the limits read
  const type = async (el: any, value: string) => {
    el = typeof el === "function" ? await until(el) : el;
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await tick();
  };
  const input = () => $("#settings table.lim input");
  const title = () => $("#settings .set-title").textContent;
  const count = () => $("#settings .set-bar-n")?.textContent ?? null;
  const edit = async (page: string, value: string) => { await click(() => item(page)); await type(() => input(), value); };
  // A typed address or a link, as a browser does it: a new entry with no state (happy-dom's hash setter keeps the old one).
  const go = async (h: string) => { w.history.pushState(null, "", h); w.dispatchEvent(new w.PopStateEvent("popstate")); w.dispatchEvent(new w.HashChangeEvent("hashchange")); await tick(80); };
  const back = async () => { from = w.location.href; w.history.back(); await tick(80); from = ""; };
  const esc = async () => { doc.body.focus(); doc.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await tick(80); };
  return { r, w, doc, posts, asked, answer, $, all, click, item, open, type, input, title, count, edit, go, back, esc };
}
type Page = Awaited<ReturnType<typeof start>>;
const run = (name: string, body: (p: Page) => Promise<void>, opts: Parameters<typeof start>[0] = {}) =>
  test(name, async () => {
    const p = await start(opts);
    try { await body(p); expect(p.r.errors).toEqual([]); } finally { await p.w.happyDOM.close(); }
  });

run("each group has its own page, with its address, title and counts", async (p) => {
  await p.open();
  for (const [name, slug, count] of [["PRs & merging", "prs", "2 settings · 1 overridden"], ["Review", "review", "1 setting"], ["Self-review", "self-review", "1 setting"]]) {
    await p.click(() => p.item(name));
    expect([p.w.location.hash, p.title(), p.$("#settings .set-count").textContent]).toEqual(["#settings/" + slug, name, count]);
  }
  await p.go("#settings/prs");
  expect(p.all("#settings table.lim tbody tr code:first-child").map((c) => c.textContent)).toEqual(["auto_merge", "pr_cap"]);
});

run("a cold #settings/prs opens PRs & merging once the groups load", async (p) => {
  await until(() => p.item("PRs & merging"));
  expect(p.title()).toBe("PRs & merging");
  expect(p.item("PRs & merging").getAttribute("aria-current")).toBe("page");
}, { hash: "#settings/prs" });

run("#settings/limits lands on General, with a link to every group on a narrow window", async (p) => {
  p.w.happyDOM.setViewport({ width: 375, height: 800 }); await p.go("#settings/limits");
  await until(() => p.all("#settings .set-groups a").length === 3);
  expect(p.title()).toBe("General");
  expect(p.all("#settings .set-groups a").map((a) => [a.getAttribute("href"), a.textContent])).toEqual([
    ["#settings/prs", "PRs & merging 2 settings · 1 overridden›"], ["#settings/review", "Review 1 setting›"], ["#settings/self-review", "Self-review 1 setting›"]]);
  await p.click(() => p.$("#settings .set-groups a"));
  expect(p.title()).toBe("PRs & merging");
}, { hash: "#settings/limits" });

run("drafts survive a section switch, the bar counts them all, and one Save writes both", async (p) => {
  await p.open();
  expect(p.count()).toBeNull();
  await p.edit("PRs & merging", "squash");
  await p.edit("Review", "5");
  expect(p.count()).toBe("2 unsaved changes");
  expect(p.item("PRs & merging").querySelector(".set-edit")).not.toBeNull();
  await p.click(() => p.item("PRs & merging"));
  expect([p.input().type, p.input().value]).toEqual(["text", "squash"]);
  await p.click(() => p.$("#settings .set-save"));
  expect(p.posts.map((b) => [b.key, b.value])).toEqual([["auto_merge", "squash"], ["review_rounds", "5"]]);
  expect(p.count()).toBeNull();
});

run("a refused row keeps its message, and the bar links its page", async (p) => {
  await p.open();
  await p.edit("Review", "99");
  await p.click(() => p.item("Roles"));
  await p.click(() => p.$("#settings .set-save"));
  expect(p.$("#settings .set-bar-bad a").getAttribute("href")).toBe("#settings/review");
  expect(p.item("Review").querySelector(".set-edit.bad")).not.toBeNull();
  await p.click(() => p.$("#settings .set-bar-bad a"));
  expect(p.$("#settings table.lim .err").textContent).toBe("bad value");
}, { refuse: ["review_rounds"] });

run("Discard clears every draft", async (p) => {
  await p.open();
  await p.edit("PRs & merging", "squash");
  await p.edit("Review", "5");
  await p.click(() => p.$("#settings .set-discard"));
  expect(p.count()).toBeNull();
  expect(p.input().value).toBe("3");
  await p.click(() => p.item("PRs & merging"));
  expect(p.input().value).toBe("off");
});

run("without edits, leaving asks nothing", async (p) => {
  await p.open();
  await p.click(() => p.item("Review"));
  await p.back();
  expect(p.$("#settings")).toBeNull();
  expect(p.asked).toEqual([]);
});

for (const [way, leave] of [
  ["the header ✕", (p: Page) => p.click(() => p.$("#settings .set-close"))],
  ["Esc", (p: Page) => p.esc()],
  ["the browser's back button", (p: Page) => p.back()],
  ["a link out of Settings", (p: Page) => p.go("#questions")],
] as const) {
  run(`${way} with an edit asks once; Cancel stays on the section, OK leaves`, async (p) => {
    await p.open();
    await p.edit("Review", "5");
    await leave(p);
    expect(p.asked).toEqual(["Discard 1 unsaved change?"]);
    expect([p.$("#settings") !== null, p.w.location.hash, p.title(), p.count()]).toEqual([true, "#settings/review", "Review", "1 unsaved change"]);
    p.answer.ok = true;
    await leave(p);
    expect(p.asked.length).toBe(2);
    expect(p.$("#settings")).toBeNull();
    await p.go("#settings/review");
    await until(() => p.input());
    expect([p.input().value, p.count()]).toEqual(["3", null]);
  });
}

run("a link inside Settings keeps the drafts without asking, and a reload is warned about", async (p) => {
  await p.open();
  const unload = () => { const e = new p.w.Event("beforeunload", { cancelable: true }); p.w.dispatchEvent(e); return e.defaultPrevented; };
  expect(unload()).toBe(false);
  await p.edit("Review", "5");
  expect(unload()).toBe(true);
  await p.go("#settings/doctor");
  expect([p.asked, p.title(), p.count()]).toEqual([[], "Doctor", "1 unsaved change"]);
});

run("Save and Discard wait while a save is in flight", async (p) => {
  await p.open();
  await p.edit("Review", "5");
  p.w.fetch = () => new Promise(() => {});
  await p.click(() => p.$("#settings .set-save"));
  expect([p.$("#settings .set-save").disabled, p.$("#settings .set-discard").disabled]).toEqual([true, true]);
});

run("leaving a page loaded on a Settings address leaves a marked board entry", async (p) => {
  await p.click(() => p.$("#settings .mclose"));
  expect(p.w.history.state).toEqual({ dsUnder: true });
}, { hash: "#settings/prs" });

run("a default row says nothing of its source; an override says so", async (p) => {
  await p.open(); await p.click(() => p.item("PRs & merging"));
  expect(p.all("#settings table.lim td.src").map((c) => c.textContent)).toEqual(["", "override"]);
  expect(p.all("#settings table.lim tbody tr").some((r) => /default/.test(r.textContent))).toBe(false);
  expect(p.$("#settings .set-hostnote")).toBeNull();
  expect(p.$("#settings .set-col").classList.contains("tables")).toBe(true);
});

const HOST = { limits: [row("Review", "restart_rss_gb", "4", { host: true, source: "host" })], groups: ["Review"], group_slugs: { Review: "review" } };
run("a per-host row has a tag, and the command is in its title and once above the table", async (p) => {
  await p.open(); await p.click(() => p.item("Review"));
  const tag = p.$("#settings table.lim .set-perhost");
  expect([tag.textContent, tag.title]).toEqual(["per host", "ds host set local restart_rss_gb <value>"]);
  expect(p.$("#settings table.lim").textContent).not.toContain("ds host set");
  expect(p.$("#settings .set-hostnote code").textContent).toBe("ds host set local <key> <value>");
  expect(p.$("#settings table.lim td.src").textContent).toBe("override");
  expect(p.$("#settings .set-count").textContent).toBe("1 setting · 1 overridden");
}, { api: HOST });

const editRole = async (p: Page) => {
  await p.open(); await p.click(() => p.item("Roles"));
  expect(p.$("#settings .rt-save")).toBeNull();
  const spawn = await until(() => p.$("#settings .role-head select"));
  spawn.value = "ondemand"; spawn.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
  expect(p.$("#settings .rt-save button").textContent).toBe("Save 1 change");
};
const ASK = "Discard 1 unsaved change?";

run("an edited role asks before ✕, Esc, a section switch, the browser's back and a link", async (p) => {
  await editRole(p);
  for (const [i, leave] of [() => p.click(() => p.$("#settings .set-close")), p.esc, () => p.click(() => p.item("Pins")), p.back, () => p.go("#settings/pins")].entries()) {
    await leave();
    expect([i, p.asked.pop(), p.title(), p.w.location.hash, !!p.$("#settings .rt-save")]).toEqual([i, ASK, "Roles", "#settings/roles", true]);
  }
  expect(p.asked).toEqual([]);
  p.answer.ok = true;
  await p.click(() => p.item("Pins"));
  expect([p.asked.pop(), p.title()]).toEqual([ASK, "Pins"]);
  await p.click(() => p.$("#settings .set-close"));   // discarded: nothing left to ask about
  expect([p.asked, p.$("#settings")]).toEqual([[], null]);
});

run("✕ counts the edited role and the edited setting together", async (p) => {
  await p.open(); await p.edit("Review", "5");
  await p.click(() => p.item("Roles"));
  const spawn = await until(() => p.$("#settings .role-head select"));
  spawn.value = "ondemand"; spawn.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
  await p.click(() => p.$("#settings .set-close"));
  expect(p.asked).toEqual(["Discard 2 unsaved changes?"]);
});

run("a role being saved is not offered for discard", async (p) => {
  await editRole(p);
  p.w.fetch = () => new Promise(() => {});   // the loop has not answered yet
  await p.click(() => p.$("#settings .rt-save button"));
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, p.$("#settings")]).toEqual([[], null]);
});

run("an edit made while a role saves still asks", async (p) => {
  await editRole(p);
  p.w.fetch = () => new Promise(() => {});
  await p.click(() => p.$("#settings .rt-save button"));
  const spawn = await until(() => p.$("#settings .role-head select"));
  spawn.value = "elevate"; spawn.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, !!p.$("#settings")]).toEqual([[ASK], true]);
});

// U6: the Skills tab reports its unsaved levels the same way.
const level = async (p: Page, name: string, value: string) => {
  const el = p.$(`#settings select[aria-label="${name} level"]`);
  el.value = value; el.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
};
const editSkill = async (p: Page) => {
  await p.open(); await p.click(() => p.item("Skills"));
  await p.click(() => p.$("#settings .role-name"));
  await level(p, "alpha", "off");
};
// Holds the save's POST until the test answers it.
const holdSave = async (p: Page) => {
  const base = p.w.fetch;
  let answer = (_: any) => {};
  p.w.fetch = (url: string, init?: any) => (init?.method === "POST" ? new Promise((r) => { answer = r; }) : base(url, init));
  await p.click(() => p.$("#settings .rt-save button"));
  return async (error = "") => { answer({ ok: !error, status: error ? 400 : 200, json: async () => (error ? { error } : { ok: true }) }); await tick(80); };
};

run("an edited skill level asks before ✕, Esc, a section switch, the browser's back and a link", async (p) => {
  await editSkill(p);
  for (const [i, leave] of [() => p.click(() => p.$("#settings .set-close")), p.esc, () => p.click(() => p.item("Roles")), p.back, () => p.go("#settings/pins")].entries()) {
    await leave();
    expect([i, p.asked.pop(), p.title(), p.w.location.hash]).toEqual([i, ASK, "Skills", "#settings/skills"]);
  }
  const unload = new p.w.Event("beforeunload", { cancelable: true });
  p.w.dispatchEvent(unload);
  expect([p.asked, unload.defaultPrevented]).toEqual([[], true]);
  p.answer.ok = true;
  await p.click(() => p.item("Pins"));
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, p.$("#settings")]).toEqual([[ASK], null]);
});

run("a saved skill level asks nothing", async (p) => {
  await editSkill(p);
  const done = await holdSave(p);
  await done();
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, p.$("#settings")]).toEqual([[], null]);
});

for (const [what, name, value] of [["another skill", "beta", "off"], ["the same skill changed back", "alpha", "on"]]) {
  run(`${what} edited while Skills saves still asks, before and after the answer`, async (p) => {
    await editSkill(p);
    const done = await holdSave(p);
    await level(p, name, value);
    await p.click(() => p.$("#settings .set-close"));
    await done();
    await p.click(() => p.$("#settings .set-close"));
    expect([p.asked, p.$("#settings .rt-save button").textContent]).toEqual([[ASK, ASK], "Save 1 change"]);
  });
}

run("a refused save drops a level already changed back", async (p) => {
  await editSkill(p);
  const done = await holdSave(p);
  await level(p, "alpha", "on");
  await done("no such skill");
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, p.$("#settings")]).toEqual([[], null]);
});

// U7: a role put back to its saved row is no longer edited, as on Skills.
const CHANGE = { roles: [{ role: "builder", agent: "claude", model: "opus", effort: "", spawn: "always", fallbacks: "claude:sonnet", plan: "", source: "default", return: "", back_up: true }],
  catalog: [{ agent: "claude", model: "opus", label: "Opus", efforts: ["high"] }, { agent: "claude", model: "sonnet", label: "Sonnet", efforts: ["high"] }], plans: {} };
const choose = async (p: Page, sel: string, value: string) => {
  const el = p.$("#settings " + sel);
  el.value = value; el.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
};
run("a role changed and changed back asks nothing and offers no Save", async (p) => {
  const base = p.w.fetch;
  p.w.fetch = async (url: string, init?: any) => (String(url).startsWith("api/roles") ? { ok: true, status: 200, json: async () => CHANGE } : base(url, init));
  await p.open(); await p.click(() => p.item("Roles"));
  await p.click(() => p.$("#settings .role-name"));
  const box = () => p.click(() => p.$("#settings .back-up-box input"));
  const steps: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
    ["spawn", () => choose(p, ".role-head select", "ondemand"), () => choose(p, ".role-head select", "always")],
    ["elevate", () => choose(p, ".role-head select", "elevate"), () => choose(p, ".role-head select", "always")],
    ["model", () => choose(p, ".step .pick select", "claude|sonnet"), () => choose(p, ".step .pick select", "claude|opus")],
    ["effort", () => choose(p, ".step .pick select + select", "high"), () => choose(p, ".step .pick select + select", "default")],
    ["checkbox", box, box],
  ];
  for (const [what, change, back] of steps) {
    await change();
    expect([what, p.$("#settings .rt-save button")?.textContent]).toEqual([what, "Save 1 change"]);
    await back();
    expect([what, !!p.$("#settings .rt-save"), !!p.$("#settings .steps")]).toEqual([what, false, true]);
  }
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, !!p.$("#settings")]).toEqual([[], false]);
});

run("a role changed back while it saves still asks; a refusal then drops it", async (p) => {
  await editRole(p);
  const done = await holdSave(p);
  await choose(p, ".role-head select", "always");
  await p.click(() => p.$("#settings .set-close"));
  await done("no");
  await p.click(() => p.$("#settings .set-close"));
  expect([p.asked, !!p.$("#settings")]).toEqual([[ASK], false]);
});

run("elevate sends no move-back-up value, and clears a row's own", async (p) => {
  const base = p.w.fetch, own = { roles: [{ ...CHANGE.roles[0], return: "stay", back_up: false }, { ...CHANGE.roles[0], role: "thinker" }], catalog: CHANGE.catalog, plans: {} };
  p.w.fetch = async (url: string, init?: any) => (!init?.method && String(url).startsWith("api/roles") ? { ok: true, status: 200, json: async () => own } : base(url, init));
  await p.open(); await p.click(() => p.item("Roles"));
  for (const el of p.all("#settings .role-head select")) { el.value = "elevate"; el.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick(); }
  await p.click(() => p.$("#settings .rt-save button")); await tick(80);
  expect(Object.fromEntries(p.posts.map((b) => [b.role, b.return]))).toEqual({ builder: "", thinker: undefined });
});

const serve = (p: Page, roles: any) => {
  const base = p.w.fetch;
  p.w.fetch = async (url: string, init?: any) => (!init?.method && String(url).startsWith("api/roles") ? { ok: true, status: 200, json: async () => roles } : base(url, init));
};

run("a role changed back while its save succeeds stays edited", async (p) => {
  await editRole(p);
  const done = await holdSave(p);
  await choose(p, ".role-head select", "always");
  serve(p, { ...ROLES, roles: [{ ...ROLES.roles[0], spawn: "ondemand" }] });
  await done();
  expect(p.$("#settings .rt-save button")?.textContent).toBe("Save 1 change");
});

run("a saved row is compared with what was saved while another row still saves", async (p) => {
  serve(p, { ...CHANGE, roles: [CHANGE.roles[0], { ...CHANGE.roles[0], role: "thinker" }] });
  await p.open(); await p.click(() => p.item("Roles"));
  const set = async (i: number, value: string) => { const el = p.all("#settings .role-head select")[i]; el.value = value; el.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick(); };
  await set(0, "ondemand"); await set(1, "ondemand");
  const base = p.w.fetch;   // builder's save answers, thinker's is still on its way
  p.w.fetch = (url: string, init?: any) => (init?.method === "POST" && JSON.parse(init.body).role === "thinker" ? new Promise(() => {}) : base(url, init));
  await p.click(() => p.$("#settings .rt-save button")); await tick(80);
  await set(0, "always");
  await p.click(() => p.$("#settings .set-close"));
  expect(p.asked).toEqual([ASK]);
});

for (const saved of ["always", "elevate"]) {
  run(`a ticked move-back-up box is not sent with elevate, on a row saved as ${saved}`, async (p) => {
    serve(p, { ...CHANGE, roles: [{ ...CHANGE.roles[0], spawn: saved, back_up: false }] });
    await p.open(); await p.click(() => p.item("Roles"));
    if (saved === "elevate") await choose(p, ".role-head select", "always");
    else await p.click(() => p.$("#settings .role-name"));
    await p.click(() => p.$("#settings .back-up-box input"));
    await choose(p, ".role-head select", "elevate");
    if (saved === "elevate") { expect(!!p.$("#settings .rt-save")).toBe(false); return; }
    await p.click(() => p.$("#settings .rt-save button")); await tick(80);
    expect(p.posts.map((b) => ["return" in b, b.spawn])).toEqual([[false, "elevate"]]);
  });
}

run("a refused Back between two Settings sections still closes to the board", async (p) => {
  await p.open(); await p.click(() => p.item("Roles"));
  await p.go("#settings/skills");
  await p.click(() => p.$("#settings .role-name"));
  await level(p, "alpha", "off");
  await p.back();
  expect([p.asked, p.title()]).toEqual([[ASK], "Skills"]);
  await landsOnBoard(p);
});

// U7: a cancelled hop leaves two history entries of one address; ✕ must still land on the board after Back between them.
const landsOnBoard = async (p: Page) => {
  p.answer.ok = true;
  await p.click(() => p.$("#settings .set-close")); await tick(80);
  expect([!!p.$("#settings"), p.w.location.hash, p.w.history.state]).toEqual([false, "", { dsUnder: true }]);
};
for (const [what, edit, to] of [
  ["Roles", editRole, "#settings/general"],
  ["Skills", editSkill, "#settings/general"],
  ["General", async (p: Page) => { await p.open(); await p.edit("Review", "5"); }, "#elsewhere"],
] as const) {
  run(`${what}: a refused address, Back, then ✕ lands on the board`, async (p) => {
    await edit(p);
    await p.go(to);
    expect(p.asked).toEqual([ASK]);
    await p.back();
    await landsOnBoard(p);
  });
  run(`${what}: a refused address, Back, the address again, then ✕ lands on the board`, async (p) => {
    await edit(p);
    await p.go(to); await p.back(); await p.go(to);
    await landsOnBoard(p);
  });
}
// sound-message-settings U1: the Notifications page holds the board switch (Off / Silent / On), the herdr_sound row
// and, on an Orca project, the pointer to Orca's own switch; General no longer holds the switch.
const NOTIFY_API = { limits: [...LIMITS, row("Notifications", "herdr_sound", "on")], groups: ["PRs & merging", "Notifications"], group_slugs: { "PRs & merging": "prs", Notifications: "notifications" } };
run("the Notifications page shows the switch, the herdr_sound row and the Orca line on an Orca project", async (p) => {
  await until(() => p.$("#set-notify"));
  expect(p.title()).toBe("Notifications");
  await until(() => p.all("#settings table.lim tbody tr").length > 0);
  expect(p.all("#set-notify .notify-modes button").map((b) => b.textContent)).toEqual(["Off", "Silent", "On"]);
  expect(p.all("#settings table.lim tbody tr code:first-child").map((c) => c.textContent)).toEqual(["herdr_sound"]);
  expect(p.$("#set-orca-sound").textContent).toContain("Orca → Settings → Notifications");
}, { hash: "#settings/notifications", api: NOTIFY_API, backend: "orca" });
run("on a herdr project the Notifications page has no Orca line, and General no switch", async (p) => {
  await until(() => p.$("#set-notify"));
  expect(p.$("#set-orca-sound")).toBeNull();
  await p.go("#settings/limits");
  await until(() => p.title() === "General");
  expect(p.$("#set-notify")).toBeNull();
}, { hash: "#settings/notifications", api: NOTIFY_API, backend: "herdr" });
// sound-message-settings U2: herdr_sound is an on/off dropdown, not a free text box. Its row comes from the real
// limitsJson over the repo's conventions, so the test fails when the key leaves the picker's on|off list.
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
function realLimitRow(key: string) {
  const d = mkdtempSync(join(tmpdir(), "setsec-")); temps.push(d);
  const state = join(d, "state"), conv = join(d, "conv");
  mkdirSync(join(state, "p", "squads"), { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  importConfig(openStore(state), state, conv);
  return (limitsJson("p", state)!.limits as any[]).find((l) => l.key === key);
}
const SOUND = realLimitRow("herdr_sound");
test("limitsJson: herdr_sound offers on and off", () => expect(SOUND).toMatchObject({ value: "on", allowed: ["on", "off"] }));
run("the Notifications page shows herdr_sound as a select with on and off", async (p) => {
  await until(() => p.all("#settings table.lim tbody tr").length > 0);
  expect(p.$('#settings table.lim input[aria-label="herdr_sound"]')).toBeNull();
  const sel = p.$('#settings table.lim select[aria-label="herdr_sound"]');
  expect([...sel.querySelectorAll("option")].map((o: any) => o.textContent)).toEqual(["on", "off"]);
  expect(sel.value).toBe("on");
}, { hash: "#settings/notifications", api: { ...NOTIFY_API, limits: [...LIMITS, { ...SOUND, group: "Notifications" }] }, backend: "herdr" });
