// tracker/linear.ts — the Linear implementation of tracker.ts's interface (linear-tracker U4), over Linear's
// GraphQL API. The API key is read on each call from a host file outside the repo and loop.db:
// $DS_LINEAR_KEY_FILE, else ${XDG_CONFIG_HOME:-~/.config}/dev-studio/linear-key, mode 0600 (a file others can
// read is refused). The key is sent only as the Authorization header and never logged or returned in an error.
// Besides the tracker calls, assigned(teams) reads the open tickets assigned to the key's user in those teams
// for the Linear watch (bin/loop/observers/linear-watch.ts, linear-watch U1), page by page to the end.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
export const PAGE = 50, HISTORY = 20, MAX_PAGES = 20;
export const ASSIGNED = `query($teams: [String!], $after: String) { viewer { id name
  assignedIssues(first: ${PAGE}, after: $after, filter: { team: { key: { in: $teams } }, state: { type: { nin: ["completed", "canceled"] } } }) {
    nodes { identifier title url description priority createdAt state { name type } team { key } creator { id name }
      history(first: ${HISTORY}) { nodes { createdAt actor { id name } toAssignee { id } } pageInfo { hasNextPage } } }
    pageInfo { hasNextPage endCursor } } } }`;

type Who = { id: string; name: string } | null;
type Node = { identifier: string; title: string; url: string; description: string | null; priority: number | null; createdAt: string;
  state: { name: string; type: string } | null; team: { key: string } | null; creator: Who;
  history: { nodes: { createdAt: string; actor: Who; toAssignee: { id: string } | null }[]; pageInfo: { hasNextPage: boolean } } | null };
type Page = { viewer: { id: string; name: string; assignedIssues: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } };

/** One ticket of the watch read; times are epoch seconds, `history` newest first. */
export type WatchedIssue = { ticket: string; team: string; title: string; url: string; description: string; priority: number | null;
  state: string | null; stateType: string | null; createdAt: number | null; creator: Who;
  history: { at: number | null; actor: Who; to: string | null }[]; historyComplete: boolean };
/** The whole answer, or an error: a read that did not reach the last page is an error. `complexity`: the
 *  largest query complexity Linear reported for one page (its x-complexity header), when it did. */
export type AssignedRead = { ok: true; viewer: { id: string; name: string }; issues: WatchedIssue[]; pages: number; complexity: number | null }
  | { ok: false; error: string };
export type LinearTracker = Tracker & { assigned(teams: string[]): Promise<AssignedRead> };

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
  let complexity: number | null = null;
  async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const key = readKey(opts.keyFile ?? keyFile());
    let res: Response;
    try {
      res = await send(API, { method: "POST", headers: { "Content-Type": "application/json", Authorization: key },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) { throw new Error(`Linear did not answer: ${(e as Error).message}`); }
    const c = Number(res.headers?.get?.("x-complexity") ?? NaN);
    if (Number.isFinite(c)) complexity = Math.max(complexity ?? 0, c);
    let body: { data?: T; errors?: { message?: string }[] } = {};
    try { body = await res.json() as typeof body; } catch { /* not JSON: the status says it */ }
    if (body.errors?.length) throw new Error(`Linear: ${body.errors.map((e) => e.message ?? "error").join("; ")}`);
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
        const issues: WatchedIssue[] = [];
        let after: string | null = null, viewer = { id: "", name: "" }, pages = 0;
        for (;;) {
          if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES * PAGE} open tickets are assigned to you in ${teams.join(",")}`);
          const v: Page["viewer"] | undefined = (await gql<Page>(ASSIGNED, { teams, after })).viewer;
          if (!v?.id || !v.assignedIssues) throw new Error("Linear answered without the viewer's tickets");
          pages++;
          viewer = { id: v.id, name: String(v.name ?? "") };
          issues.push(...v.assignedIssues.nodes.map(watched));
          const info: { hasNextPage: boolean; endCursor: string | null } | undefined = v.assignedIssues.pageInfo;
          if (!info?.hasNextPage) break;
          if (!info.endCursor) throw new Error("Linear said there is a next page but gave no cursor");
          after = info.endCursor;
        }
        return { ok: true, viewer, issues, pages, complexity };
      } catch (e) { return { ok: false, error: (e as Error).message.slice(0, 300) }; }
    },
  };
}
