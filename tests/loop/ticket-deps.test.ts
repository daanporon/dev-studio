// ticket-deps.test.ts — a unit that waits on a ticket (`ext_deps` as `<service>:<id>`): the ref's forms, the
// ticket-deps observer over a fake service, readiness, the card for a ticket that will not get done by itself, and
// a started unit's pause. Every case runs against Linear's name and against a made-up second service registered
// here, so nothing outside bin/tracker/ may know a service.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { extDepCards } from "../../bin/loop/reconcilers/ready.ts";
import dependencyWaits from "../../bin/loop/reconcilers/dependency-waits.ts";
import { ticketDepsObserver } from "../../bin/loop/observers/ticket-deps.ts";
import { dependencyReasons } from "../../bin/loop/pause/pause-conditions.ts";
import { projection, type Prerequisite } from "../../bin/loop/pause/pause.ts";
import { extDone, extProblem, parseExtRef, ticketStatus } from "../../bin/loop/squad/ext-ref.ts";
import { parsePlanLine } from "../../bin/loop/squad/plan-lines.ts";
import { TICKET_SERVICES, type TicketService, type TicketState } from "../../bin/tracker/source.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";
import { fixture } from "./pause-fixture.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  delete TICKET_SERVICES.tracko;
});

type World = { states: Record<string, TicketState>; error: string | null; key: string | null; reads: string[][] };
function fake(name: string) {
  const w: World = { states: {}, error: null, key: null, reads: [] };
  const svc: TicketService = {
    idFromUrl: (url) => new RegExp(`^https://${name}\\.example/t/([A-Z]+-[0-9]+)$`).exec(url)?.[1] ?? null,
    keyProblem: () => w.key,
    states: async (ids) => {
      w.reads.push([...ids].sort());
      if (w.error) return { ok: false, error: w.error };
      return { ok: true, tickets: Object.fromEntries(ids.map((id) => [id, w.states[id] ? { state: w.states[id], url: `https://${name}.example/t/${id}` } : { state: "missing" as const, url: null }])) };
    },
  };
  return { w, svc };
}

describe("parseExtRef", () => {
  test("a bare id is the given service's, Linear's by default; a URL names its own service", () => {
    expect(parseExtRef("ABC-12")).toEqual({ kind: "ticket", service: "linear", id: "ABC-12", text: "linear:ABC-12" });
    for (const v of ["linear:ABC-12", " https://linear.app/example/issue/ABC-12/some-title "]) expect(parseExtRef(v)?.text).toBe("linear:ABC-12");
    TICKET_SERVICES.tracko = () => fake("tracko").svc;
    expect(parseExtRef("ABC-12", "tracko")?.text).toBe("tracko:ABC-12");
    expect(parseExtRef("https://tracko.example/t/ABC-12")?.text).toBe("tracko:ABC-12");
    expect(parseExtRef("https://linear.app/example/issue/ABC-12", "tracko")?.text).toBe("linear:ABC-12");
  });
  test("an unknown service, a lowercase id and another URL are no ticket", () => {
    for (const v of ["nosuch:ABC-12", "abc-12", "ABC", "https://example.com/t/ABC-12", "linear:", "linear:a b"]) expect([v, parseExtRef(v)]).toEqual([v, null]);
  });
  test("a plan line's ext-deps takes a ticket and its URL", () => {
    expect(parsePlanLine(1, "- U2 — Wait here — deps: none — ext-deps: ABC-12, https://linear.app/example/issue/ABC-13 — Tier: standard").ext).toEqual(["linear:ABC-12", "linear:ABC-13"]);
  });
});

for (const name of ["linear", "tracko"]) {
  describe(`a unit that waits on a ${name} ticket`, () => {
    const REF = `${name}:ABC-12`, SLUG = "u11-ticket";
    function setup(refs = [REF]) {
      const d = mkdtempSync(join(tmpdir(), "zzticket-deps-")); temps.push(d);
      cpSync(FIXTURE, d, { recursive: true });
      const s = open(d); stores.push(s); importJson(s, d, () => {});
      s.db.run("UPDATE units SET ext_deps = '[]'");
      s.db.run("INSERT INTO units (project, squad, slug, status, deps, ext_deps, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'planned', '[]', ?, 1, 1)", [SLUG, JSON.stringify(refs)]);
      const { w, svc } = fake(name);
      TICKET_SERVICES[name === "linear" ? "tracko" : name] = () => svc;
      const obs = ticketDepsObserver({ service: (n) => (n === name ? svc : null) });
      let now = 1000;
      const read = async (after = 600) => { now += after; await obs.run({ store: s, now, project: "" } as unknown as TickCtx); };
      const cards = () => extDepCards(s, "fx", now).filter((a) => a.kind === "alert").map((a) => String((a.payload as { text: string }).text));
      return { s, w, read, cards, done: () => extDone(s, "fx", REF) };
    }

    test("not read yet: not done and no card; started: not done; completed: done", async () => {
      const t = setup();
      expect([ticketStatus(t.s, REF), t.done(), t.cards().length]).toEqual(["not read yet", false, 0]);
      t.w.states["ABC-12"] = "open";
      await t.read();
      expect([ticketStatus(t.s, REF), t.done(), t.cards().length]).toEqual(["open", false, 0]);
      t.w.states["ABC-12"] = "completed";
      await t.read();
      expect([ticketStatus(t.s, REF), t.done(), t.cards().length]).toEqual(["completed", true, 0]);
    });

    test("a completed ticket is never read again, so reopening it changes nothing", async () => {
      const t = setup();
      t.w.states["ABC-12"] = "completed";
      await t.read();
      t.w.states["ABC-12"] = "open";
      await t.read();
      expect([t.w.reads.length, t.done()]).toEqual([1, true]);
    });

    test("it is read again only DS_LOOP_TICKET_S later", async () => {
      const t = setup();
      t.w.states["ABC-12"] = "open";
      await t.read();
      await t.read(599);
      expect(t.w.reads.length).toBe(1);
      await t.read(1);
      expect(t.w.reads.length).toBe(2);
    });

    test("no ticket is read when no open unit waits on one", async () => {
      for (const change of ["UPDATE units SET status = 'done' WHERE slug = 'u11-ticket'", "UPDATE units SET ext_deps = '[]'", "UPDATE squads SET status = 'closed'"]) {
        const t = setup();
        t.s.db.run(change);
        await t.read();
        expect([change, t.w.reads.length]).toEqual([change, 0]);
      }
    });

    test("cancelled raises the card; reopened takes it away", async () => {
      const t = setup();
      t.w.states["ABC-12"] = "cancelled";
      await t.read();
      expect(t.cards()).toEqual([expect.stringContaining(`waits on ${REF}, which was cancelled`)]);
      expect(t.done()).toBe(false);
      t.w.states["ABC-12"] = "open";
      await t.read();
      expect(extProblem(t.s, "fx", REF)).toBeNull();
    });

    test("one unknown ticket beside a known one: only the unknown one is missing and on the card", async () => {
      const t = setup([REF, `${name}:ABC-13`]);
      t.w.states["ABC-13"] = "completed";
      await t.read();
      expect(t.w.reads).toEqual([["ABC-12", "ABC-13"]]);
      expect(extDone(t.s, "fx", `${name}:ABC-13`)).toBe(true);
      expect(t.cards()).toEqual([expect.stringContaining(`${REF}, which is not found`)]);
      expect(t.cards()[0]).not.toContain("ABC-13");
    });

    test("no key: nothing is called and the card names the missing key", async () => {
      const t = setup();
      t.w.key = "no API key file at /somewhere/key";
      await t.read();
      expect(t.w.reads.length).toBe(0);
      expect(t.cards()).toEqual([expect.stringContaining("this host cannot read: no API key file at /somewhere/key")]);
      t.w.key = null; t.w.states["ABC-12"] = "completed";
      await t.read();
      expect([t.done(), t.cards().length]).toEqual([true, 0]);
    });

    test("a failed read changes nothing; the third in a row raises a card, and a good read ends it", async () => {
      const t = setup();
      t.w.states["ABC-12"] = "open";
      await t.read();
      t.w.error = "the service is down";
      for (const n of [1, 2]) {
        await t.read();
        expect([n, ticketStatus(t.s, REF), t.cards().length]).toEqual([n, "open", 0]);
      }
      await t.read();
      expect(ticketStatus(t.s, REF)).toBe("open");
      expect(t.cards()).toEqual([expect.stringContaining("could not read 3 times in a row: the service is down")]);
      t.w.error = null;
      await t.read();
      expect(extProblem(t.s, "fx", REF)).toBeNull();
    });
  });
}

describe("a slow read", () => {
  test("lands on a later tick, and no second read starts meanwhile", async () => {
    const d = mkdtempSync(join(tmpdir(), "zzticket-slow-")); temps.push(d);
    const s = open(d); stores.push(s);
    s.upsert("squads", { project: "fx", topic: "demo" }, { status: "active", updated_at: 1, observed_at: 1 });
    s.upsert("units", { project: "fx", squad: "demo", slug: "u1" }, { status: "planned", ext_deps: JSON.stringify(["linear:ABC-12"]), updated_at: 1, observed_at: 1 });
    let calls = 0, land: (() => void) | null = null;
    const svc: TicketService = { idFromUrl: () => null, keyProblem: () => null, states: () => new Promise((res) => {
      calls++; land = () => res({ ok: true, tickets: { "ABC-12": { state: "completed", url: null } } });
    }) };
    const obs = ticketDepsObserver({ service: () => svc, budgetMs: 5 });
    const tick = (now: number) => obs.run({ store: s, now, project: "" } as unknown as TickCtx);
    await tick(1000); await tick(1060);
    expect([calls, ticketStatus(s, "linear:ABC-12")]).toEqual([1, "not read yet"]);
    land!();
    await Bun.sleep(5);
    await tick(1120);
    expect(ticketStatus(s, "linear:ABC-12")).toBe("completed");
  });
});

describe("a started unit that waits on a ticket", () => {
  function wait() {
    const f = fixture();
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "dispatched", ext_deps: JSON.stringify(["linear:ABC-12"]), updated_at: 1, observed_at: 1 });
    const read = (result: object, count = 0) => f.store.upsert("episodes", { project: "", subject: "linear:ABC-12", kind: "ticket-state" }, { count, result: JSON.stringify(result), source: "loop", observed_at: 1 });
    const state = () => { dependencyWaits.run(f.ctx()); return projection(f.store, f.target).state; };
    return { f, read, state };
  }
  test("not read yet is not paused; open pauses it, and completed leaves nothing unresolved", () => {
    const t = wait();
    expect(t.state()).toBe("active");
    t.read({ state: "open" });
    expect(t.state()).toBe("pausing");
    expect(projection(t.f.store, t.f.target).sources).toMatchObject([{ source: "dependency", remaining: [expect.stringContaining("linear:ABC-12")] }]);
    const p: Prerequisite[] = [{ kind: "ticket", project: "p", ref: "linear:ABC-12" }];
    expect(dependencyReasons(t.f.store, t.f.target, p)).toEqual(["prerequisite unresolved: linear:ABC-12"]);
    t.read({ state: "completed" });
    expect(dependencyReasons(t.f.store, t.f.target, p)).toEqual([]);
  });
  test("completed already: never paused; cancelled, missing or no key: paused", () => {
    const done = wait(); done.read({ state: "completed" }); expect(done.state()).toBe("active");
    for (const r of [{ state: "cancelled" }, { state: "missing" }, { noKey: true, error: "no key" }]) {
      const t = wait(); t.read(r); expect([r, t.state()]).toEqual([r, "pausing"]);
    }
  });
});
