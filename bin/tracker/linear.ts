// tracker/linear.ts — the Linear implementation of tracker.ts's interface (linear-tracker U4), over Linear's
// GraphQL API. The API key is read on each call from a host file outside the repo and loop.db:
// $DS_LINEAR_KEY_FILE, else ${XDG_CONFIG_HOME:-~/.config}/dev-studio/linear-key, mode 0600 (a file others can
// read is refused). The key is sent only as the Authorization header and never logged or returned in an error.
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

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Opts = { fetch?: Fetch; keyFile?: string };
type Issue = { id: string; identifier: string; assignee: { id: string } | null; state: { id: string; type: string } | null;
  team: { states: { nodes: { id: string; name: string; position: number }[] } } | null };

const ISSUE = `query($id: String!) { issue(id: $id) { id identifier assignee { id } state { id type }
  team { states(filter: { type: { eq: "started" } }) { nodes { id name position } } } } }`;
const USERS = `query($v: String!) { users(filter: { or: [{ email: { eq: $v } }, { displayName: { eq: $v } }, { name: { eq: $v } }] }) { nodes { id } } }`;
const VIEWER = `query { viewer { id } }`;
const UPDATE = `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`;
const COMMENT = `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`;

export function linear(opts: Opts = {}): Tracker {
  const send = opts.fetch ?? ((url, init) => fetch(url, init));
  async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const key = readKey(opts.keyFile ?? keyFile());
    let res: Response;
    try {
      res = await send(API, { method: "POST", headers: { "Content-Type": "application/json", Authorization: key },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) { throw new Error(`Linear did not answer: ${(e as Error).message}`); }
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
  };
}
