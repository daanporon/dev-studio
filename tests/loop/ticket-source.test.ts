// ticket-source.test.ts — watch-ticket-mentions U2: the ticket source seam (bin/tracker/source.ts) and its Linear
// adapter's read() (bin/tracker/linear.ts) over a stubbed Linear (a fake fetch that answers by query). The read
// returns the assigned list as assigned() does, plus comments and mentions in one shape, leaving out the viewer's
// own, bots', external users' and pre-cursor items; `want` without assigned makes no assigned query; a failed later
// page fails the read; a ticket-shaped token Linear does not know does not fail it, and one whose prefix is no team's
// key never reaches a batch. A mention added by editing an older comment counts at the notification's time, and the
// mentions query reads archived notifications too. Authors, workspace and text are made up.
import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../../bin/loop/core/store.ts";
import { tempRoot } from "./temp-roots.ts";
import { linear } from "../../bin/tracker/linear.ts";
import { sourceFor, TICKET_SERVICES, type ReadArgs, type WatchEvent } from "../../bin/tracker/source.ts";

const KEY = "lin_api_testkeyCCCCCCCCCCCCCCCCCCCCCCCC";
const T = 1_800_000_000, SINCE = T - 600;
const ME = { id: "u-me", name: "Me Myself" }, JAN = { id: "u-jan", name: "Jan Colleague" };
const iso = (t: number) => new Date(t * 1000).toISOString();
const URL_OF = (id: string) => `https://linear.app/example/issue/${id}`;

function keyFile(): string {
  const file = join(tempRoot("zzticket-key-"), "linear-key");
  writeFileSync(file, `${KEY}\n`); chmodSync(file, 0o600);
  return file;
}

type Sent = { query: string; variables: Row };
type Answer = (q: string, v: Row) => unknown;
function fakeFetch(answer: Answer, sent: Sent[]) {
  return async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    sent.push({ query: b.query, variables: b.variables ?? {} });
    const a = answer(b.query, b.variables ?? {});
    return a instanceof Response ? a : new Response(JSON.stringify(a), { status: 200, headers: { "x-complexity": "321" } });
  };
}
const source = (answer: Answer, sent: Sent[]) => sourceFor("linear", { keyFile: keyFile(), fetch: fakeFetch(answer, sent) })!;
const args = (want: WatchEvent[], o: Partial<ReadArgs> = {}): ReadArgs => ({ scope: ["PRD"], tickets: ["PRD-12"], since: SINCE, want: new Set(want), ...o });

// Linear's shapes, as the queries ask for them.
const assignedPage = { data: { viewer: { ...ME, assignedIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
  identifier: "PRD-5", title: "Fix the export", url: URL_OF("PRD-5"), description: "the export drops rows", priority: 2, createdAt: iso(T - 5000),
  state: { name: "Todo", type: "unstarted" }, team: { key: "PRD" }, creator: JAN,
  history: { nodes: [{ createdAt: iso(T - 4000), actor: JAN, toAssignee: { id: ME.id } }], pageInfo: { hasNextPage: false } } }] } } } };
type C = { id: string; at: number; user?: typeof ME | null; bot?: boolean; external?: boolean; body?: string };
const comment = (c: C) => ({ id: c.id, body: c.body ?? `text of ${c.id}`, url: `${URL_OF("PRD-12")}#comment-${c.id}`, createdAt: iso(c.at),
  user: c.user === undefined ? JAN : c.user, externalUser: c.external ? { id: "x-1" } : null, botActor: c.bot ? { id: "b-1" } : null });
const ticket = (id: string, cs: C[], next: string | null = null) => ({ identifier: id, title: `Title of ${id}`, url: URL_OF(id), team: { key: id.split("-")[0] },
  comments: { nodes: cs.map(comment), pageInfo: { hasNextPage: !!next, endCursor: next } } });
const PRD12 = [
  { id: "c-jan", at: T - 100 },
  { id: "c-me", at: T - 90, user: ME },
  { id: "c-bot", at: T - 80, bot: true },                                     // a workspace user's name, but a bot posted it
  { id: "c-ext", at: T - 70, external: true },                                // synced from an external user
  { id: "c-old", at: SINCE - 1 },
];
type N = { id: string; at: number; type?: string; comment?: C; actor?: typeof ME | null; bot?: boolean; on?: string };
const note = (n: N) => ({ id: n.id, type: n.type ?? (n.comment ? "issueCommentMention" : "issueMention"), createdAt: iso(n.at),
  actor: n.actor === undefined ? JAN : n.actor, botActor: n.bot ? { id: "b-2" } : null, comment: n.comment ? comment(n.comment) : null,
  issue: { identifier: n.on ?? "PRD-12", title: `Title of ${n.on ?? "PRD-12"}`, url: URL_OF(n.on ?? "PRD-12"), description: "hey @me, look at this", team: { key: (n.on ?? "PRD-12").split("-")[0] } } });
const notes = (ns: N[], next: string | null = null) => ({ data: { notifications: { nodes: ns.map(note), pageInfo: { hasNextPage: !!next, endCursor: next } } } });
const NOTES: N[] = [
  { id: "n-1", at: T - 100, comment: { id: "c-jan", at: T - 100 } },              // the same comment as a mention: one row, kind mention
  { id: "n-2", at: T - 50, on: "OPS-3" },                                            // a mention in a description
  { id: "n-3", at: T - 40, on: "OPS-4", bot: true, actor: null },                   // a bot's
  { id: "n-4", at: T - 30, on: "OPS-5", comment: { id: "c-x", at: T - 30, external: true } }, // an external user's comment
  { id: "n-5", at: T - 20, on: "OPS-6", actor: null },                              // no workspace actor
  { id: "n-6", at: SINCE - 5, on: "OPS-7" },                                         // before the cursor
  { id: "n-7", at: T - 15, on: "OPS-8", actor: ME },                                 // the viewer's own, in a description
  { id: "n-8", at: T - 12, on: "OPS-9", comment: { id: "c-mine", at: T - 12, user: ME } }, // the viewer's own, in a comment
  { id: "n-9", at: T - 10, on: "OPS-10", comment: { id: "c-botm", at: T - 10, bot: true } }, // a bot's comment
];

const teamsPage = (keys: string[], next: string | null = null) =>
  ({ data: { teams: { nodes: keys.map((key) => ({ key })), pageInfo: { hasNextPage: !!next, endCursor: next } } } });
const kind = (s: Sent) => s.query.includes("assignedIssues") ? "assigned" : s.query.includes("teams(") ? "teams"
  : s.query.includes("notifications(") ? "mentions" : s.query.includes("$i0") ? "batch" : s.query.includes("issue(id: $id)") ? "one" : "other";

// The usual Linear: answers each query kind; `batch` decides a comments batch, `one` a single ticket, `teams` the
// team keys (PRD and OPS).
function linearAnswers(o: { batch?: Answer; one?: Answer; mentions?: Answer; teams?: Answer } = {}): Answer {
  return (q, v) => {
    if (q.includes("assignedIssues")) return assignedPage;
    if (q.includes("teams(")) return (o.teams ?? (() => teamsPage(["PRD", "OPS"])))(q, v);
    if (q.includes("notifications(")) return (o.mentions ?? (() => notes(NOTES)))(q, v);
    if (q.includes("$i0")) return (o.batch ?? (() => ({ data: { t0: ticket("PRD-12", PRD12) } })))(q, v);
    if (q.includes("issue(id: $id)")) return (o.one ?? (() => ({ data: { issue: ticket(String(v.id), []) } })))(q, v);
    if (q.includes("viewer")) return { data: { viewer: ME } };
    return new Response("{}", { status: 500 });
  };
}

describe("sourceFor", () => {
  test("linear has an adapter; an unknown provider has none", () => {
    expect(sourceFor("linear")?.name).toBe("linear");
    expect(sourceFor("github")).toBeNull();
    expect(sourceFor("jira")).toBeNull();
  });
});

describe("linear read()", () => {
  test("assigned as assigned() returns it, plus comments and mentions, others' only, after the cursor", async () => {
    const sent: Sent[] = [];
    const r = await source(linearAnswers(), sent).read(args(["assigned", "comments", "mentions"]));
    const old = await linear({ keyFile: keyFile(), fetch: fakeFetch(linearAnswers(), []) }).assigned(["PRD"]);
    if (!r.ok || !old.ok) throw new Error(`read failed: ${JSON.stringify(r)}`);
    expect(r.assigned).toEqual(old.issues);
    expect(r.viewer).toEqual(ME);
    expect(r.events).toEqual([
      { source: "linear", id: "c-jan", ticket: "PRD-12", team: "PRD", title: "Title of PRD-12", url: `${URL_OF("PRD-12")}#comment-c-jan`,
        kind: "mention", author: "Jan Colleague", at: T - 100, body: "text of c-jan" },
      { source: "linear", id: "n-2", ticket: "OPS-3", team: "OPS", title: "Title of OPS-3", url: URL_OF("OPS-3"),
        kind: "mention", author: "Jan Colleague", at: T - 50, body: "hey @me, look at this" },
    ]);
    // The viewer came with the assigned read: no second viewer query. The team keys, one batch, one mentions page.
    expect(sent.map(kind)).toEqual(["assigned", "teams", "batch", "mentions"]);
    expect(sent[2].variables).toEqual({ i0: "PRD-12" });
    expect(sent[2].query).toContain(`createdAt: { gt: "${iso(SINCE)}" }`);
    expect(r.calls).toBe(4);
    expect(r.complexity).toBe(321);
  });

  test("comments alone: a comment stays a comment, and the bot, external, own and old ones are left out", async () => {
    const r = await source(linearAnswers(), []).read(args(["comments"]));
    expect(r.ok && r.events.map((e) => [e.id, e.kind])).toEqual([["c-jan", "comment"]]);
  });

  test("want without assigned makes no assigned query; the viewer is read on its own", async () => {
    const sent: Sent[] = [];
    const r = await source(linearAnswers(), sent).read(args(["comments", "mentions"]));
    expect(r.ok && r.assigned).toBeUndefined();
    expect(r.ok && r.viewer).toEqual(ME);
    expect(sent.some((s) => s.query.includes("assignedIssues"))).toBe(false);
    expect(sent[0].query).toContain("viewer { id name }");
  });

  test("assigned alone reads no comment or mention; nothing wanted makes no call and opens no key", async () => {
    const sent: Sent[] = [];
    const r = await source(linearAnswers(), sent).read(args(["assigned"]));
    expect(r.ok && r.events).toEqual([]);
    expect(sent.map((s) => s.query.includes("assignedIssues"))).toEqual([true]);
    const none = await sourceFor("linear", { keyFile: join(tempRoot("zzticket-nokey-"), "absent"), fetch: fakeFetch(linearAnswers(), sent) })!
      .read(args([]));
    expect(none).toEqual({ ok: true, viewer: null, events: [], calls: 0, complexity: null });
    expect(sent).toHaveLength(1);
  });

  test("a failed later page of mentions fails the read", async () => {
    const r = await source(linearAnswers({ mentions: (_q, v) => (v.after ? new Response("{}", { status: 502 }) : notes(NOTES, "cur-2")) }), [])
      .read(args(["mentions"]));
    expect(r).toEqual({ ok: false, error: "Linear answered HTTP 502" });
  });

  test("a failed later page of a ticket's comments fails the read; a good one adds its comments", async () => {
    const batch = () => ({ data: { t0: ticket("PRD-12", [{ id: "c-1", at: T - 10 }], "cur-c") } });
    const bad = await source(linearAnswers({ batch, one: () => new Response("{}", { status: 500 }) }), []).read(args(["comments"]));
    expect(bad).toEqual({ ok: false, error: "Linear answered HTTP 500" });
    const sent: Sent[] = [];
    const good = await source(linearAnswers({ batch, one: (_q, v) => ({ data: { issue: ticket(String(v.id), [{ id: "c-2", at: T - 5 }]) } }) }), sent)
      .read(args(["comments"]));
    expect(good.ok && good.events.map((e) => e.id)).toEqual(["c-1", "c-2"]);
    expect(sent.at(-1)!.variables).toEqual({ id: "PRD-12", after: "cur-c" });
  });

  test("a ticket of a real team Linear does not have (PRD-999) next to PRD-12 still returns PRD-12's comments", async () => {
    const sent: Sent[] = [];
    const r = await source(linearAnswers({
      batch: () => ({ errors: [{ message: "Entity not found: Issue", extensions: { code: "INPUT_ERROR" } }], data: null }),
      one: (_q, v) => (v.id === "PRD-999" ? { errors: [{ message: "Entity not found: Issue - Could not find referenced Issue." }], data: null }
        : { data: { issue: ticket("PRD-12", PRD12) } }),
    }), sent).read(args(["comments"], { tickets: ["prd-999", "PRD-12"] }));
    expect(r.ok && r.events.map((e) => e.id)).toEqual(["c-jan"]);
    expect(sent.filter((s) => kind(s) === "one").map((s) => s.variables.id)).toEqual(["PRD-999", "PRD-12"]);
  });

  test("tokens whose prefix is no team's key (APPROVE-409, AUTH-80) never reach a batch: team keys plus batches", async () => {
    const sent: Sent[] = [];
    const tickets = ["APPROVE-409", "auth-80", "NOPE", "PRD-12", "OPS-3", "X-Y-1"];
    const r = await source(linearAnswers({
      batch: (_q, v) => ({ data: Object.fromEntries(Object.entries(v).map(([k, id]) => [`t${k.slice(1)}`, ticket(String(id), id === "PRD-12" ? PRD12 : [])])) }),
    }), sent).read(args(["comments"], { tickets }));
    expect(r.ok && r.events.map((e) => e.id)).toEqual(["c-jan"]);
    expect(sent.map(kind)).toEqual(["other", "teams", "batch"]);              // the viewer, the team keys, one batch
    expect(sent[2].variables).toEqual({ i0: "PRD-12", i1: "OPS-3" });
    expect(r.ok && r.calls).toBe(3);
  });

  test("team keys are read every page to the end, and a ticket of a later page's team is kept", async () => {
    const sent: Sent[] = [];
    const r = await source(linearAnswers({
      teams: (_q, v) => (v.after ? teamsPage(["OPS"]) : teamsPage(["PRD"], "cur-t")),
      batch: (_q, v) => ({ data: Object.fromEntries(Object.entries(v).map(([k, id]) => [`t${k.slice(1)}`, ticket(String(id), [])])) }),
    }), sent).read(args(["comments"], { tickets: ["OPS-3", "APPROVE-409"] }));
    expect(r.ok).toBe(true);
    expect(sent.filter((s) => kind(s) === "teams").map((s) => s.variables.after ?? null)).toEqual([null, "cur-t"]);
    expect(sent.find((s) => kind(s) === "batch")!.variables).toEqual({ i0: "OPS-3" });
    const failed = await source(linearAnswers({ teams: (_q, v) => (v.after ? new Response("{}", { status: 502 }) : teamsPage(["PRD"], "cur-t")) }), [])
      .read(args(["comments"]));
    expect(failed).toEqual({ ok: false, error: "Linear answered HTTP 502" });
  });

  test("a mention added by editing an older comment counts at the notification's time: one event, the comment's id", async () => {
    const r = await source(linearAnswers({
      mentions: () => notes([{ id: "n-edit", at: T - 5, on: "OPS-3", comment: { id: "c-older", at: SINCE - 3000, body: "now @me" } }]),
    }), []).read(args(["mentions"]));
    expect(r.ok && r.events).toEqual([{ source: "linear", id: "c-older", ticket: "OPS-3", team: "OPS", title: "Title of OPS-3",
      url: `${URL_OF("PRD-12")}#comment-c-older`, kind: "mention", author: "Jan Colleague", at: T - 5, body: "now @me" }]);
  });

  test("the mentions query reads archived notifications too", async () => {
    const sent: Sent[] = [];
    await source(linearAnswers(), sent).read(args(["mentions"]));
    expect(sent.find((s) => kind(s) === "mentions")!.query).toContain("includeArchived: true");
  });

  test("any other error on a single ticket still fails the read", async () => {
    const r = await source(linearAnswers({
      batch: () => ({ errors: [{ message: "Rate limit exceeded" }] }),
      one: () => ({ errors: [{ message: "Rate limit exceeded" }] }),
    }), []).read(args(["comments"]));
    expect(r).toEqual({ ok: false, error: "Linear: Rate limit exceeded" });
  });

  test("tickets go in batches of 20, aliased", async () => {
    const sent: Sent[] = [];
    const ids = Array.from({ length: 25 }, (_, i) => `PRD-${i + 1}`);
    const r = await source(linearAnswers({
      batch: (_q, v) => ({ data: Object.fromEntries(Object.entries(v).map(([k, id]) => [`t${k.slice(1)}`, ticket(String(id), [])])) }),
    }), sent).read(args(["comments"], { tickets: ids }));
    expect(r.ok).toBe(true);
    const batches = sent.filter((s) => s.query.includes("$i0"));
    expect(batches.map((b) => Object.keys(b.variables).length)).toEqual([20, 5]);
  });
});

// What a unit that waits on a ticket reads (TicketService): the four states, Linear's URLs and its key.
describe("linear ticket states", () => {
  const TYPES: Record<string, string> = { "PRD-1": "completed", "PRD-2": "started", "PRD-3": "canceled", "PRD-4": "duplicate", "PRD-5": "triage" };
  const notFound = { errors: [{ message: "Entity not found: Issue" }] };
  const one = (id: string) => ({ url: URL_OF(id), state: { type: TYPES[id] } });
  const answer = (q: string, v: Row) => {
    if (q.includes("$id:")) return TYPES[String(v.id)] ? { data: { issue: one(String(v.id)) } } : notFound;
    const ids = Object.values(v).map(String);
    return ids.every((id) => TYPES[id]) ? { data: Object.fromEntries(ids.map((id, i) => [`t${i}`, one(id)])) } : notFound;
  };
  const service = (a: Answer, sent: Sent[] = []) => TICKET_SERVICES.linear({ keyFile: keyFile(), fetch: fakeFetch(a, sent) });

  test("completed, started, cancelled and duplicate come back as the loop's states, in one query", async () => {
    const sent: Sent[] = [];
    expect(await service(answer, sent).states(Object.keys(TYPES))).toEqual({ ok: true, tickets: {
      "PRD-1": { state: "completed", url: URL_OF("PRD-1") }, "PRD-2": { state: "open", url: URL_OF("PRD-2") },
      "PRD-3": { state: "cancelled", url: URL_OF("PRD-3") }, "PRD-4": { state: "cancelled", url: URL_OF("PRD-4") },
      "PRD-5": { state: "open", url: URL_OF("PRD-5") },
    } });
    expect(sent.length).toBe(1);
    expect(sent.every((q) => !/mutation/.test(q.query))).toBe(true);
  });

  test("one unknown ticket beside a known one: it is missing and the other is still read", async () => {
    expect(await service(answer).states(["PRD-999", "PRD-1"])).toEqual({ ok: true, tickets: {
      "PRD-999": { state: "missing", url: null }, "PRD-1": { state: "completed", url: URL_OF("PRD-1") },
    } });
  });

  test("a failed read is an error, never a state", async () => {
    const r = await service(() => new Response("boom", { status: 500 })).states(["PRD-1"]);
    expect(r.ok).toBe(false);
    const other = await service((q) => (q.includes("$id:") ? { errors: [{ message: "rate limited" }] } : notFound)).states(["PRD-1"]);
    expect(other).toEqual({ ok: false, error: expect.stringContaining("rate limited") });
  });

  test("no key is a problem that names the file and makes no call", () => {
    const file = join(tempRoot("zzticket-nokey-"), "linear-key");
    const sent: Sent[] = [];
    expect(TICKET_SERVICES.linear({ keyFile: file, fetch: fakeFetch(answer, sent) }).keyProblem()).toContain(file);
    expect(service(answer).keyProblem()).toBeNull();
    expect(sent.length).toBe(0);
  });

  test("a ticket URL names its ticket; any other URL names none", () => {
    const svc = service(answer);
    for (const u of [URL_OF("PRD-12"), `${URL_OF("PRD-12")}/fix-the-export`, `${URL_OF("prd-12")}/fix#comment-1`]) expect([u, svc.idFromUrl(u)]).toEqual([u, "PRD-12"]);
    for (const u of ["https://linear.app/example/project/x", "https://example.com/a/issue/PRD-12", "http://linear.app/a/issue/PRD-12", "PRD-12"]) expect([u, svc.idFromUrl(u)]).toEqual([u, null]);
  });
});
