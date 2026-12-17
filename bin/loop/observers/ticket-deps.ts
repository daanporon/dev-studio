// ticket-deps.ts — reads how the tickets stand that open units wait on (`ext_deps` as `<service>:<id>`,
// squad/ext-ref.ts), through each service's adapter (tracker/source.ts). It only reads, and it needs neither the
// project's `tracker` nor its `ticket_watch`.
//
// Host scope, one `episodes` row per ticket (project '', subject the ref, kind `ticket-state`): `result` holds the
// state and link, `count` the failed reads in a row, `next_at` when the ticket is due again, so all of it survives a
// loop restart. A ticket with no row is read on the next tick; when one of a service's tickets is due, all of them
// are read in one call, DS_LOOP_TICKET_S (600) seconds apart. A completed ticket is never read again (a reopened one
// changes nothing), and with no open unit waiting on a ticket nothing is read and no key file is opened. A failed
// read keeps the state that was read last. A slow answer is applied on the tick it lands (as in ticket-watch.ts).
import type { Observer, TickCtx } from "../core/plugins.ts";
import type { Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { parseExtRef, TICKET_KIND, ticketInfo, ticketRow, type TicketInfo } from "../squad/ext-ref.ts";
import { ticketService, type StatesRead, type TicketService } from "../../tracker/source.ts";

const interval = () => envInt("DS_LOOP_TICKET_S", 600);

/** The tickets to read now, as service -> ref -> id: the unfinished ones of each service that has one due. */
export function dueTickets(store: Store, now: number): Map<string, Map<string, string>> {
  const rows = store.db.query(`SELECT u.ext_deps FROM units u JOIN squads s ON s.project = u.project AND s.topic = u.squad
    WHERE COALESCE(s.status, '') != 'closed' AND u.status IN ('planned', 'dispatched') AND u.ext_deps LIKE '%:%'`).all() as { ext_deps: string }[];
  const all = new Map<string, Map<string, string>>(), due = new Set<string>();
  for (const u of rows) {
    let refs: unknown = [];
    try { refs = JSON.parse(u.ext_deps); } catch { continue; }
    for (const text of Array.isArray(refs) ? refs : []) {
      const x = parseExtRef(String(text));
      if (x?.kind !== "ticket") continue;
      const row = ticketRow(store, x.text);
      if (ticketInfo(row).state === "completed") continue;
      if (!all.has(x.service)) all.set(x.service, new Map());
      all.get(x.service)!.set(x.text, x.id);
      if (!row || Number(row.next_at ?? 0) <= now) due.add(x.service);
    }
  }
  return new Map([...all].filter(([service]) => due.has(service)));
}

function save(store: Store, ref: string, at: number, change: (was: TicketInfo) => TicketInfo): void {
  const { fails, ...result } = change(ticketInfo(ticketRow(store, ref)));
  store.upsert("episodes", { project: "", subject: ref, kind: TICKET_KIND },
    { count: fails, result: JSON.stringify(result), next_at: at + interval(), source: "loop", observed_at: at });
}

type Opts = { service?: (name: string) => TicketService | null; budgetMs?: number };

export function ticketDepsObserver(opts: Opts = {}): Observer {
  const budget = opts.budgetMs ?? 1500;
  const service = opts.service ?? ticketService;
  type Read = { refs: Map<string, string>; noKey?: boolean; read?: StatesRead };
  type Flight = { reads: Read[]; done: boolean };
  let flight = null as Flight | null;

  const settle = (store: Store, at: number) => {
    const f = flight!;
    flight = null;
    for (const r of f.reads) {
      const read: StatesRead = r.read ?? { ok: false, error: "the ticket read ended without an answer" };
      for (const [ref, id] of r.refs) {
        const fact = read.ok ? read.tickets[id] : undefined;
        save(store, ref, at, (was) => (fact ? { state: fact.state, url: fact.url ?? was.url, fails: 0, error: null, noKey: false }
          : { ...was, fails: r.noKey ? 0 : was.fails + 1, error: read.ok ? `the read gave no answer for ${id}` : read.error, noKey: !!r.noKey }));
      }
    }
  };

  return {
    name: "ticket-deps",
    scope: "host",
    async run(ctx: TickCtx) {
      const { store, now } = ctx;
      if (flight && !flight.done) return;
      if (flight) return settle(store, now);
      const due = dueTickets(store, now);
      if (!due.size) return;
      const f: Flight = { reads: [], done: false };
      flight = f;
      const p = Promise.all([...due].map(async ([name, refs]) => {
        const r: Read = { refs };
        f.reads.push(r);
        const svc = service(name);
        if (!svc) { r.read = { ok: false, error: `no ticket service named '${name}'` }; return; }
        const problem = svc.keyProblem();
        if (problem) { r.noKey = true; r.read = { ok: false, error: problem }; return; }
        try { r.read = await svc.states([...new Set(refs.values())]); }
        catch (e) { r.read = { ok: false, error: String((e as Error)?.message ?? e) }; }
      })).finally(() => { f.done = true; });
      await Promise.race([p, Bun.sleep(budget)]);
      if (f.done) settle(store, now);
    },
  };
}

export default ticketDepsObserver();
