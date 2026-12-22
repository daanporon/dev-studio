// ext-ref.ts — what a unit can wait on outside its own squad (`ext_deps`): one parser and one "is it done".
//
//   <squad>/<slug>     another squad's unit in this project: done when that unit is, live or archived.
//   owner/repo#12      a GitHub PR (its URL is taken too): done when the PR is merged. A unit slug never holds
//                      a `#`, so the two cannot be mistaken for each other.
//
//   linear:ABC-12      a ticket, as `<service>:<id>`: done when the service's adapter (tracker/source.ts) read it as
//                      completed. A ticket's URL names its own service; a bare `ABC-12` means `service`, the
//                      project's (defaultTicketService). The loop's ticket-deps observer reads the states onto one
//                      host-wide `episodes` row per ticket.
//
//   main:owner/repo    that repo's default branch, while it is red: done when it is green (main-wait.ts). A bare `main` is
//                      the squad's own repo, which only a caller that knows it (squad-state) can fill in. The one ref
//                      that can come undone, so a met one is taken off the unit.
//
// Whatever was typed is stored as `text`, so a PR's URL and its short form are one ref. The loop's GitHub
// observer looks the PRs up (observers/github.ts targets()) and `observed_prs` holds the answer: a PR with no
// answer yet is "not read yet", which is neither done nor missing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row, Store } from "../core/store.ts";
import { mainRepo, mainStale, mainState } from "./main-wait.ts";
import { prRef } from "./running-hold.ts";
import { TICKET_SERVICES, ticketService, type TicketState } from "../../tracker/source.ts";

export type ExtRef = { kind: "unit"; squad: string; slug: string; text: string } | { kind: "pr"; ref: string; text: string }
  | { kind: "ticket"; service: string; id: string; text: string } | { kind: "main"; repo: string; text: string };
export type PrState = "merged" | "open" | "closed" | "missing" | "not read yet";
export type TicketStatus = TicketState | "not read yet";
export const EXT_REF_FORMS = "<squad>/<slug>, a GitHub PR as <owner>/<repo>#<n> or its URL, a ticket as <ID> (like ABC-12) or its URL, or main (this squad's repo while its default branch is red) or main:<owner>/<repo>";
/** Said of a bare `main` when the squad's GitHub repo is not known. */
export const NO_REPO = "the loop does not know this squad's GitHub repo yet, so name it: main:<owner>/<repo>";

const ticket = (service: string, id: string): ExtRef => ({ kind: "ticket", service, id, text: `${service}:${id}` });
function ticketRef(s: string, service: string): ExtRef | null {
  if (/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(s)) return ticket(service, s);
  const stored = /^([a-z][a-z0-9_-]*):([^/\s:#,]+)$/.exec(s);
  if (stored) return Object.hasOwn(TICKET_SERVICES, stored[1]) ? ticket(stored[1], stored[2]) : null;
  if (!/^https?:\/\//.test(s)) return null;
  for (const name of Object.keys(TICKET_SERVICES)) {
    const id = ticketService(name)?.idFromUrl(s);
    if (id) return ticket(name, id);
  }
  return null;
}

/** The ref a person typed or a unit stores, or null when it is none of the above. `service`: whose ticket a bare id is;
 *  `repo`: the `<owner>/<repo>` a bare `main` means. */
export function parseExtRef(v: string, service = "linear", repo = ""): ExtRef | null {
  const s = v.trim(), pr = prRef(s);
  if (pr) return { kind: "pr", ref: pr, text: pr };
  const main = mainRepo(s === "main" && repo ? `main:${repo}` : s);
  if (main) return { kind: "main", repo: main, text: `main:${main}` };
  const t = ticketRef(s, service);
  if (t) return t;
  const parts = s.split("/");
  if (s.includes("#") || s.includes(":") || parts.length !== 2 || parts.some((p) => p === "" || p.startsWith("."))) return null;
  return { kind: "unit", squad: parts[0], slug: parts[1], text: s };
}

/** The GitHub page of a PR ref (`owner/repo#12`). */
export const prRefUrl = (ref: string): string => `https://github.com/${ref.replace("#", "/pull/")}`;

/** How a PR stands, from its `observed_prs` row (null: the loop has not read it). */
export function prState(row: Row | null | undefined): PrState {
  if (!row) return "not read yet";
  if (row.state === "MERGED") return "merged";
  if (row.detail === "missing") return "missing";
  return row.state === "CLOSED" ? "closed" : row.state === "OPEN" ? "open" : "not read yet";
}
export const prRefState = (store: Store, project: string, ref: string): PrState => prState(store.get("observed_prs", { project, ref }));

/** The kind of the `episodes` row (project '', subject the ref) that holds how a ticket stands. */
export const TICKET_KIND = "ticket-state";
/** Failed reads in a row after which a ticket's wait gets a card. */
export const TICKET_FAILS_TO_CARD = 3;
/** What the loop knows of a ticket: the last state read (kept through failed reads), and why it cannot read it now. */
export type TicketInfo = { state: TicketState | null; url: string | null; fails: number; error: string | null; noKey: boolean };
export function ticketInfo(row: Row | null | undefined): TicketInfo {
  let r: Partial<TicketInfo> = {};
  try { r = JSON.parse(String(row?.result ?? "{}")) ?? {}; } catch { /* a torn row: not read yet */ }
  return { state: r.state ?? null, url: r.url ?? null, fails: Number(row?.count ?? 0), error: r.error ?? null, noKey: r.noKey === true };
}
export const ticketRow = (store: Store, ref: string): Row | null => store.get("episodes", { project: "", subject: ref, kind: TICKET_KIND });
export const ticketStatus = (store: Store, ref: string): TicketStatus => ticketInfo(ticketRow(store, ref)).state ?? "not read yet";
/** A ticket whose first answer may still be on its way: nothing read, and nothing wrong enough to say so. */
export function ticketPending(store: Store, ref: string): boolean {
  const i = ticketInfo(ticketRow(store, ref));
  return i.state === null && !i.noKey && i.fails < TICKET_FAILS_TO_CARD;
}

/** Whether a status (a PrState, a TicketStatus, a MainState, or a unit's: `closed-done` is done in a closed squad) ends the wait. */
export const extStatusDone = (status: string): boolean => status === "done" || status === "closed-done" || status === "merged" || status === "completed" || status === "green";

// The archived squads' done units (squad-state.sh ext_status reads the same files).
function archivedDone(root: string, project: string, squad: string, slug: string): boolean {
  const dir = join(root, project, "archive");
  if (!existsSync(dir)) return false;
  for (const f of readdirSync(dir)) {
    if (!f.startsWith(`${squad}-`) || !f.endsWith(".json")) continue;
    try {
      const a = JSON.parse(readFileSync(join(dir, f), "utf8")) as { topic?: string; units?: { slug?: string; status?: string }[] };
      const mine = (a.topic ?? "") === squad || (!a.topic && /^\d{8}-\d{6}\.json$/.test(f.slice(squad.length + 1)));
      if (mine && (a.units ?? []).some((u) => u.slug === slug && u.status === "done")) return true;
    } catch { /* a torn archive counts for nothing */ }
  }
  return false;
}

/** Whether a stored ref is done; one that does not parse never is. `since`: when a wait on a main began (mainSince). */
export function extDone(store: Store, project: string, text: string, since = 0): boolean {
  const r = parseExtRef(text);
  if (!r) return false;
  if (r.kind === "pr") return prRefState(store, project, r.ref) === "merged";
  if (r.kind === "ticket") return ticketStatus(store, r.text) === "completed";
  if (r.kind === "main") return mainState(store, r.repo, since) === "green";
  return store.get("units", { project, squad: r.squad, slug: r.slug })?.status === "done" || archivedDone(store.root, project, r.squad, r.slug);
}

/** Why a ref will not get done by itself: nothing has it, its PR was closed without merging, its ticket was
 *  cancelled, or the loop cannot read its ticket or its main. Null: it still can. `since` as in extDone. */
export function extProblem(store: Store, project: string, text: string, now = 0, since = 0): "missing" | "closed" | "cancelled" | "no key" | "unreadable" | null {
  const r = parseExtRef(text);
  if (!r) return "missing";
  if (r.kind === "pr") { const st = prRefState(store, project, r.ref); return st === "missing" || st === "closed" ? st : null; }
  if (r.kind === "ticket") {
    const i = ticketInfo(ticketRow(store, r.text));
    if (i.state === "completed") return null;
    if (i.noKey) return "no key";
    if (i.fails >= TICKET_FAILS_TO_CARD) return "unreadable";
    return i.state === "missing" || i.state === "cancelled" ? i.state : null;
  }
  if (r.kind === "main") return mainStale(store, r.repo, since, now) ? "unreadable" : null;
  return store.get("units", { project, squad: r.squad, slug: r.slug }) || archivedDone(store.root, project, r.squad, r.slug) ? null : "missing";
}
