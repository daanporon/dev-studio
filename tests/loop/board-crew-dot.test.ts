import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "..", "..", "web", "board.html"), "utf8");
const cut = (name: string) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf("\n}\n", i) + 2); };
const STOP_WHY = { restart: "restart asked for" };
const pauseLabel = (s: string) => ({ pausing: "Pausing", paused: "Paused", resuming: "Resuming" } as Record<string, string>)[s] ?? s;
const crewDot: (s: any, m: any) => { cls: string; why: string } = new Function("STOP_WHY", "pauseLabel", `${(page.match(/^const (loginStop|limitWord) = .*$/gm) ?? []).join("\n")}\n${cut("crewDot")} return crewDot;`)(STOP_WHY, pauseLabel);
const squad = { lead: { verdict: null } };
const member = { role: "builder", state: "working" };

test("a healthy working, waiting or done member keeps its run-state dot", () => {
  expect(crewDot(squad, member)).toEqual({ cls: "working spin", why: "" });
  expect(crewDot(squad, { ...member, state: "waiting" }).cls).toBe("waiting");
  expect(crewDot(squad, { ...member, state: "done" }).cls).toBe("done");
});

test("red: usage limit, a stuck Lead and a gone member name their reason", () => {
  expect(crewDot(squad, { ...member, limited: { line: "100% session", switching: false } })).toEqual({ cls: "bad", why: "usage limit: 100% session" });
  for (const [kind, label] of [["login", "Login ended"], ["keychain", "Cannot reach the Mac keychain"]])
    expect(crewDot(squad, { ...member, limited: { kind, label, line: "Not logged in", switching: false } })).toEqual({ cls: "bad", why: label });
  const lead = { role: "lead", state: "done" };
  for (const verdict of ["hung", "unreachable", "idle with mail"]) {
    const d = crewDot({ lead: { verdict } }, lead);
    expect(d.cls).toBe("bad");
    expect(d.why).toContain(verdict === "idle with mail" ? "idle with Run mail" : verdict);
  }
  expect(crewDot({ lead: { verdict: "hung" } }, { role: "thinker", state: "done" }).cls).toBe("done"); // the verdict is the Lead's
  expect(crewDot(squad, { ...member, state: "gone" })).toEqual({ cls: "bad", why: "gone: no live session" });
});

test("amber: switching accounts, pause, restart pending, settled, duplicate sessions, unplaced", () => {
  expect(crewDot(squad, { ...member, limited: { line: "x", switching: true } })).toEqual({ cls: "warnd", why: "usage limit: moving to another account" });
  expect(crewDot(squad, { ...member, pause: { state: "paused", reason: "operator" } })).toEqual({ cls: "warnd", why: "Paused: operator", pause: "paused" });
  expect(crewDot(squad, { ...member, stop_checkpoint: { why: "restart" } }).why).toBe("restart pending: restart asked for");
  expect(crewDot(squad, { ...member, state: "⚠ settled" }).why).toBe("dispatch settled: waiting on the Lead");
  expect(crewDot(squad, { ...member, terminals: 2 }).why).toBe("2 live sessions in one worktree");
  expect(crewDot(squad, { ...member, state: "unplaced" }).why).toBe("no worktree yet");
  expect(crewDot(squad, { ...member, pause: { state: "active" } }).cls).toBe("working spin");
});

test("precedence: a limit beats a pause; red never spins", () => {
  const d = crewDot(squad, { ...member, limited: { line: "L", switching: false }, pause: { state: "paused" }, state: "working" });
  expect(d.cls).toBe("bad");
  expect(d.cls).not.toContain("spin");
});

test("a pausing and a paused member get the same dot and reason on the chat tab as in the crew list", () => {
  const from = page.indexOf("const chatTabMember"), to = page.indexOf("// The member a chat lands on");
  const body = page.slice(from, to).replace(/const CHAT_DOT_RANK[^\n]*\n/, "").replace(/const chatSquadWorst[^\n]*\n/, "");
  const say = page.slice(page.indexOf("const waitWords ="), page.indexOf("const limitFace ="));
  const robotSay = new Function("crewDot", `${say} return robotSay;`)(crewDot);
  const chatTabAria = new Function("crewDot", "chatTabLabel", "robotSay", `${body} return chatTabAria;`)(crewDot, (_s: any, m: any) => m.label, robotSay) as (s: any, m: any, ms: any[], fresh: boolean) => string;
  for (const state of ["pausing", "paused"]) {
    const m = { ...member, label: "builder-u1", wt: "wt-1", pause: { state, reason: "operator" } };
    const s = { ...squad, members: [m] };
    const row = crewDot(s, m);
    expect(row.cls).toBe("warnd");
    expect(row.why).toBe(`${state === "paused" ? "Paused" : "Pausing"}: operator`);
    expect(chatTabAria(s, { label: "builder-u1", wt: "wt-1" }, [m], false)).toBe(`builder-u1, ${row.why}`);
  }
});

test("a pausing and a paused member give the squad list the same dot and reason as in the crew list", () => {
  const from = page.indexOf("const CHAT_DOT_RANK"), to = page.indexOf("const chatMemberAria");
  const worst = new Function("crewDot", `${page.slice(from, to)} return chatSquadWorst;`)(crewDot) as (s: any) => any;
  for (const state of ["pausing", "paused"]) {
    const m = { ...member, pause: { state, reason: "operator" } };
    for (const members of [[m, member], [member, m], [{ ...member, state: "done" }, m]]) {
      const s = { ...squad, members };
      expect(crewDot(s, worst(s))).toEqual(crewDot(s, m));
      expect(crewDot(s, worst(s)).why).toBe(`${pauseLabel(state)}: operator`);
    }
  }
});
