// tracker/source.ts — the ticket source seam (watch-ticket-mentions U2): the loop's ticket watch reads every issue
// system through one small interface, the way tracker.ts picks the adapter the loop writes through. A provider name
// from `ticket_watch` (`linear`; a later `github`) picks the implementation; adding a system is one adapter file.
//   read({ scope, tickets, since, want })
//     assigned  the complete list of open tickets assigned to the key's user in `scope` (only when `want` has it)
//     events    comments on `tickets` and the viewer's mentions, newer than `since`, in one generic shape
// A read never throws and is all or nothing: every half it asked for is complete, or it is an error and the
// caller changes no row. The adapter, not the caller, leaves out the viewer's own comments and those of bots and
// external users. Nothing in the loop calls the seam yet (U3's observer will).
import { linear, linearTickets, type LinearOpts } from "./linear.ts";
import type { Store } from "../loop/core/store.ts";
import { limit } from "../loop/settings/limits.ts";

/** What a project's `ticket_watch_events` can ask for. */
export type WatchEvent = "assigned" | "comments" | "mentions";

export type Who = { id: string; name: string } | null;
/** One open ticket assigned to the viewer; times are epoch seconds, `history` newest first. */
export type AssignedTicket = { ticket: string; team: string; title: string; url: string; description: string; priority: number | null;
  state: string | null; stateType: string | null; createdAt: number | null; creator: Who;
  history: { at: number | null; actor: Who; to: string | null }[]; historyComplete: boolean };

/** A comment on a ticket, or a mention of the viewer. `id` is the comment's id (the same whether it came as a
 *  comment or as a mention; the mention wins the kind), or the notification's for a mention in a description.
 *  `at` is epoch seconds; `body` is the source's text, uncut. */
export type TicketEvent = { source: string; id: string; ticket: string; team: string; title: string; url: string;
  kind: "comment" | "mention"; author: string; at: number; body: string };

export type ReadArgs = {
  scope: string[];                  // the provider's scope: Linear team keys
  tickets: string[];                // the tickets whose comments to read
  since: number;                    // epoch seconds: only events after it
  want: ReadonlySet<WatchEvent>;
};
/** `viewer` is the key's user; `complexity` the largest query cost one call reported, when the source says. */
export type ReadResult = { ok: true; viewer: { id: string; name: string } | null; assigned?: AssignedTicket[]; events: TicketEvent[];
  calls: number; complexity: number | null } | { ok: false; error: string };

export type TicketSource = { name: string; read(args: ReadArgs): Promise<ReadResult> };

export const PROVIDERS = ["linear"] as const;

/** The source for a provider name, or null for one no adapter serves. A test hands its own fetch and key file. */
export function sourceFor(provider: string, opts: LinearOpts = {}): TicketSource | null {
  return provider === "linear" ? linear(opts) : null;
}

// What a unit that waits on a ticket needs from a service (loop/squad/ext-ref.ts, loop/observers/ticket-deps.ts). The
// service's states, URLs and key stay in its adapter; the loop only ever sees the four states below.
export type TicketState = "open" | "completed" | "cancelled" | "missing";
export type TicketFact = { state: TicketState; url: string | null };
/** One fact per asked id, or an error: a read is all or nothing. */
export type StatesRead = { ok: true; tickets: Record<string, TicketFact> } | { ok: false; error: string };
export type TicketService = {
  /** The ticket a URL of this service names, or null when the URL is not its. */
  idFromUrl(url: string): string | null;
  /** Why this host cannot read the service at all (no key), or null. Makes no call. */
  keyProblem(): string | null;
  /** How these tickets stand now. Only reads, never throws. */
  states(ids: string[]): Promise<StatesRead>;
};

/** Every service a unit can wait on a ticket of, by name. Another service is one adapter and its line here. */
export const TICKET_SERVICES: Record<string, (opts?: LinearOpts) => TicketService> = { linear: linearTickets };
export const ticketService = (name: string): TicketService | null => (Object.hasOwn(TICKET_SERVICES, name) ? TICKET_SERVICES[name]() : null);

/** The service a bare `ABC-12` means: the project's `tracker`, or Linear when that names none. */
export function defaultTicketService(store: Store | null, project: string | null): string {
  const t = store && project ? limit(store, project, "tracker") : null;
  return t && Object.hasOwn(TICKET_SERVICES, t) ? t : "linear";
}
