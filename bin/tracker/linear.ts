// tracker/linear.ts — the Linear implementation of tracker.ts's interface (linear-tracker U4), over Linear's
// GraphQL API. The API key is read on each call from a host file outside the repo and loop.db:
// $DS_LINEAR_KEY_FILE, else ${XDG_CONFIG_HOME:-~/.config}/dev-studio/linear-key, mode 0600 (a file others can
// read is refused). The key is sent only as the Authorization header and never logged or returned in an error.
// Besides the tracker calls, assigned(teams) reads the open tickets assigned to the key's user in those teams,
// page by page to the end (linear-watch U1).
// read() is the Linear ticket source (source.ts, watch-ticket-mentions U2) the ticket watch calls
// (bin/loop/observers/ticket-watch.ts): that same assigned read, then the
// comments on the asked tickets, then the viewer's mentions, each only when `want` asks for it (see readEvents).
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AssignedTicket, ReadArgs, ReadResult, StatesRead, TicketEvent, TicketFact, TicketService, TicketSource, TicketState, Who } from "./source.ts";
import type { Tracker, TrackerResult } from "./tracker.ts";

const API = "https://api.linear.app/graphql";
const TIMEOUT_MS = 15_000;

export function keyFile(): string {
  return process.env.DS_LINEAR_KEY_FILE || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dev-studio", "linear-key");
}

function readKey(file: string): string {
  let st;
  try { st = statSync(file); } catch { throw new Error(`no Linear API key file at ${file}`); }
  if (st.mode & 0o077) throw new Error(`the Linear API key file ${file} is readable by others: chmod 600 it`);
  const key = readFileSync(file, "utf8").trim();
  if (!key) throw new Error(`the Linear API key file ${file} is empty`);
  return key;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type LinearOpts = { fetch?: Fetch; keyFile?: string };
type Issue = { id: string; identifier: string; assignee: { id: string } | null; state: { id: string; type: string } | null;
  team: { states: { nodes: { id: string; name: string; position: number }[] } } | null };

const ISSUE = `query($id: String!) { issue(id: $id) { id identifier assignee { id } state { id type }
  team { states(filter: { type: { eq: "started" } }) { nodes { id name position } } } } }`;
const USERS = `query($v: String!) { users(filter: { or: [{ email: { eq: $v } }, { displayName: { eq: $v } }, { name: { eq: $v } }] }) { nodes { id } } }`;
const VIEWER = `query { viewer { id } }`;
const UPDATE = `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`;
const COMMENT = `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`;

// The watch read: 50 tickets a page and each ticket's newest 20 history entries (Linear's connections list
// newest first), well under Linear's query complexity limit. Done and cancelled tickets are left out.
const PAGE = 50, HISTORY = 20, MAX_PAGES = 20;
export const ASSIGNED = `query($teams: [String!], $after: String) { viewer { id name
  assignedIssues(first: ${PAGE}, after: $after, filter: { team: { key: { in: $teams } }, state: { type: { nin: ["completed", "canceled"] } } }) {
    nodes { identifier title url description priority createdAt state { name type } team { key } creator { id name }
      history(first: ${HISTORY}) { nodes { createdAt actor { id name } toAssignee { id } } pageInfo { hasNextPage } } }
    pageInfo { hasNextPage endCursor } } } }`;

type Node = { identifier: string; title: string; url: string; description: string | null; priority: number | null; createdAt: string;
  state: { name: string; type: string } | null; team: { key: string } | null; creator: Who;
  history: { nodes: { createdAt: string; actor: Who; toAssignee: { id: string } | null }[]; pageInfo: { hasNextPage: boolean } } | null };
type Page = { viewer: { id: string; name: string; assignedIssues: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } };

/** One ticket of the watch read (source.ts's AssignedTicket). */
export type WatchedIssue = AssignedTicket;
/** The whole answer, or an error: a read that did not reach the last page is an error. `complexity`: the
 *  largest query complexity Linear reported for one page (its x-complexity header), when it did. */
export type AssignedRead = { ok: true; viewer: { id: string; name: string }; issues: WatchedIssue[]; pages: number; complexity: number | null }
  | { ok: false; error: string };
export type LinearTracker = Tracker & TicketSource & { assigned(teams: string[]): Promise<AssignedRead>; states(ids: string[]): Promise<StatesRead> };

/** Linear as a service a unit's ticket wait reads (source.ts TicketService). */
export function linearTickets(opts: LinearOpts = {}): TicketService {
  return {
    idFromUrl: (url) => {
      let u: URL;
      try { u = new URL(url); } catch { return null; }
      if (u.protocol !== "https:" || u.hostname !== "linear.app") return null;
      return /^\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9_]*-[0-9]+)(?:\/|$)/.exec(u.pathname)?.[1]?.toUpperCase() ?? null;
    },
    keyProblem: () => { try { readKey(opts.keyFile ?? keyFile()); return null; } catch (e) { return (e as Error).message; } },
    states: (ids) => linear(opts).states(ids),
  };
}

// A ticket's state for a unit that waits on it. Linear's workflow state types: completed is done, canceled and
// duplicate will not be done, and every other one (triage, backlog, unstarted, started) is still open.
const STATE_FIELDS = "url state { type }";
type StateNode = { url: string | null; state: { type: string } | null } | null;
const statesBatch = (n: number) =>
  `query(${Array.from({ length: n }, (_, i) => `$i${i}: String!`).join(", ")}) { ${Array.from({ length: n }, (_, i) => `t${i}: issue(id: $i${i}) { ${STATE_FIELDS} }`).join(" ")} }`;
const STATE_ONE = `query($id: String!) { issue(id: $id) { ${STATE_FIELDS} } }`;
function fact(t: StateNode): TicketFact {
  if (!t) return { state: "missing", url: null };
  if (!t.state?.type) throw new Error("Linear answered a ticket without its state");
  const state: TicketState = t.state.type === "completed" ? "completed" : ["canceled", "duplicate"].includes(t.state.type) ? "cancelled" : "open";
  return { state, url: t.url ?? null };
}

// The event reads. Comments: the asked tickets in aliased batches of 20, each ticket's comments after the cursor
// 50 a page (a ticket with more is read on alone, page by page). Mentions: the viewer's issueMention and
// issueCommentMention notifications after the cursor, 50 a page, archived ones included (one the operator
// archived in Linear's inbox before the read is still a mention). Either past MAX_PAGES pages is a failed read.
// Team keys: every team the key's user can see, 50 a page, read once before the comment batches.
const BATCH = 20, COMMENTS = 50, NOTES = 50, TEAMS = 50;
const COMMENT_FIELDS = "id body url createdAt user { id name } externalUser { id } botActor { id }";
const TICKET_FIELDS = "identifier title url team { key }";
const comments = (since: string, after: string) =>
  `comments(first: ${COMMENTS}${after}, filter: { createdAt: { gt: ${JSON.stringify(since)} } }) { nodes { ${COMMENT_FIELDS} } pageInfo { hasNextPage endCursor } }`;
const commentsBatch = (n: number, since: string) =>
  `query(${Array.from({ length: n }, (_, i) => `$i${i}: String!`).join(", ")}) { ${Array.from({ length: n }, (_, i) =>
    `t${i}: issue(id: $i${i}) { ${TICKET_FIELDS} ${comments(since, "")} }`).join(" ")} }`;
const commentsOne = (since: string) => `query($id: String!, $after: String) { issue(id: $id) { ${TICKET_FIELDS} ${comments(since, ", after: $after")} } }`;
const MENTIONS = (since: string) => `query($after: String) { notifications(first: ${NOTES}, after: $after, includeArchived: true, filter: {
  type: { in: ["issueMention", "issueCommentMention"] }, createdAt: { gt: ${JSON.stringify(since)} } }) {
  nodes { id type createdAt ... on IssueNotification { actor { id name } botActor { id } comment { ${COMMENT_FIELDS} }
    issue { ${TICKET_FIELDS} description } } }
  pageInfo { hasNextPage endCursor } } }`;
const VIEWER_NAME = `query { viewer { id name } }`;
const TEAM_KEYS = `query($after: String) { teams(first: ${TEAMS}, after: $after) { nodes { key } pageInfo { hasNextPage endCursor } } }`;

type CommentNode = { id: string; body: string | null; url: string | null; createdAt: string; user: Who; externalUser: { id: string } | null; botActor: { id: string } | null };
type Conn<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type TicketNode = { identifier: string; title: string | null; url: string | null; team: { key: string } | null; comments: Conn<CommentNode> };
type NoteNode = { id: string; type: string; createdAt: string; actor?: Who; botActor?: { id: string } | null; comment?: CommentNode | null;
  issue?: { identifier: string; title: string | null; url: string | null; description: string | null; team: { key: string } | null } | null };

/** A GraphQL `errors` answer: its messages and codes, kept so a caller can tell "no such ticket" from a failure. */
class LinearError extends Error {
  constructor(readonly errors: { message?: string; extensions?: { code?: string; type?: string } }[]) {
    super(`Linear: ${errors.map((e) => e.message ?? "error").join("; ")}`);
  }
}
// A ticket Linear does not have, or the key's user cannot see: framings carry ticket-shaped tokens (APPROVE-409).
const NOT_FOUND = /not found|could not find|not accessible|no access|does not exist/i;
const notFound = (e: unknown): boolean => e instanceof LinearError && e.errors.length > 0
  && e.errors.every((x) => NOT_FOUND.test(String(x.message ?? "")) || ["ENTITY_NOT_FOUND", "NOT_FOUND", "FORBIDDEN"].includes(String(x.extensions?.code ?? "")));

const epoch = (iso: string | null | undefined): number | null => { const t = Date.parse(String(iso ?? "")); return Number.isFinite(t) ? Math.floor(t / 1000) : null; };
const who = (w: Who): Who => (w && typeof w.id === "string" ? { id: w.id, name: String(w.name ?? "") } : null);

function watched(n: Node): WatchedIssue {
  const history = (n.history?.nodes ?? []).map((h) => ({ at: epoch(h.createdAt), actor: who(h.actor), to: h.toAssignee?.id ?? null }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return { ticket: n.identifier, team: n.team?.key ?? "", title: n.title ?? "", url: n.url ?? "", description: n.description ?? "",
    priority: typeof n.priority === "number" ? n.priority : null, state: n.state?.name ?? null, stateType: n.state?.type ?? null,
    createdAt: epoch(n.createdAt), creator: who(n.creator), history, historyComplete: n.history?.pageInfo?.hasNextPage === false };
}

export function linear(opts: LinearOpts = {}): LinearTracker {
  const send = opts.fetch ?? ((url, init) => fetch(url, init));
  let complexity: number | null = null, calls = 0;
  async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const key = readKey(opts.keyFile ?? keyFile());
    calls++;
    let res: Response;
    try {
      res = await send(API, { method: "POST", headers: { "Content-Type": "application/json", Authorization: key },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) { throw new Error(`Linear did not answer: ${(e as Error).message}`); }
    const c = Number(res.headers?.get?.("x-complexity") ?? NaN);
    if (Number.isFinite(c)) complexity = Math.max(complexity ?? 0, c);
    let body: { data?: T; errors?: { message?: string }[] } = {};
    try { body = await res.json() as typeof body; } catch { /* not JSON: the status says it */ }
    if (body.errors?.length) throw new LinearError(body.errors);
    if (!res.ok || !body.data) throw new Error(`Linear answered HTTP ${res.status}`);
    return body.data;
  }
  async function issue(ticket: string): Promise<Issue> {
    const got = (await gql<{ issue: Issue | null }>(ISSUE, { id: ticket })).issue;
    if (!got) throw new Error(`Linear has no issue ${ticket}`);
    return got;
  }
  async function userId(assignee: string | null): Promise<string> {
    if (!assignee) return (await gql<{ viewer: { id: string } }>(VIEWER)).viewer.id;
    const nodes = (await gql<{ users: { nodes: { id: string }[] } }>(USERS, { v: assignee })).users.nodes;
    if (nodes.length !== 1) throw new Error(`tracker_assignee '${assignee}' matches ${nodes.length} Linear users, not one`);
    return nodes[0].id;
  }
  const run = async (f: () => Promise<string | undefined>): Promise<TrackerResult> => {
    try { const note = await f(); return note ? { ok: true, note } : { ok: true }; }
    catch (e) { return { ok: false, error: (e as Error).message.slice(0, 300) }; }
  };
  return {
    name: "linear",
    start: (ticket, assignee) => run(async () => {
      const i = await issue(ticket), who = await userId(assignee);
      const started = i.state?.type === "started" ? i.state.id
        : [...(i.team?.states.nodes ?? [])].sort((a, b) => a.position - b.position)[0]?.id;
      if (!started) throw new Error(`the team of ${ticket} has no started state`);
      if (i.assignee?.id === who && i.state?.id === started) return "already assigned and started";
      const done = (await gql<{ issueUpdate: { success: boolean } }>(UPDATE, { id: i.id, input: { assigneeId: who, stateId: started } })).issueUpdate;
      if (!done?.success) throw new Error(`Linear did not update ${ticket}`);
      return undefined;
    }),
    comment: (ticket, body) => run(async () => {
      const i = await issue(ticket);
      const done = (await gql<{ commentCreate: { success: boolean } }>(COMMENT, { input: { issueId: i.id, body } })).commentCreate;
      if (!done?.success) throw new Error(`Linear did not take the comment on ${ticket}`);
      return undefined;
    }),
    assigned: async (teams) => {
      try {
        complexity = null;
        return { ok: true, ...await assignedHalf(teams), complexity };
      } catch (e) { return { ok: false, error: (e as Error).message.slice(0, 300) }; }
    },
    read: async (args) => {
      try {
        complexity = null; calls = 0;
        return { ok: true, ...await readAll(args), calls, complexity };
      } catch (e) { return { ok: false, error: (e as Error).message.slice(0, 300) }; }
    },
    states: async (ids) => {
      try {
        const tickets: Record<string, TicketFact> = {};
        for (let i = 0; i < ids.length; i += BATCH) Object.assign(tickets, await stateBatch(ids.slice(i, i + BATCH)));
        return { ok: true, tickets };
      } catch (e) { return { ok: false, error: (e as Error).message.slice(0, 300) }; }
    },
  };

  // One batch of tickets' states. As in commentBatch, a batch Linear refuses is read again one ticket at a time; a
  // ticket it answers as not found or not accessible is missing, and any other failure fails the read.
  async function stateBatch(ids: string[]): Promise<Record<string, TicketFact>> {
    const out: Record<string, TicketFact> = {};
    try {
      const data = await gql<Record<string, StateNode>>(statesBatch(ids.length), Object.fromEntries(ids.map((id, i) => [`i${i}`, id])));
      ids.forEach((id, i) => { out[id] = fact(data[`t${i}`] ?? null); });
    } catch (e) {
      if (!(e instanceof LinearError)) throw e;
      for (const id of ids) {
        try { out[id] = fact((await gql<{ issue: StateNode }>(STATE_ONE, { id })).issue); }
        catch (one) { if (!notFound(one)) throw one; out[id] = fact(null); }
      }
    }
    return out;
  }

  // The open tickets assigned to the viewer in `teams`, every page to the end.
  async function assignedHalf(teams: string[]): Promise<{ viewer: { id: string; name: string }; issues: WatchedIssue[]; pages: number }> {
    const issues: WatchedIssue[] = [];
    let after: string | null = null, viewer = { id: "", name: "" }, pages = 0;
    for (;;) {
      if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES * PAGE} open tickets are assigned to you in ${teams.join(",")}`);
      const v: Page["viewer"] | undefined = (await gql<Page>(ASSIGNED, { teams, after })).viewer;
      if (!v?.id || !v.assignedIssues) throw new Error("Linear answered without the viewer's tickets");
      pages++;
      viewer = { id: v.id, name: String(v.name ?? "") };
      issues.push(...v.assignedIssues.nodes.map(watched));
      const info: Page["viewer"]["assignedIssues"]["pageInfo"] | undefined = v.assignedIssues.pageInfo;
      if (!info?.hasNextPage) break;
      if (!info.endCursor) throw new Error("Linear said there is a next page but gave no cursor");
      after = info.endCursor;
    }
    return { viewer, issues, pages };
  }

  // The source read: each half `want` asks for, throwing on the first that cannot be completed.
  async function readAll({ scope, tickets, since, want }: ReadArgs): Promise<Omit<Extract<ReadResult, { ok: true }>, "ok" | "calls" | "complexity">> {
    const teams = [...new Set(scope.map((t) => t.trim().toUpperCase()).filter(Boolean))];
    const ids = want.has("comments") ? [...new Set(tickets.map((t) => t.trim().toUpperCase()).filter(Boolean))] : [];
    let viewer: { id: string; name: string } | null = null, assigned: AssignedTicket[] | undefined;
    if (want.has("assigned")) {
      if (teams.length) { const a = await assignedHalf(teams); viewer = a.viewer; assigned = a.issues; } else assigned = [];
    }
    if (!ids.length && !want.has("mentions")) return { viewer, ...(assigned ? { assigned } : {}), events: [] };
    if (!viewer) {
      const v = (await gql<{ viewer: { id: string; name: string } | null }>(VIEWER_NAME)).viewer;
      if (!v?.id) throw new Error("Linear answered without the viewer");
      viewer = { id: v.id, name: String(v.name ?? "") };
    }
    const iso = new Date(since * 1000).toISOString(), byId = new Map<string, TicketEvent>();
    const keep = (e: TicketEvent | null) => { if (e && e.at > since) byId.set(e.id, e); };
    // A ticket-shaped token whose prefix is no team's key (APPROVE-409 in a framing) never reaches a batch: one
    // such id fails the whole batch and turns it into one call per ticket.
    const known = ids.length ? await teamKeys() : new Set<string>();
    const real = ids.filter((id) => id.includes("-") && known.has(id.slice(0, id.lastIndexOf("-"))));
    for (let i = 0; i < real.length; i += BATCH) {
      for (const t of await commentBatch(real.slice(i, i + BATCH), iso)) for (const c of t.comments) keep(commentEvent(t.ticket, c, viewer.id, "comment"));
    }
    if (want.has("mentions")) for (const n of await mentionNotes(iso)) keep(mentionEvent(n, viewer.id));
    const events = [...byId.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    return { viewer, ...(assigned ? { assigned } : {}), events };
  }

  // The keys of every team the key's user can see, every page to the end.
  async function teamKeys(): Promise<Set<string>> {
    const out = new Set<string>();
    let after: string | null = null;
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES * TEAMS} teams`);
      const t: Conn<{ key: string }> | undefined = (await gql<{ teams: Conn<{ key: string }> }>(TEAM_KEYS, { after })).teams;
      if (!t?.nodes) throw new Error("Linear answered without the teams");
      for (const n of t.nodes) if (n?.key) out.add(String(n.key).toUpperCase());
      if (!t.pageInfo?.hasNextPage) return out;
      if (!t.pageInfo.endCursor) throw new Error("Linear said there is a next page but gave no cursor");
      after = t.pageInfo.endCursor;
    }
  }

  // One batch of tickets' comments. A batch Linear refuses (a ticket it does not know fails the whole query) is
  // read again one ticket at a time, and a ticket it answers as not found or not accessible has no comments.
  async function commentBatch(ids: string[], iso: string): Promise<{ ticket: TicketNode; comments: CommentNode[] }[]> {
    let data: Record<string, TicketNode | null>;
    try {
      data = await gql<Record<string, TicketNode | null>>(commentsBatch(ids.length, iso), Object.fromEntries(ids.map((id, i) => [`i${i}`, id])));
    } catch (e) {
      if (!(e instanceof LinearError)) throw e;
      const out: { ticket: TicketNode; comments: CommentNode[] }[] = [];
      for (const id of ids) {
        try { const t = await commentPages(id, iso, null, []); if (t) out.push(t); } catch (one) { if (!notFound(one)) throw one; }
      }
      return out;
    }
    const out: { ticket: TicketNode; comments: CommentNode[] }[] = [];
    for (let i = 0; i < ids.length; i++) {
      const t = data[`t${i}`];
      if (!t) continue;
      const nodes = [...(t.comments?.nodes ?? [])];
      if (t.comments?.pageInfo?.hasNextPage) {
        if (!t.comments.pageInfo.endCursor) throw new Error("Linear said there is a next page but gave no cursor");
        const rest = await commentPages(ids[i], iso, t.comments.pageInfo.endCursor, nodes);
        if (rest) out.push(rest);
        continue;
      }
      out.push({ ticket: t, comments: nodes });
    }
    return out;
  }

  // One ticket's comments, page by page from `after`, added to `got`; null when Linear has no such ticket.
  async function commentPages(id: string, iso: string, after: string | null, got: CommentNode[]): Promise<{ ticket: TicketNode; comments: CommentNode[] } | null> {
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES * COMMENTS} new comments on ${id}`);
      const t = (await gql<{ issue: TicketNode | null }>(commentsOne(iso), { id, after })).issue;
      if (!t) return null;
      got.push(...(t.comments?.nodes ?? []));
      const info = t.comments?.pageInfo;
      if (!info?.hasNextPage) return { ticket: t, comments: got };
      if (!info.endCursor) throw new Error("Linear said there is a next page but gave no cursor");
      after = info.endCursor;
    }
  }

  // The viewer's mention notifications after the cursor, every page to the end.
  async function mentionNotes(iso: string): Promise<NoteNode[]> {
    const out: NoteNode[] = [];
    let after: string | null = null;
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES * NOTES} new mentions`);
      const n: Conn<NoteNode> | undefined = (await gql<{ notifications: Conn<NoteNode> }>(MENTIONS(iso), { after })).notifications;
      if (!n?.nodes) throw new Error("Linear answered without the notifications");
      out.push(...n.nodes);
      if (!n.pageInfo?.hasNextPage) return out;
      if (!n.pageInfo.endCursor) throw new Error("Linear said there is a next page but gave no cursor");
      after = n.pageInfo.endCursor;
    }
  }
}

// A comment as an event, or null for one the watch leaves out: the viewer's own (and so the loop's tracker
// comments, which post as the key's user), a bot's, an external user's (Slack-synced people), or one with no author.
function commentEvent(t: TicketNode | NonNullable<NoteNode["issue"]>, c: CommentNode, viewer: string, kind: TicketEvent["kind"]): TicketEvent | null {
  if (c.botActor || c.externalUser || !c.user?.id || c.user.id === viewer) return null;
  const at = epoch(c.createdAt);
  if (at === null || !c.id) return null;
  return { source: "linear", id: c.id, ticket: t.identifier, team: t.team?.key ?? "", title: t.title ?? "", url: c.url ?? t.url ?? "",
    kind, author: String(c.user.name ?? ""), at, body: c.body ?? "" };
}

// A mention notification as an event: a mention in a comment is that comment (its id, so a comment read of the
// same ticket gives the same row, and a comment row already stored is not sent twice), at the later of the
// comment's and the notification's time, so a mention added by editing an older comment passes the cursor; one in
// a description is the notification, with the description as its text.
// A bot's or an external user's mention (no workspace actor) is left out, and so is the viewer's own.
function mentionEvent(n: NoteNode, viewer: string): TicketEvent | null {
  if (!n.issue?.identifier || n.botActor) return null;
  if (n.comment) {
    const e = commentEvent(n.issue, n.comment, viewer, "mention"), noted = epoch(n.createdAt);
    return e && noted !== null && noted > e.at ? { ...e, at: noted } : e;
  }
  if (n.type !== "issueMention" || !n.actor?.id || n.actor.id === viewer) return null;
  const at = epoch(n.createdAt);
  if (at === null || !n.id) return null;
  return { source: "linear", id: n.id, ticket: n.issue.identifier, team: n.issue.team?.key ?? "", title: n.issue.title ?? "",
    url: n.issue.url ?? "", kind: "mention", author: String(n.actor.name ?? ""), at, body: n.issue.description ?? "" };
}
