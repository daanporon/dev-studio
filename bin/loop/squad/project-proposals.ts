// project-proposals.ts — a proposal that belongs to the project, not to a squad (squad-proposal-handoff U10): a
// `project_proposals` row (migration 0071). Its ref is {topic: "", id}. Its source (`from`) is an MCP client, which has
// no squad doc (`mcp:<client>`), a role of a squad in another project (`squad:<project>/<topic>:<role>`, proposal-home U2),
// the loop's Linear watch (`linear`, linear-watch U2: squad/ticket-proposals.ts files and withdraws those), or the
// watched folders (`watch`: the Studio files those with `ds watched propose`, squad/watched-changes.ts).
//   fileProjectProposal(store, project, fields, from)   file one, or replace the source's open one with the same slug
//   proposalTarget(db, own, repo, named)                 the project a role's propose-squad belongs to, or null: its own squad
//   squadSource(from) · proposerName(from)               a squad source's parts · the source as the cards name it
//   proposerLabel(from)                                  the same, with " (MCP)" after a client (the text board, the brief)
//   openProjectProposals(db, project)                    the open ones
//   listedProjectProposals(db, project)                  the open ones with no pending dismiss (the board's cards, the brief)
//   clientProposals(db, project, from, since)            one client's: open ones, and those spawned or dismissed since (U11)
//   projectProposal(db, project, id)                     one by id
//   startProjectProposal(store, project, id, started)    the squad-start fulfiller's part: spawned as the started topic
//   dismissProjectProposal(store, project, id, why)      the proposal-dismiss fulfiller's part: dismissed with the why
//   withdrawProjectProposal(store, project, id, why)     an open one is taken back (migration 0075): only `linear` and `watch` ones
// Only the board's Start box starts one, where the operator reads the text: an MCP start with its ref is refused
// (bin/board/operator-writes.ts). Nothing here tells a Lead: the squad-start and proposal-dismiss fulfillers tell a
// squad source's Lead.
import type { Database } from "bun:sqlite";
import { now, type Store } from "../core/store.ts";
import { redact } from "../core/redact.ts";
import { openRemoval } from "./project-removal.ts";
import { briefError, proposalFieldError } from "./start-rules.ts";
import { repoKey } from "../../board/needs-rules.ts";

export type ProjectProposal = {
  project: string; id: string; from: string; slug: string | null; framing: string; type: string; start: string | null;
  autonomy: string; status: "proposed" | "spawned" | "dismissed" | "withdrawn"; spawned_as: string | null; why: string | null;
  created_at: number; updated_at: number;
};
export type ProposalInput = { framing: string; slug?: string; type?: string; start?: string; autonomy?: string };

export const PROJECT_PROPOSALS_OPEN_MAX = 10;
const MCP_FROM = /^mcp:[a-z0-9-]{1,40}$/;
// The Linear watch's source, and the name the cards give it. A client name is lower case, so no client is "Linear".
export const LINEAR_FROM = "linear";
export const LINEAR_NAME = "Linear";
// The watched folders' source and its name on the cards (watched folders U2); no client name holds a space.
export const WATCH_FROM = "watch";
export const WATCH_NAME = "Watched folders";
const OWN_NAMES: Record<string, string> = { [LINEAR_FROM]: LINEAR_NAME, [WATCH_FROM]: WATCH_NAME };
/** True for a name proposerName gives a source of dev-studio itself: the cards put no " (MCP)" after it. */
export const ownSourceName = (name: string) => Object.values(OWN_NAMES).includes(name);
const SQUAD_FROM = /^squad:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+):(lead|thinker(?:-[A-Za-z0-9._-]+)?)$/;
// Characters the operator could not see on the card: everything Unicode draws as nothing (tags, variation selectors,
// zero-width marks, the soft hyphen, Hangul fillers, the BOM) and the bidi controls. An emoji loses its U+FE0F.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;
const COLS = `project, id, "from", slug, framing, type, start, autonomy, status, spawned_as, why, created_at, updated_at`;
const ORDER = `ORDER BY CAST(substr(id, 2) AS INTEGER)`;

export function projectProposal(db: Database, project: string, id: string): ProjectProposal | null {
  return (db.query(`SELECT ${COLS} FROM project_proposals WHERE project = ? AND id = ?`).get(project, id) as ProjectProposal | null) ?? null;
}
export function openProjectProposals(db: Database, project: string): ProjectProposal[] {
  return db.query(`SELECT ${COLS} FROM project_proposals WHERE project = ? AND status = 'proposed' ${ORDER}`).all(project) as ProjectProposal[];
}
export function listedProjectProposals(db: Database, project: string): ProjectProposal[] {
  const dismissing = db.query(`SELECT 1 FROM requests WHERE kind = 'proposal-dismiss' AND project = ? AND squad = '' AND done_at IS NULL
    AND json_extract(payload, '$.id') = ?`);
  return openProjectProposals(db, project).filter((p) => !dismissing.get(project, p.id));
}
export function squadSource(from: string): { project: string; topic: string; role: string } | null {
  const m = from.match(SQUAD_FROM);
  return m ? { project: m[1], topic: m[2], role: m[3] } : null;
}
// `<project>/<topic> <role>` for a squad, `Linear` or `Watched folders` for dev-studio's own sources, else the bare client name (no "/": a client
// name cannot hold one).
export function proposerName(from: string): string {
  const s = squadSource(from);
  return s ? `${s.project}/${s.topic} ${s.role}` : OWN_NAMES[from] ?? from.replace(/^mcp:/, "");
}
export function proposerLabel(from: string): string {
  return MCP_FROM.test(from) ? `${proposerName(from)} (MCP)` : proposerName(from);
}

// Where a squad role's proposal for `repo` belongs (`-` already resolved to the squad's repo). `named` (--project) says
// the project, and then `given` must be `-` or its home repo: a project-level proposal starts there. Without it, the
// project whose home repo equals the repo, unless the filing project's own does. null: the filing squad keeps it.
export function proposalTarget(db: Database, own: string, repo: string, named?: { project: string; given: string }):
  { project: string } | { error: string } | null {
  const projects = db.query("SELECT label, home_repo FROM projects ORDER BY label").all() as { label: string; home_repo: string | null }[];
  if (named) {
    const p = projects.find((x) => x.label === named.project);
    if (!p) return { error: `--project: no project ${named.project}` };
    if (named.given !== "-" && (repoKey(named.given) === "" || repoKey(named.given) !== repoKey(p.home_repo)))
      return { error: `--project ${p.label}: the repo must be '-' or ${p.label}'s home repo (${p.home_repo || "none recorded"}), not '${named.given}': a project-level proposal starts in the home repo` };
    return { project: p.label };
  }
  const key = repoKey(repo);
  if (key === "") return null;
  const homes = projects.filter((x) => repoKey(x.home_repo) === key).map((x) => x.label);
  if (homes.length === 0 || homes.includes(own)) return null;
  if (homes.length > 1) return { error: `${repo} is the home repo of ${homes.join(" and ")}: say which with --project <label>` };
  return { project: homes[0] };
}
export function clientProposals(db: Database, project: string, from: string, since: number): ProjectProposal[] {
  return db.query(`SELECT ${COLS} FROM project_proposals WHERE project = ? AND "from" = ? AND (status = 'proposed' OR updated_at >= ?) ${ORDER}`)
    .all(project, from, since) as ProjectProposal[];
}

// The briefing as it is stored: LF line ends, no invisible characters, redacted.
export function cleanFraming(text: string): string {
  return redact(text.replace(/\r\n?/g, "\n").replace(INVISIBLE, ""));
}

// A start or dismiss the board filed for it and the loop has not done yet (operator-writes.ts and board-server.ts
// refuse a second one; a replace waits too, so the text the operator acts on is the text they saw).
export function proposalPending(s: Store, project: string, id: string): string | null {
  const r = s.db.query(`SELECT kind FROM requests WHERE kind IN ('squad-start', 'proposal-dismiss') AND project = ? AND done_at IS NULL
    AND ((kind = 'squad-start' AND json_extract(payload, '$.proposal.topic') = '' AND json_extract(payload, '$.proposal.id') = ?)
      OR (kind = 'proposal-dismiss' AND squad = '' AND json_extract(payload, '$.id') = ?)) LIMIT 1`).get(project, id, id) as { kind: string } | null;
  return r ? (r.kind === "squad-start" ? "being started" : "being dismissed") : null;
}

export function fileProjectProposal(store: Store, project: string, fields: ProposalInput, from: string):
  { error: string } | { id: string; status: "proposed"; replaced: boolean } {
  if (!MCP_FROM.test(from) && !SQUAD_FROM.test(from) && !Object.hasOwn(OWN_NAMES, from))
    return { error: `a project-level proposal is filed by an MCP client (mcp:<client>) or a squad role (squad:<project>/<topic>:<role>), not '${from}'` };
  if (typeof fields?.framing !== "string") return { error: "say what the squad should do: the text is empty" };
  const framing = cleanFraming(fields.framing);
  const badBrief = briefError(framing);
  if (badBrief) return { error: badBrief };
  const opt = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v));
  const f = { slug: opt(fields.slug), type: opt(fields.type), start: opt(fields.start), autonomy: opt(fields.autonomy) };
  const refused = proposalFieldError(f, { autonomies: ["checkpoints"] });
  if (refused) return { error: refused };
  return store.tx(() => {
    if (!store.db.query("SELECT 1 FROM projects WHERE label = ?").get(project)) return { error: `no project ${project}` };
    const removing = openRemoval(store, project);
    if (removing !== null) return { error: `'${project}' is being removed (request ${removing})` };
    // The board's Start refuses such a slug (bin/board/operator-writes.ts), so the client hears it now, in those words.
    if (f.slug !== undefined && store.db.query("SELECT 1 FROM squads WHERE project = ? AND topic = ?").get(project, f.slug))
      return { error: `squad ${f.slug} already exists in ${project}; pick another name, or leave it blank` };
    const at = now();
    const row = [f.slug ?? null, framing, f.type ?? "feature", f.start ?? null, f.autonomy ?? "checkpoints"];
    const same = f.slug === undefined ? null : store.db.query(`SELECT id FROM project_proposals WHERE project = ? AND "from" = ? AND slug = ? AND status = 'proposed'`)
      .get(project, from, f.slug) as { id: string } | null;
    if (same) {
      const busy = proposalPending(store, project, same.id);
      if (busy) return { error: `proposal ${same.id} is ${busy}: it cannot change now` };
      store.db.run(`UPDATE project_proposals SET slug = ?, framing = ?, type = ?, start = ?, autonomy = ?, updated_at = ? WHERE project = ? AND id = ?`,
        [...row, at, project, same.id]);
      return { id: same.id, status: "proposed" as const, replaced: true };
    }
    const open = store.db.query(`SELECT id FROM project_proposals WHERE project = ? AND "from" = ? AND status = 'proposed' ${ORDER}`).all(project, from) as { id: string }[];
    if (open.length >= PROJECT_PROPOSALS_OPEN_MAX)
      return { error: `at most ${PROJECT_PROPOSALS_OPEN_MAX} open proposals per ${squadSource(from) ? "squad role" : Object.hasOwn(OWN_NAMES, from) ? "source" : "client"} per project; ${open.map((r) => r.id).join(", ")} still wait on the operator` };
    const n = store.db.query(`SELECT COALESCE(MAX(CAST(substr(id, 2) AS INTEGER)), 0) + 1 AS n FROM project_proposals WHERE project = ?`).get(project) as { n: number };
    const id = `c${n.n}`;
    store.db.run(`INSERT INTO project_proposals (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', NULL, NULL, ?, ?)`, [project, id, from, ...row, at, at]);
    return { id, status: "proposed" as const, replaced: false };
  });
}

// Inside the squad-start fulfiller's transaction: refused when the proposal is gone or no longer open.
export function startProjectProposal(store: Store, project: string, id: string, started: string): { error: string } | { cards: string[] } {
  return store.tx(() => {
    const p = projectProposal(store.db, project, id);
    if (!p) return { error: `project ${project} has no proposal ${id}` };
    if (p.status !== "proposed") return { error: `proposal ${id} is already ${p.status}` };
    store.db.run(`UPDATE project_proposals SET status = 'spawned', spawned_as = ?, updated_at = ? WHERE project = ? AND id = ?`, [started, now(), project, id]);
    return { cards: [] };
  });
}

// Inside the proposal-dismiss fulfiller's transaction: `already` for a proposal dismissed before (a replay is done),
// an error for one gone or spawned.
export function dismissProjectProposal(store: Store, project: string, id: string, why: string): { error: string } | { dismissed: true } | { already: true } {
  return store.tx(() => {
    const p = projectProposal(store.db, project, id);
    if (!p) return { error: `project ${project} has no proposal ${id}` };
    if (p.status === "dismissed") return { already: true as const };
    if (p.status === "spawned") return { error: `proposal ${id} is already spawned as ${p.spawned_as ?? "a squad"}` };
    store.db.run(`UPDATE project_proposals SET status = 'dismissed', why = ?, updated_at = ? WHERE project = ? AND id = ?`, [redact(why), now(), project, id]);
    return { dismissed: true as const };
  });
}

// Takes back an open proposal whose reason went away (the Linear watch, squad/ticket-proposals.ts) or whose changes all
// moved to another one (squad/watched-changes.ts): its card leaves the board. Refused while the board's Start or Dismiss for it waits on the loop, and for one no longer open.
export function withdrawProjectProposal(store: Store, project: string, id: string, why: string): { error: string } | { withdrawn: true } {
  return store.tx(() => {
    const p = projectProposal(store.db, project, id);
    if (!p) return { error: `project ${project} has no proposal ${id}` };
    if (p.status !== "proposed") return { error: `proposal ${id} is already ${p.status}` };
    const busy = proposalPending(store, project, id);
    if (busy) return { error: `proposal ${id} is ${busy}` };
    store.db.run(`UPDATE project_proposals SET status = 'withdrawn', why = ?, updated_at = ? WHERE project = ? AND id = ?`, [redact(why), now(), project, id]);
    return { withdrawn: true as const };
  });
}
