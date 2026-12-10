// ticket-watch.test.ts — the ticket watch observer (bin/loop/observers/ticket-watch.ts; watch-ticket-mentions U3,
// which took over linear-watch U1's tests). "the read" runs it over a fake Linear (a fake fetch through linear()'s
// opts): a ticket a colleague assigned is stored with by_other 1 and the colleague's name, a self-assigned one with
// 0; a ticket missing from the next answer gets gone_at; a ticket on page two stays; a read that fails on page two
// changes no row; the third failed read raises the card on every watching project and the next good read clears
// it; with nobody watching no fetch is made, the key file is not opened, and every open row gets gone_at; a project
// whose ticket_watch_events lacks `assigned` keeps no assigned row. "events" runs it over a stubbed source: a comment
// on a covered ticket lands once (a second read, a restart), never one from before the first read, one posted during
// failed reads lands after them; what is not routable is not stored; the cursor; the old Linear watch's card and row
// retired. Plus assignerOf's cases. The ticket_watch values themselves: ticket-watch-config.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { alertId } from "../../bin/loop/core/actuator.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";
import { assignerOf, BODY_MAX, CURSOR, cutBytes, EPISODE, KIND, OLD, OVERLAP_S, ticketWatchObserver } from "../../bin/loop/observers/ticket-watch.ts";
import { ASSIGNED, linear, type WatchedIssue } from "../../bin/tracker/linear.ts";
import type { AssignedTicket, ReadArgs, ReadResult, TicketEvent, TicketSource } from "../../bin/tracker/source.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";

const KEY = "lin_api_testkeyBBBBBBBBBBBBBBBBBBBBBBBB";
const T = 1_800_000_000;
const ME = { id: "u-me", name: "Me Myself" }, JAN = { id: "u-jan", name: "Jan Colleague" };
const found = { s: process.env.DS_LOOP_TICKET_S, w: process.env.DS_LIMIT_TICKET_WATCH, e: process.env.DS_LIMIT_TICKET_WATCH_EVENTS };
beforeAll(() => { process.env.DS_LOOP_TICKET_S = "600"; delete process.env.DS_LIMIT_TICKET_WATCH; delete process.env.DS_LIMIT_TICKET_WATCH_EVENTS; });
afterAll(() => {
  if (found.s === undefined) delete process.env.DS_LOOP_TICKET_S; else process.env.DS_LOOP_TICKET_S = found.s;
  if (found.w === undefined) delete process.env.DS_LIMIT_TICKET_WATCH; else process.env.DS_LIMIT_TICKET_WATCH = found.w;
  if (found.e === undefined) delete process.env.DS_LIMIT_TICKET_WATCH_EVENTS; else process.env.DS_LIMIT_TICKET_WATCH_EVENTS = found.e;
});

function root(projects = ["pa", "pb"]): Store {
  const d = tempRoot("zzlinear-");
  for (const p of projects) mkdirSync(join(d, p, "squads"), { recursive: true });
  const s = open(d);
  onTestEnd(() => s.close());
  importConfig(s, d);
  for (const p of projects) s.upsert("projects", { label: p }, { observed_at: T });
  return s;
}
const watch = (s: Store, project: string, value: string) => s.upsert("config", { project, file: "limits.conf", key: "ticket_watch" }, { value, observed_at: T });
function keyFile(mode = 0o600): string {
  const file = join(tempRoot("zzlinear-key-"), "linear-key");
  writeFileSync(file, `${KEY}\n`); chmodSync(file, mode);
  return file;
}

type Hist = { at: number; actor: typeof ME | null; to: string | null };
const iso = (t: number) => new Date(t * 1000).toISOString();
function node(id: string, o: { creator?: typeof ME | null; history?: Hist[]; more?: boolean; team?: string; description?: string } = {}) {
  return { identifier: id, title: `title of ${id}`, url: `https://linear.example/issue/${id}`, description: o.description ?? `body of ${id}`,
    priority: 2, createdAt: iso(T - 5000), state: { name: "Todo", type: "unstarted" }, team: { key: o.team ?? "PRD" },
    creator: o.creator === undefined ? ME : o.creator,
    history: { nodes: (o.history ?? []).map((h) => ({ createdAt: iso(h.at), actor: h.actor, toAssignee: h.to ? { id: h.to } : null })), pageInfo: { hasNextPage: !!o.more } } };
}
const page = (nodes: unknown[], next: string | null = null) => ({ data: { viewer: { ...ME, assignedIssues: { nodes, pageInfo: { hasNextPage: !!next, endCursor: next } } } } });

type Sent = { query: string; variables: Row; auth: string };
function fakeFetch(answers: (() => unknown)[], sent: Sent[]) {
  return async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    sent.push({ query: b.query, variables: b.variables, auth: String((init.headers as Record<string, string>).Authorization) });
    const next = answers.shift();
    if (!next) return new Response("{}", { status: 500 });
    const a = next();
    return a instanceof Response ? a : new Response(JSON.stringify(a), { status: 200, headers: { "x-complexity": "1234" } });
  };
}
const ctx = (store: Store, now: number): TickCtx => ({ store, project: "", tick: 1, now, fired: [], poked: new Set() });
const rows = (s: Store) => s.db.query("SELECT * FROM observed_tickets ORDER BY ticket").all() as Row[];
const row = (s: Store, t: string) => s.get("observed_tickets", { source: "linear", ticket: t });
const cards = (s: Store, p: string): Row[] => { try { return JSON.parse(readFileSync(join(s.root, p, "alerts.json"), "utf8")).alerts; } catch { return []; } };

// An observer whose fake Linear answers `answers` in order; run(at) is one tick, waiting for the read to settle.
function rig(s: Store, answers: (() => unknown)[], file = keyFile()) {
  const sent: Sent[] = [];
  const obs = ticketWatchObserver({ linear: { fetch: fakeFetch(answers, sent), keyFile: file }, budgetMs: 2000 });
  return { sent, run: (at: number) => obs.run(ctx(s, at)), answers };
}

describe("the read", () => {
  test("a colleague's assignment is by_other with their name; a self-assignment is not; the key only in the header", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD");
    const { sent, run } = rig(s, [() => page([
      node("PRD-1", { history: [{ at: T - 100, actor: JAN, to: ME.id }] }),
      node("PRD-2", { history: [{ at: T - 100, actor: ME, to: ME.id }], creator: JAN }),
    ])]);
    await run(T);
    expect(sent).toHaveLength(1);
    expect(sent[0].auth).toBe(KEY);
    expect(sent[0].variables).toEqual({ teams: ["PRD"], after: null });
    expect(sent[0].query).toBe(ASSIGNED);
    expect(JSON.stringify(sent.map((x) => [x.query, x.variables]))).not.toContain(KEY);
    const one = row(s, "PRD-1")!, two = row(s, "PRD-2")!;
    expect(one).toMatchObject({ team: "PRD", title: "title of PRD-1", url: "https://linear.example/issue/PRD-1", description: "body of PRD-1",
      priority: 2, state: "Todo", state_type: "unstarted", assigned_by: "Jan Colleague", assigned_at: T - 100, by_other: 1, first_seen_at: T, seen_at: T, gone_at: null });
    expect(two).toMatchObject({ assigned_by: "Me Myself", by_other: 0 });
    const all = JSON.stringify(rows(s)) + JSON.stringify(s.db.query("SELECT * FROM events").all()) + JSON.stringify(s.db.query("SELECT * FROM episodes").all());
    expect(all).not.toContain(KEY);
  });

  test("teams of every project together, one read per DS_LOOP_TICKET_S", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD"); watch(s, "pb", "linear:ops,PRD");
    const { sent, run } = rig(s, [() => page([]), () => page([])]);
    await run(T);
    expect(sent[0].variables.teams).toEqual(["OPS", "PRD"]);
    await run(T + 60);
    expect(sent).toHaveLength(1);
    await run(T + 600);
    expect(sent).toHaveLength(2);
  });

  test("a ticket missing from the next answer gets gone_at, and loses it when it comes back with first_seen_at kept", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD");
    const a = node("PRD-1", { history: [{ at: T - 100, actor: JAN, to: ME.id }] });
    const { run } = rig(s, [() => page([a]), () => page([]), () => page([a])]);
    await run(T);
    await run(T + 600);
    expect(row(s, "PRD-1")).toMatchObject({ gone_at: T + 600, seen_at: T, first_seen_at: T });
    await run(T + 1200);
    expect(row(s, "PRD-1")).toMatchObject({ gone_at: null, seen_at: T + 1200, first_seen_at: T });
  });

  test("two pages: the ticket on page two stays; a read failing on page two changes no row", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD");
    const one = node("PRD-1", { history: [{ at: T - 100, actor: JAN, to: ME.id }] }), two = node("PRD-2", { history: [{ at: T - 50, actor: JAN, to: ME.id }] });
    const { sent, run } = rig(s, [
      () => page([one], "cur-1"), () => page([two]),
      () => page([one], "cur-1"), () => new Response("busy", { status: 503 }),
      () => page([one], "cur-1"), () => page([two]),
    ]);
    await run(T);
    expect(sent.map((x) => x.variables.after)).toEqual([null, "cur-1"]);
    expect(rows(s).map((r) => [r.ticket, r.gone_at])).toEqual([["PRD-1", null], ["PRD-2", null]]);
    const before = JSON.stringify(rows(s));
    await run(T + 600);
    expect(JSON.stringify(rows(s))).toBe(before);
    expect(s.get("episodes", EPISODE)).toMatchObject({ state: "failing", count: 1 });
    await run(T + 1200);
    expect(rows(s).map((r) => [r.ticket, r.gone_at, r.seen_at])).toEqual([["PRD-1", null, T + 1200], ["PRD-2", null, T + 1200]]);
    expect(s.get("episodes", EPISODE)).toMatchObject({ state: "closed", count: 0 });
  });

  test("three failed reads raise the card on each watching project; the next good read clears it", async () => {
    const s = root(["pa", "pb", "pc"]);
    watch(s, "pa", "linear:PRD"); watch(s, "pb", "linear:OPS");
    const a = node("PRD-1", { history: [{ at: T - 100, actor: JAN, to: ME.id }] });
    const fail = () => ({ errors: [{ message: "Authentication required" }] });
    const { run } = rig(s, [() => page([a]), fail, fail, fail, fail, () => page([a])]);
    await run(T);
    const card = alertId(KIND, String(T + 600));
    for (let i = 1; i <= 2; i++) await run(T + 600 * i);
    expect(cards(s, "pa").filter((c) => c.id === card)).toHaveLength(0);
    expect(row(s, "PRD-1")).toMatchObject({ gone_at: null, seen_at: T });
    await run(T + 1800);
    for (const p of ["pa", "pb"]) {
      const got = cards(s, p).filter((c) => c.id === card);
      expect(got).toHaveLength(1);
      expect(got[0].title).toBe("Ticket watch failed");
      expect(String(got[0].question)).toContain("Authentication required");
    }
    expect(cards(s, "pc")).toHaveLength(0);
    expect(s.get("episodes", EPISODE)).toMatchObject({ state: "alerted", count: 3 });
    await run(T + 2400);   // a fourth failure raises nothing new
    expect(cards(s, "pa").filter((c) => c.id === card)).toHaveLength(1);
    await run(T + 3000);
    for (const p of ["pa", "pb"]) expect(cards(s, p).filter((c) => c.id === card && !c.resolved_at)).toHaveLength(0);
    expect(s.get("episodes", EPISODE)).toMatchObject({ state: "closed", count: 0, ended_at: T + 3000 });
    const kinds = (s.db.query("SELECT kind FROM events WHERE kind LIKE 'ticket_watch_%' ORDER BY id").all() as Row[]).map((r) => r.kind);
    expect(kinds).toEqual(["ticket_watch_failed", "ticket_watch_failed", "ticket_watch_failed", "ticket_watch_alerted", "ticket_watch_failed", "ticket_watch_recovered"]);
  });

  test("a key file others can read is a failed read whose card names the file and the docs", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD");
    const file = keyFile(0o644);
    const { sent, run } = rig(s, [], file);
    for (let i = 0; i < 3; i++) await run(T + 600 * i);
    expect(sent).toHaveLength(0);
    const got = cards(s, "pa").filter((c) => c.id === alertId(KIND, String(T)));
    expect(String(got[0]?.question)).toContain(file);
    expect(String(got[0]?.question)).toContain('docs/USAGE.md, "Tickets in Linear"');
  });

  test("nobody watching: no fetch, the key file is not opened, every open row gets gone_at", async () => {
    const s = root();
    s.upsert("observed_tickets", { source: "linear", ticket: "PRD-1" }, { team: "PRD", title: "t", by_other: 1, first_seen_at: T, seen_at: T, observed_at: T });
    s.upsert("observed_tickets", { source: "linear", ticket: "PRD-2" }, { team: "PRD", title: "t", by_other: 1, first_seen_at: T, seen_at: T, gone_at: T - 10, observed_at: T });
    watch(s, "pa", "-");
    const { sent, run } = rig(s, [], join(tempRoot("zzlinear-nokey-"), "absent"));
    await run(T + 60);
    expect(sent).toHaveLength(0);
    expect(rows(s).map((r) => [r.ticket, r.gone_at])).toEqual([["PRD-1", T + 60], ["PRD-2", T - 10]]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind LIKE 'ticket_watch_%'").get()).toEqual({ n: 0 });
    expect(s.get("episodes", CURSOR)).toBeNull();
  });

  test("a project whose ticket_watch_events lacks assigned is not watched for assignments", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD");
    s.upsert("observed_tickets", { source: "linear", ticket: "PRD-1" }, { team: "PRD", title: "t", by_other: 1, first_seen_at: T, seen_at: T, observed_at: T });
    s.upsert("config", { project: "pa", file: "limits.conf", key: "ticket_watch_events" }, { value: "comments,mentions", observed_at: T });
    const { sent, run } = rig(s, [() => ({ data: { viewer: ME } }), () => ({ data: { notifications: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })]);
    await run(T + 60);
    expect(sent.map((x) => x.query)).not.toContain(ASSIGNED);
    expect(sent.length).toBeGreaterThan(0);   // the mentions were read
    expect(rows(s).map((r) => [r.ticket, r.gone_at])).toEqual([["PRD-1", T + 60]]);
  });
});

// A stubbed source: each read is answered by the next of `answers` (a ReadResult, or a list of events for a good
// read), and its arguments are kept in `asked`.
function stubRig(s: Store, answers: (ReadResult | TicketEvent[])[]) {
  const asked: ReadArgs[] = [];
  const src: TicketSource = { name: "linear", read: async (a) => {
    asked.push(a);
    const next = answers.shift() ?? { ok: false, error: "no answer left" };
    return Array.isArray(next) ? { ok: true, viewer: ME, assigned: [], events: next, calls: 1, complexity: null } : next;
  } };
  const make = () => ticketWatchObserver({ source: (p) => (p === "linear" ? src : null), budgetMs: 2000 });
  let obs = make();
  return { asked, answers, run: (at: number) => obs.run(ctx(s, at)), restart: () => { obs = make(); } };
}
const events = (s: Store, project: string, value: string) => s.upsert("config", { project, file: "limits.conf", key: "ticket_watch_events" }, { value, observed_at: T });
const squad = (s: Store, project: string, topic: string, ticket: string) => {
  s.upsert("squads", { project, topic }, { status: "running", framing: null, observed_at: T, updated_at: T });
  s.upsert("units", { project, squad: topic, slug: "u1" }, { doc: JSON.stringify({ title: `[${ticket}] Fix it`, links: [] }), observed_at: T, updated_at: T });
};
const ev = (id: string, ticket: string, at: number, o: Partial<TicketEvent> = {}): TicketEvent => ({ source: "linear", id, ticket, team: ticket.split("-")[0],
  title: `title of ${ticket}`, url: `https://linear.example/issue/${ticket}#${id}`, kind: "comment", author: "Jan Colleague", at, body: `said ${id}`, ...o });
const stored = (s: Store) => s.db.query("SELECT id, ticket, kind, seen_at FROM observed_ticket_events ORDER BY id").all() as Row[];
const cursor = (s: Store) => JSON.parse(String(s.get("episodes", CURSOR)?.result ?? "{}")).since as Record<string, number> | undefined;
const assigned = (ticket: string): AssignedTicket => ({ ticket, team: ticket.split("-")[0], title: `title of ${ticket}`, url: `https://linear.example/issue/${ticket}`,
  description: "", priority: 2, state: "Todo", stateType: "unstarted", createdAt: T - 5000, creator: JAN, history: [{ at: T - 100, actor: JAN, to: ME.id }], historyComplete: true });

describe("events", () => {
  test("a comment on a covered ticket lands once: a second read and a restart add no second row", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD"); events(s, "pa", "comments");
    squad(s, "pa", "export-fix", "PRD-12");
    const c1 = ev("c1", "PRD-12", T + 300, { body: "é".repeat(BODY_MAX) });
    const { asked, run, restart } = stubRig(s, [[], [c1, ev("c2", "PRD-99", T + 300)], [c1], [c1]]);
    await run(T + 60);
    expect(asked[0]).toMatchObject({ scope: ["PRD"], tickets: ["PRD-12"], since: T + 60 });
    expect([...asked[0].want]).toEqual(["comments"]);
    expect(cursor(s)).toEqual({ linear: T + 60 });
    await run(T + 660);
    expect(asked[1].since).toBe(T + 60);
    expect(stored(s)).toEqual([{ id: "c1", ticket: "PRD-12", kind: "comment", seen_at: T + 660 }]);   // PRD-99 has no squad: not stored
    expect(Buffer.byteLength(String(s.db.query("SELECT body FROM observed_ticket_events").get()!.body))).toBeLessThanOrEqual(BODY_MAX);
    expect(cursor(s)).toEqual({ linear: T + 660 - OVERLAP_S });
    await run(T + 1260);
    restart();
    await run(T + 1860);
    expect(asked[3].since).toBe(T + 1260 - OVERLAP_S);
    expect(stored(s)).toEqual([{ id: "c1", ticket: "PRD-12", kind: "comment", seen_at: T + 660 }]);
    expect(rows(s)).toEqual([]);   // no assigned read was asked for
  });

  test("a comment from before the first read never lands", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD"); events(s, "pa", "comments");
    squad(s, "pa", "export-fix", "PRD-12");
    const { run } = stubRig(s, [[ev("c0", "PRD-12", T + 10)], [ev("c0", "PRD-12", T + 10)]]);
    await run(T + 60);
    await run(T + 660);
    expect(stored(s)).toEqual([]);
  });

  test("two failed reads, then a good one lands a comment posted during them; the assigned rows stay as they were", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD"); events(s, "pa", "assigned,comments");
    squad(s, "pa", "export-fix", "PRD-12");
    const good = (e: TicketEvent[]): ReadResult => ({ ok: true, viewer: ME, assigned: [assigned("PRD-1")], events: e, calls: 3, complexity: null });
    const bad: ReadResult = { ok: false, error: "Linear answered 503" };
    const { asked, run } = stubRig(s, [good([]), bad, bad, good([ev("c1", "PRD-12", T + 700)])]);
    await run(T + 60);
    expect(row(s, "PRD-1")).toMatchObject({ by_other: 1, seen_at: T + 60, gone_at: null });
    await run(T + 660);
    await run(T + 1260);
    expect(row(s, "PRD-1")).toMatchObject({ seen_at: T + 60, gone_at: null });
    expect(stored(s)).toEqual([]);
    expect(cards(s, "pa")).toEqual([]);   // two failures raise no card
    await run(T + 1860);
    expect(asked[3].since).toBe(T + 60);   // the failed reads left the cursor where it was
    expect(stored(s).map((r) => r.id)).toEqual(["c1"]);
    expect(row(s, "PRD-1")).toMatchObject({ first_seen_at: T + 60, seen_at: T + 1860 });
    expect(s.get("episodes", EPISODE)).toMatchObject({ state: "closed" });
  });

  test("a mention lands for a covered ticket or a team of a mentions project, and nothing a project did not ask for", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD"); events(s, "pa", "mentions");
    watch(s, "pb", "linear:OPS");   // assigned only
    squad(s, "pa", "export-fix", "PRD-12"); squad(s, "pb", "logs", "OPS-3");
    const m = (id: string, ticket: string) => ev(id, ticket, T + 300, { kind: "mention" });
    const { asked, run } = stubRig(s, [[], [m("m1", "PRD-4"), m("m2", "OPS-3"), m("m3", "OPS-9"), ev("c1", "PRD-12", T + 300)]]);
    await run(T + 60);
    expect(asked[0]).toMatchObject({ scope: ["OPS", "PRD"], tickets: [] });
    expect([...asked[0].want].sort()).toEqual(["assigned", "mentions"]);
    await run(T + 660);
    // m1: PRD is pa's team. m2 and m3: pb asked for no mentions. c1: nobody asked for comments.
    expect(stored(s).map((r) => r.id)).toEqual(["m1"]);
  });

  test("assigned only: no comments or mentions asked, no cursor; turning events off drops the cursor", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD"); events(s, "pa", "comments");
    const { asked, run } = stubRig(s, [[], []]);
    await run(T + 60);
    expect(cursor(s)).toEqual({ linear: T + 60 });
    events(s, "pa", "assigned");
    await run(T + 660);
    expect([...asked[1].want]).toEqual(["assigned"]);
    expect(asked[1].tickets).toEqual([]);
    expect(s.get("episodes", CURSOR)).toBeNull();
  });

  test("a source no adapter serves is a failed read", async () => {
    const s = root();
    watch(s, "pa", "linear:PRD");
    const obs = ticketWatchObserver({ source: () => null, budgetMs: 2000 });
    await obs.run(ctx(s, T + 60));
    expect(s.get("episodes", EPISODE)).toMatchObject({ state: "failing", count: 1 });
    expect(String(s.get("episodes", EPISODE)!.result)).toContain("no ticket source serves 'linear'");
  });

  test("the old Linear watch: its open card is resolved on the first run and its row goes", async () => {
    const s = root();
    const { alert } = await import("../../bin/loop/core/actuator.ts");
    await alert(s, "pa", OLD.kind, String(T - 500), "The Linear watch failed 3 reads in a row.", { title: "Linear watch failed" });
    s.upsert("episodes", OLD, { state: "alerted", started_at: T - 500, count: 3, source: "loop", result: JSON.stringify({ error: "x", projects: ["pa"] }), observed_at: T });
    const id = alertId(OLD.kind, String(T - 500));
    expect(cards(s, "pa").filter((c) => c.id === id && !c.resolved_at)).toHaveLength(1);
    const { asked, run } = stubRig(s, []);
    await run(T + 60);   // nobody watches: the old row goes all the same
    expect(asked).toEqual([]);
    expect(cards(s, "pa").filter((c) => c.id === id && !c.resolved_at)).toHaveLength(0);
    expect(s.get("episodes", OLD)).toBeNull();
  });
});

describe("who assigned it", () => {
  const issue = (o: Partial<WatchedIssue>): WatchedIssue => ({ ticket: "PRD-1", team: "PRD", title: "", url: "", description: "", priority: null,
    state: null, stateType: null, createdAt: T - 5000, creator: ME, history: [], historyComplete: true, ...o });
  test("the newest entry that set the viewer wins", () => {
    expect(assignerOf(issue({ history: [{ at: T - 10, actor: ME, to: ME.id }, { at: T - 100, actor: JAN, to: ME.id }] }), ME.id))
      .toEqual({ by: "Me Myself", at: T - 10, byOther: false });
  });
  test("an entry with no actor (an automation) counts as someone else", () => {
    expect(assignerOf(issue({ history: [{ at: T - 10, actor: null, to: ME.id }] }), ME.id)).toEqual({ by: null, at: T - 10, byOther: true });
  });
  test("no entry, history read to its end: the creator, at creation", () => {
    expect(assignerOf(issue({ creator: JAN, history: [{ at: T - 10, actor: JAN, to: "u-other" }] }), ME.id)).toEqual({ by: "Jan Colleague", at: T - 5000, byOther: true });
    expect(assignerOf(issue({ creator: ME }), ME.id)).toEqual({ by: "Me Myself", at: T - 5000, byOther: false });
  });
  test("no entry and more history: unknown, never by_other", () => {
    expect(assignerOf(issue({ creator: JAN, historyComplete: false }), ME.id)).toEqual({ by: null, at: null, byOther: false });
  });
  test("history comes back newest first whatever order Linear sends", async () => {
    const sent: Sent[] = [];
    const r = await linear({ keyFile: keyFile(), fetch: fakeFetch([() => page([node("PRD-1", { history: [
      { at: T - 300, actor: JAN, to: ME.id }, { at: T - 10, actor: ME, to: ME.id }] })])], sent) }).assigned(["PRD"]);
    expect(r.ok && r.issues[0].history.map((h) => h.at)).toEqual([T - 10, T - 300]);
    expect(r.ok && r.complexity).toBe(1234);
  });
});

describe("values", () => {
  test("a description is cut to 8 KiB without breaking a character", () => {
    const cut = cutBytes("é".repeat(5000));
    expect(Buffer.byteLength(cut)).toBe(8192);
    expect(cutBytes("x".repeat(9000)).length).toBe(8192);
    expect(cutBytes("short")).toBe("short");
  });
});
