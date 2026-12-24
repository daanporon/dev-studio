import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");
const cut = (name: string) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf("\n}\n", i) + 2); };
function controls(target: any, pause: any = { state: "active" }, accept = true) {
  const questions: string[] = [], posts: any[] = [], toasts: string[] = [];
  const html = (strings: TemplateStringsArray, ...values: any[]) => ({ strings: strings.join(""), values });
  const component = new Function("useState", "html", "confirm", "post", "setTimeout", "clearTimeout",
    `let toastTimer; ${cut("sayFor")} ${cut("pauseLabel")} ${cut("pauseParent")} ${cut("PauseControls")} return PauseControls;`)(
    () => [false, () => {}], html, (q: string) => { questions.push(q); return accept; },
    async (...args: any[]) => { posts.push(args); return { pause: { state: "pausing", reason: "awaiting journal checkpoint" } }; }, () => 0, () => {});
  const label = target.scope === "member" ? "role " + target.role + " in p/one" : target.scope + " p";
  const view = component({ target, pause, label, toast: (t: string) => toasts.push(t), wait: () => {} });
  const buttons = view.values.filter((v: any) => v?.strings?.includes("<button"));
  return { questions, posts, toasts, buttons, view };
}
test("project, squad and every role get scoped pause confirmations and identity-preserving writes", async () => {
  const targets = [{ scope: "project", project: "p" }, { scope: "squad", project: "p", topic: "one" },
    ...["lead", "thinker", "builder", "reviewer", "tester", "researcher", "builder-task"].map((role) => ({ scope: "member", project: "p", topic: "one", role, wt: "wt-" + role }))];
  for (const target of targets) {
    const c = controls(target);
    await c.buttons[0].values.find((v: any) => typeof v === "function")();
    expect(c.questions[0]).toContain("Pause " + (target.scope === "member" ? "role " + target.role : target.scope));
    expect(c.questions[0]).toContain("checkpoint");
    expect(c.posts).toEqual([["api/pause", target]]);
  }
});
const press = (c: ReturnType<typeof controls>, i = 0) => c.buttons[i].values.findLast((v: any) => typeof v === "function")();
const member = { scope: "member", project: "p", topic: "one", wt: "wt", role: "builder" };
const bySquad = { scope: "squad", project: "p", squad: "one" };

test("a role paused by its squad gets one enabled Resume squad that posts the squad's target", async () => {
  const c = controls(member, { state: "paused", sources: [bySquad] });
  expect(c.buttons).toHaveLength(1);
  expect(c.buttons[0].values).toContain("squad");
  expect(c.buttons[0].values).not.toContain(true);
  expect(c.view.values.join(" ")).not.toContain("first");
  await press(c);
  expect(c.questions).toEqual(["Resume squad p/one? This clears all role pauses in this scope; the loop starts eligible work fresh from journals."]);
  expect(c.posts).toEqual([["api/resume", { scope: "squad", project: "p", topic: "one" }]]);
  const no = controls(member, { state: "paused", sources: [bySquad] }, false);
  await press(no);
  expect(no.posts).toEqual([]);
});
test("a project pause wins over a squad pause", async () => {
  const c = controls(member, { state: "paused", sources: [bySquad, { scope: "project", project: "p" }] });
  expect(c.buttons[0].values).toContain("project");
  await press(c);
  expect(c.posts).toEqual([["api/resume", { scope: "project", project: "p" }]]);
});
test("a role paused on its own resumes itself, and a dependency wait says that it stops waiting", async () => {
  const own = controls(member, { state: "paused", sources: [{ scope: "member", source: "manual" }] });
  await press(own);
  expect(own.posts).toEqual([["api/resume", member]]);
  expect(own.questions[0]).not.toContain("stops waiting");
  const waits = controls(member, { state: "paused", sources: [{ scope: "member", source: "dependency" }] });
  await press(waits);
  expect(waits.questions[0]).toContain("It stops waiting for its prerequisites.");
});
test("a squad with paused descendants offers Resume", async () => {
  const squad = controls({ scope: "squad", project: "p", topic: "one" }, { state: "active", descendants_paused: true });
  expect(squad.buttons).toHaveLength(3);
  await press(squad, 1);
  expect(squad.posts[0][0]).toBe("api/resume");
  expect(squad.questions[0]).toContain("clears all role pauses");
});

const flat = (v: any): string => Array.isArray(v) ? v.map(flat).join("") : v?.strings ? v.strings.raw.reduce((out: string, s: string, i: number) => out + s + (i < v.values.length ? flat(v.values[i]) : ""), "") : v == null || v === false || typeof v === "function" || typeof v === "object" ? "" : String(v);
const barText = (pause: any) => {
  const html = (strings: TemplateStringsArray, ...values: any[]) => ({ strings, values });
  const lib = new Function("html", "PauseControls", "afkWhen", "icon", `${cut("pauseHeld")} ${cut("pauseHeldBy")} ${cut("waitNames")} ${cut("pauseCause")} ${cut("PauseBar")} return PauseBar;`)(html, "PauseControls", () => "14:05", () => "");
  return flat(lib({ s: { label: "p", topic: "one" }, m: { wt: "wt", label: "builder", pause }, toast: () => {} }));
};
test("the chat's pause bar says since when and by what", () => {
  expect(barText({ state: "paused", sources: [{ ...bySquad, requested_at: 1 }] })).toContain(" Paused since 14:05 · the whole squad is paused · it reads nothing until you resume");
  expect(barText({ state: "paused", sources: [{ scope: "member", source: "dependency", requested_at: 1, prerequisites: [{ kind: "pr", project: "p", ref: "o/r#1" }] }] }))
    .toContain(" Paused since 14:05 · waits for o/r#1 · it starts again by itself after that");
  expect(barText({ state: "pausing", sources: [{ scope: "project", project: "p" }] })).toContain(" Pausing · it finishes its current step first · the whole project is paused");
  expect(barText({ state: "resuming" })).toContain("Starting again · your message goes in once it is up");
  expect(barText({ state: "resuming", retryable: true })).toContain("The start failed");
  expect(barText({ state: "active" })).toBe("");
});
test("cancelling a scope confirmation does not write, and pending placement can be paused again", async () => {
  const c = controls({ scope: "project", project: "p" }, undefined, false);
  await c.buttons[0].values.find((v: any) => typeof v === "function")();
  expect(c.posts).toEqual([]);
  const pending = controls({ scope: "member", project: "p", wt: "wt" }, { state: "resuming" });
  expect(pending.buttons).toHaveLength(1);
  await pending.buttons[0].values.find((v: any) => typeof v === "function")();
  expect(pending.posts[0][0]).toBe("api/pause");
});

test("a failed fresh start shows Resume on a resuming role, and a healthy resume does not", async () => {
  const target = { scope: "member", project: "p", topic: "one", wt: "wt" };
  const failed = controls(target, { state: "resuming", retryable: true });
  expect(failed.buttons).toHaveLength(2);
  expect(failed.buttons[1].strings).toContain("Resume");
  await failed.buttons[1].values.find((v: any) => typeof v === "function")();
  expect(failed.posts[0][0]).toBe("api/resume");
  expect(controls(target, { state: "resuming", retryable: false }).buttons).toHaveLength(1);
});
test("a dependency selection survives inserted and removed prerequisites on a board refresh", async () => {
  const states: any[] = [], posts: any[] = [];
  let slot = 0;
  const html = (strings: TemplateStringsArray, ...values: any[]) => ({ strings: strings.join(""), values });
  const component = new Function("useState", "useEffect", "html", "post", "setTimeout", "clearTimeout", "useFetched", "Fetching",
    `let toastTimer; ${cut("sayFor")} ${cut("pauseLabel")} ${cut("prerequisiteKey")} ${cut("Dialog")} ${cut("DependencyWait")} return DependencyWait;`)(
    (initial: any) => { const i = slot++; if (!(i in states)) states[i] = initial; return [states[i], (value: any) => { states[i] = typeof value === "function" ? value(states[i]) : value; }]; },
    () => {}, html, async (...args: any[]) => { posts.push(args); return { pause: { state: "pausing" } }; }, () => 0, () => {},
    () => ({ data: { prerequisites: list } }), () => null);
  const unit = { kind: "unit", project: "p", squad: "one", slug: "prereq", label: "prereq" };
  const pr = { kind: "pr", project: "p", ref: "owner/repo#12", label: "PR12" };
  let list: any[] = [];
  const render = (prerequisites: any[]) => { slot = 0; list = prerequisites; return component({ s: { label: "p", topic: "one" }, m: { label: "builder-task", wt: "wt", suffix: "task" }, toast: () => {}, close: () => {} }); };
  const nodes = (v: any): any[] => Array.isArray(v) ? v.flatMap(nodes) : v?.strings ? [v, ...v.values.flatMap(nodes)] : [];
  const initial = nodes(render([unit, pr]));
  const option = initial.filter((v) => v.strings.includes('class="wait-option"'))[1];
  option.values.find((v: any) => typeof v === "function")();
  for (const refs of [[{ ...unit, slug: "new", label: "new" }, unit, pr], [unit]]) {
    const refreshed = nodes(render(refs));
    const selected = refreshed.filter((v) => v.strings.includes('class="wait-option"') && v.values[2] === true);
    expect(selected).toHaveLength(1);
    expect(selected[0].values).toContain("PR12");
    const send = refreshed.find((v) => v.strings.includes('class="qfoot"'))!.values.find((v: any) => typeof v === "function" && v.name === "send");
    await send();
    expect(posts.at(-1)[1].prerequisites).toEqual([{ kind: "pr", project: "p", ref: "owner/repo#12" }]);
  }
});
