// board-host-settings.test.ts — a category's Project and Host tabs in Settings: a Project tab shows this project's
// settings only, the Host tab the picked host's keys of that category (a key with no category under Other), with the
// line that says a change reaches every project there. The real page runs in happy-dom on api/limits and api/hosts
// fixtures.
import { expect, test } from "bun:test";
import { until } from "./board-mount";
import { control, hostKeys, keys, row, settingsPage, tick } from "./board-settings-dom";

const lim = (group: string, key: string, host = false) => ({ group, key, comment: (host ? "[host] " : "") + key + " meaning", value: "1", source: "default", env: "", ...(host && { host: true }) });
const LIMITS = {
  limits: [
    lim("Agents & nudges", "max_builders"), lim("Agents & nudges", "seats", true), lim("Agents & nudges", "afk_working_hours", true), lim("Agents & nudges", "builder_host_brake", true),
    lim("Board & machine", "machine_mem_warn_pct", true),
    lim("Host tidy", "cleanup_on_close"), lim("Host tidy", "host_tidy", true),
    lim("Other", "brand_new_key", true),
  ],
  groups: ["Agents & nudges", "Board & machine", "Host tidy", "Other"],
  group_slugs: { "Agents & nudges": "agents", "Board & machine": "board", "Host tidy": "tidy", Other: "other" },
};
const key = (k: string, value = "1") => ({ key: k, value, source: "default", env: "", override: null, main_reads: null, comment: k + " meaning" });
// `odd_key` has no limits row at all: its tab is Other too.
const SHARED = ["builder_host_brake", "machine_mem_warn_pct", "host_tidy", "brand_new_key", "odd_key"];
const host = (name: string, main: boolean, extra: string[] = []) => ({ name, main, keys: [...extra, ...SHARED].map((k) => key(k, k === "afk_working_hours" ? "mon-fri@09:00-18:00" : "1")) });
const HOSTS = (side = true) => ({
  hosts: [host("local", true, ["afk_working_hours"]), ...(side ? [host("box-a", false, ["seats"])] : [])],
  pending: [], join: { command: "ds join main.example.test:7790", note: null, hint: null },
});

async function start(hash: string, side = true) {
  const p = await settingsPage({ hash, limits: LIMITS, fixtures: { "api/hosts": HOSTS(side) } });
  const posts: any[] = [];
  const base = p.w.fetch;
  p.w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const go = async (h: string) => { p.w.location.hash = h; await tick(80); };
  const tabs = () => [...p.doc.querySelectorAll("#settings .pane-tab")].map((t: any) => [t.childNodes[0].textContent.trim(), t.querySelector(".pane-n").textContent, t.getAttribute("aria-selected")]);
  const picker = () => p.$("#settings .scope-host");
  const pick = async (name: string) => {
    const s = picker();
    Object.getOwnPropertyDescriptor(p.w.HTMLSelectElement.prototype, "value")!.set!.call(s, name);
    s.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
  };
  const shown = () => p.$("#settings .host-group")?.getAttribute("data-host") ?? null;
  return { ...p, posts, go, tabs, picker, pick, shown };
}
type Page = Awaited<ReturnType<typeof start>>;
const run = (name: string, hash: string, body: (p: Page) => Promise<void>, side = true) =>
  test(name, async () => {
    const p = await start(hash, side);
    try { await body(p); expect(p.r.errors).toEqual([]); } finally { await p.w.happyDOM.close(); }
  });

run("a Project tab shows this project's settings only; cleanup_on_close is in Host tidy's", "#settings/agents", async (p) => {
  await until(() => row(p.doc, "max_builders"));
  expect(keys(p.doc)).toEqual(["max_builders"]);
  expect(p.doc.querySelector('#settings [data-scope="host"]')).toBeNull();
  expect(p.$("#settings .pane-scope").textContent).toBe("This project: p");
  await p.go("#settings/tidy");
  await until(() => row(p.doc, "cleanup_on_close"));
  expect(keys(p.doc)).toEqual(["cleanup_on_close"]);
});

run("each host key shows once across the Host tabs, in its category; one with none under Other", "#settings/host-agents", async (p) => {
  const seen: Record<string, string[]> = {};
  for (const [slug, title] of [["host-agents", "Agents & nudges"], ["board", "Board & machine"], ["host-tidy", "Host tidy"], ["other", "Other"]]) {
    await p.go("#settings/" + slug);
    await until(() => p.$("#settings .set-title")?.textContent === title && p.$("#settings .host-group [data-key]"));
    expect(p.$("#settings .pane-scope").textContent).toBe("This host: every project");
    seen[title] = hostKeys(p.doc);
  }
  expect(seen).toEqual({ "Agents & nudges": ["afk_working_hours", "builder_host_brake"], "Board & machine": ["machine_mem_warn_pct"], "Host tidy": ["host_tidy"], Other: ["brand_new_key", "odd_key"] });
});

run("tabs, with their counts, only on a category with both kinds of key", "#settings/agents", async (p) => {
  await until(() => p.tabs().length);
  expect(p.tabs()).toEqual([["Project", "1", "true"], ["Host", "3", "false"]]);
  expect(p.$("#settings .pane-tabs").getAttribute("role")).toBe("tablist");
  expect(p.$("#pane-panel").getAttribute("aria-labelledby")).toBe("pane-tab-project");
  await p.go("#settings/board");   // host keys only: its page is the Host tab, with no tabs
  await until(() => p.$("#settings .host-group"));
  expect(p.tabs()).toEqual([]);
  expect(p.$("#settings .set-count").textContent).toBe("1 setting");
});

run("#settings/agents opens the Project tab and host-agents the Host tab, Agents & nudges current in the menu both times", "#settings/agents", async (p) => {
  await until(() => p.tabs().length);
  const current = () => [...p.doc.querySelectorAll('#settings [aria-current="page"]')].map((b: any) => b.textContent);
  expect([p.tabs()[0][2], current()]).toEqual(["true", ["Agents & nudges"]]);
  await p.go("#settings/host-agents");
  await until(() => p.tabs()[1]?.[2] === "true");
  expect([p.$("#pane-panel").getAttribute("aria-labelledby"), current()]).toEqual(["pane-tab-host", ["Agents & nudges"]]);
});

run("the arrow keys, Home and End switch the tabs, and focus follows", "#settings/agents", async (p) => {
  await until(() => p.tabs().length);
  const at = () => [p.w.location.hash, p.doc.activeElement?.id];
  // Each key waits for the tab it opens to hold focus, not for a fixed time: a loaded host renders late.
  const press = async (k: string, hash: string, id: string) => {
    p.doc.activeElement.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: k, bubbles: true }));
    await until(() => at()[0] === hash && at()[1] === id).catch(() => {});
    expect(at()).toEqual([hash, id]);
  };
  p.$("#pane-tab-project").focus();
  await press("ArrowRight", "#settings/host-agents", "pane-tab-host");
  await press("ArrowLeft", "#settings/agents", "pane-tab-project");
  await press("End", "#settings/host-agents", "pane-tab-host");
  await press("Home", "#settings/agents", "pane-tab-project");
});

// React runs a new tab list's effect in a later task when the commit outlasts its 5 ms slice, as on a loaded host, and a
// key can come first. Here the insert that shows the tabs takes 10 ms and queues the key.
run("a key pressed as soon as the tabs appear still moves the focus", "#settings/board", async (p) => {
  await until(() => p.$("#settings .host-group"));
  let pressed = false;
  const press = () => {
    const tab = p.$("#pane-tab-project");
    tab.focus();
    tab.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  };
  for (const name of ["appendChild", "insertBefore"]) {
    const insert = p.w.Node.prototype[name];
    p.w.Node.prototype[name] = function (this: any, ...args: any[]) {
      const out = insert.apply(this, args);
      if (!pressed && p.$("#pane-tab-project")) {
        pressed = true; queueMicrotask(press);
        for (const end = Date.now() + 10; Date.now() < end;);
      }
      return out;
    };
  }
  p.w.location.hash = "#settings/agents";
  await until(() => p.w.location.hash === "#settings/host-agents");
  await until(() => p.doc.activeElement?.id === "pane-tab-host");
});

run("with a side host, the picker switches hosts and keeps the choice on the next Host tab", "#settings/host-agents", async (p) => {
  await until(() => p.picker());
  expect([...p.picker().options].map((o: any) => o.textContent)).toEqual(["main", "box-a"]);
  expect(p.shown()).toBe("local");
  await p.pick("box-a");
  expect([p.shown(), hostKeys(p.doc)]).toEqual(["box-a", ["seats", "builder_host_brake"]]);
  await p.go("#settings/host-tidy");
  await until(() => p.$("#settings .set-title").textContent === "Host tidy" && p.shown());
  expect([p.shown(), p.picker().value]).toEqual(["box-a", "box-a"]);
});

run("with main only, no picker: the line names main", "#settings/host-agents", async (p) => {
  await until(() => p.shown());
  expect(p.picker()).toBeNull();
  expect(p.$("#settings .scope-warn").textContent).toBe("A change here applies to every project on main");
}, false);

run("main's working hours are a full row of its Host tab and save there; the Project tab has none", "#settings/host-agents", async (p) => {
  const hours = await until(() => p.$('#settings .host-group .srow.block[data-key="afk_working_hours"] .afk-hours'));
  hours.querySelector(".afk-hours-days .chip:nth-child(6)").dispatchEvent(new p.w.MouseEvent("click", { bubbles: true })); await tick();
  hours.querySelector(".afk-hours-save").dispatchEvent(new p.w.MouseEvent("click", { bubbles: true }));
  await until(() => p.posts.length);
  expect(p.posts[0]).toEqual({ url: "api/host", body: { host: "local", key: "afk_working_hours", action: "set", value: "mon,tue,wed,thu,fri,sat@09:00-18:00" } });
  await p.go("#settings/agents");
  await until(() => row(p.doc, "max_builders"));
  expect(p.$('#settings [data-key="afk_working_hours"]')).toBeNull();
});

run("an unsaved project edit marks the Project tab while on Host, and is still there on the way back", "#settings/agents", async (p) => {
  await p.type(() => control(p.doc, "max_builders"), "7");
  await p.click(p.$("#pane-tab-host"));
  await until(() => p.shown());
  expect(p.$("#pane-tab-project .set-edit")?.getAttribute("aria-label")).toBe("unsaved changes");
  expect(p.$("#pane-tab-host .set-edit")).toBeNull();
  await p.click(p.$("#pane-tab-project"));
  expect(control(p.doc, "max_builders").value).toBe("7");
  expect(p.$("#settings .set-bar-n").textContent).toBe("1 unsaved change");
});

test("dev_studio_review on the Host tab: Automatic, Nobody or a project, with the line saying who checks", async () => {
  const limits = { limits: [lim("Self-review", "self_review"), lim("Self-review", "dev_studio_review", true)], groups: ["Self-review"], group_slugs: { "Self-review": "self-review" } };
  const k = { ...key("dev_studio_review", "auto"), allowed: ["auto", "off", "shop"], labels: { auto: "Automatic", off: "Nobody" }, hint: "shop checks dev-studio on this machine and writes to feedback" };
  const p = await settingsPage({ hash: "#settings/host-self-review", limits, fixtures: { "api/hosts": { ...HOSTS(false), hosts: [{ name: "local", main: true, keys: [k] }] } } });
  try {
    await until(() => row(p.doc, "dev_studio_review"));
    expect([...control(p.doc, "dev_studio_review").querySelectorAll("option")].map((o: any) => o.textContent)).toEqual(["Automatic", "Nobody", "shop"]);
    expect(p.$("#settings .host-hint").textContent).toBe(k.hint);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
});
