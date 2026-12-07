// poke-verify.test.ts — U165: a delivery the agent took is never reported as "not taken".
// A turn that started or ended after the send counts as taken even when no tick ever saw
// the member working (short turns, slow first starts). Against the fake Orca, like
// actuator.test.ts: each test works on a copy of tests/fixtures/loop/state in a temp dir.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { wake } from "../../bin/loop/pause/wake.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { cleanRigs, LONG, rig as contractRig, sends, startLead, term, type Rig } from "./contract-rig.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const LEAD = `${WS}/ds-dev-studio-lead-demo`;

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  cleanRigs();
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function tmp(): string { const d = mkdtempSync(join(tmpdir(), "zzpoke-")); temps.push(d); return d; }
function imported(): Store {
  const d = tmp();
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const picked = (account = "acct-b", agent = "claude", model = "opus"): Picker => async () => ({ agent, model, effort: null, account });

function rig(s: Store, o: { orca?: FakeOrca; pick?: Picker; extra?: Reconciler[] } = {}) {
  const orca = o.orca ?? new FakeOrca();
  const act = new LoopActuator({ orca, pick: o.pick ?? picked(), fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: [...fulfillers, ...(o.extra ?? [])] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at: number) => { const r = await loop.tick(at); await act.drain(); return r; };
  return { orca, act, loop, tick };
}
const pokeReq = (s: Store, text: string, key: string | null = null) =>
  Number(s.request("poke", { text }, { project: "fx", squad: "demo", member: LEAD, key }).row.id);
const deliveryAlerts = (s: Store) =>
  (JSON.parse(readFileSync(join(s.root, "fx", "alerts.json"), "utf8")).alerts as Row[])
    .filter((x) => String(x.id).startsWith("loop-deliver"));

describe("poke verify (U165)", () => {
  test("done with since after the send is verified, no alert", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.pokes.set(LEAD, [3]);
    pokeReq(s, "ping");
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(s.db.query("SELECT state, tries FROM deliveries").get()).toEqual({ state: "accepted", tries: 1 });
    // The turn ran and ended between ticks: never seen working, done since after the send.
    s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "done", since: T + 2, observed_at: T + 5 });
    await tick(T + 5);
    expect((s.db.query("SELECT state FROM deliveries").get() as Row).state).toBe("verified");
    expect(orca.of("poke").length).toBe(1);
    expect(deliveryAlerts(s).length).toBe(0);
  });

  test("idle with since before the send still gets the resend then one alert", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.pokes.set(LEAD, [3, 3, 3]);
    pokeReq(s, "ping");
    s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "idle", since: T - 600, observed_at: T });
    const { tick } = rig(s, { orca });
    for (let t = T; t <= T + 20; t += 5) await tick(t);
    expect(orca.of("poke").length).toBe(2);
    expect(s.db.query("SELECT state, tries FROM deliveries").get()).toEqual({ state: "escalated", tries: 2 });
    expect(deliveryAlerts(s).length).toBe(1);
  });

  test("idle with since after the send is verified, no resend", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.pokes.set(LEAD, [3]);
    pokeReq(s, "ping");
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(s.db.query("SELECT state, tries FROM deliveries").get()).toEqual({ state: "accepted", tries: 1 });
    // A fresh session that booted after the send: idle, but its state entry postdates the send.
    s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "idle", since: T + 2, observed_at: T + 5 });
    await tick(T + 5);
    expect((s.db.query("SELECT state FROM deliveries").get() as Row).state).toBe("verified");
    expect(orca.of("poke").length).toBe(1);
    expect(deliveryAlerts(s).length).toBe(0);
  });

  test("seen working is verified as today", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.pokes.set(LEAD, [3]);
    pokeReq(s, "ping");
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(s.db.query("SELECT state, tries FROM deliveries").get()).toEqual({ state: "accepted", tries: 1 });
    s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "working", observed_at: T + 5 });
    await tick(T + 5);
    expect((s.db.query("SELECT state FROM deliveries").get() as Row).state).toBe("verified");
    expect(orca.of("poke").length).toBe(1);
  });
});

// U20b: a tmux terminal.send answers `accepted` (no turn_started). The contract observer reads the member
// `working` a few seconds later, so the send gets DS_LOOP_DELIVERY_TAKE_S (30) before it is resent.
describe("an accepted send on a backend off Orca (U20b)", () => {
  const cards = (r: Rig) => (JSON.parse(readFileSync(join(r.s.root, "fx", "alerts.json"), "utf8")).alerts as Row[]).filter((x) => String(x.id).startsWith("loop-deliver"));
  const rows = (r: Rig, text: string) => r.s.db.query("SELECT state, tries FROM deliveries WHERE text = ?").all(text) as Row[];
  const pokeLead = async (r: Rig, text: string) => {
    const l = await startLead(r);
    r.s.request("poke", { text }, { project: "fx", squad: "ontmux", member: String(l.wt) });
    return l;
  };

  test("taken 5 s after the send (its transcript grows): verified, typed once, no card", async () => {
    const r = await contractRig({ turn_confirm: "none" });
    const l = await pokeLead(r, "u20b-taken");
    await r.tick(1);
    const id = term(r, l).t.id;
    expect(rows(r, "u20b-taken")).toEqual([{ state: "accepted", tries: 1 }]);
    expect((r.s.db.query("SELECT verify_at - at AS w FROM deliveries WHERE text = 'u20b-taken'").get() as Row).w).toBe(30);
    await r.tick(1);                               // 5 s on: not due yet, nothing resent
    expect(sends(r.fake, id).filter((x) => x === "u20b-taken")).toHaveLength(1);
    r.s.upsert("observed_transcripts", { path: "/x/lead.jsonl" }, { project: "fx", wt: String(l.wt), mtime: r.now() + 1, observed_at: r.now() });
    await r.tick(8);
    expect(rows(r, "u20b-taken")).toEqual([{ state: "verified", tries: 1 }]);
    expect(sends(r.fake, id).filter((x) => x === "u20b-taken")).toHaveLength(1);
    expect(cards(r)).toHaveLength(0);
  }, LONG);

  test("never taken: one resend after the wait, then one card", async () => {
    const r = await contractRig({ turn_confirm: "none" });
    const l = await pokeLead(r, "u20b-never");
    await r.tick(1);
    const id = term(r, l).t.id;
    await r.tick(5);                               // 25 s: still waiting
    expect(sends(r.fake, id).filter((x) => x === "u20b-never")).toHaveLength(1);
    expect(cards(r)).toHaveLength(0);
    await r.tick(20);                              // past 2 x 30 s
    expect(sends(r.fake, id).filter((x) => x === "u20b-never")).toHaveLength(2);
    expect(rows(r, "u20b-never")).toEqual([{ state: "escalated", tries: 2 }]);
    expect(cards(r)).toHaveLength(1);
  }, LONG);

  test("a send that started a turn (turn_confirm native) makes no delivery at all", async () => {
    const r = await contractRig({ turn_confirm: "native" });
    await pokeLead(r, "u20b-started");
    await r.tick(3);
    expect(rows(r, "u20b-started")).toEqual([]);
  }, LONG);

  test("Orca's accepted send keeps its 1 s wait", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.pokes.set(LEAD, [3]);
    pokeReq(s, "ping");
    const { tick } = rig(s, { orca });
    await tick(T);
    expect((s.db.query("SELECT verify_at - at AS w FROM deliveries").get() as Row).w).toBe(1);
  });
});

describe("a poke waits while a Claude dialog is open", () => {
  const SCREEN = readFileSync(join(ROOT, "tests", "fixtures", "screens", "claude-auto-mode-dialog.txt"), "utf8");
  const CLOSED = SCREEN.slice(SCREEN.indexOf("Esc to cancel\n") + "Esc to cancel\n".length);
  const show = (s: Store, tail: string) => s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "idle", tail, since: T - 600, observed_at: T });
  // A caller that asks wake() only once, with the dialog opening before the poke is typed.
  const once = (s: Store): Reconciler => ({
    name: "once",
    run: (ctx) => {
      if (ctx.project !== "fx" || ctx.now !== T) return [];
      const w = wake(ctx, LEAD, "hi", "r", "e");
      show(s, SCREEN);
      return w.actions;
    },
  });

  test("a wake poke waits, and is typed once when the dialog closes", async () => {
    const s = imported(), orca = new FakeOrca();
    show(s, CLOSED);
    const { tick } = rig(s, { orca, extra: [once(s)] });
    await tick(T);
    await tick(T + 5);
    expect(orca.of("poke").length).toBe(0);
    show(s, CLOSED);
    await tick(T + 10);
    await tick(T + 15);
    expect(orca.of("poke").length).toBe(1);
  });

  test("a requested poke stays open and is typed once the dialog closes", async () => {
    const s = imported(), orca = new FakeOrca();
    show(s, SCREEN);
    const id = pokeReq(s, "ping");
    const { tick } = rig(s, { orca });
    await tick(T);
    await tick(T + 5);
    expect(orca.of("poke").length).toBe(0);
    expect(s.get("requests", { id })?.done_at).toBeNull();
    show(s, CLOSED);
    await tick(T + 10);
    expect(orca.of("poke").length).toBe(1);
    expect(s.get("requests", { id })?.done_at).toBe(T + 10);
  });

  test("a resend stays accepted and goes once the dialog closes", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.pokes.set(LEAD, [3, 3]);
    show(s, CLOSED);
    pokeReq(s, "ping");
    const { tick } = rig(s, { orca });
    await tick(T);
    show(s, SCREEN);
    await tick(T + 5);
    await tick(T + 10);
    expect(orca.of("poke").length).toBe(1);
    expect(s.db.query("SELECT state, tries FROM deliveries").get()).toEqual({ state: "accepted", tries: 1 });
    show(s, CLOSED);
    await tick(T + 15);
    expect(orca.of("poke").length).toBe(2);
  });

  // U17: a caller per (time, reason, episode), each asking wake() once. `held`: the dialog opens before the poke is typed.
  const asks = (s: Store, list: [number, string, string][], held: boolean): Reconciler => ({
    name: "asks",
    run: (ctx) => ctx.project !== "fx" ? [] : list.filter(([at]) => at === ctx.now).flatMap(([, reason, ep]) => {
      show(s, CLOSED);
      const w = wake(ctx, LEAD, `${reason} ${ep}`, reason, ep);
      if (held) show(s, SCREEN);
      return w.actions;
    }),
  });
  const pending = (s: Store) => (s.db.query("SELECT subject, episode_key FROM episodes WHERE kind = 'action:poke' AND state = 'pending' ORDER BY subject").all() as Row[]).map((r) => [r.subject, r.episode_key]);
  const typed = (orca: FakeOrca) => orca.of("poke").map((c) => c.args[1]).sort();

  test("wakes of two reasons are two pending actions, then typed on different ticks, each once", async () => {
    const s = imported(), orca = new FakeOrca();
    const { tick } = rig(s, { orca, extra: [asks(s, [[T, "a", "1"], [T + 5, "b", "1"]], true)] });
    await tick(T);
    await tick(T + 5);
    expect(pending(s)).toEqual([[`${LEAD}|wake:a`, "a:1#1"], [`${LEAD}|wake:b`, "b:1#1"]]);
    show(s, CLOSED);
    await tick(T + 10);
    expect(orca.of("poke").length).toBe(1);
    await tick(T + 15);
    await tick(T + 20);
    expect(typed(orca)).toEqual(["a 1", "b 1"]);
  });

  test("a new wake on the tick the dialog closes does not replace the waiting one", async () => {
    const s = imported(), orca = new FakeOrca();
    const { tick } = rig(s, { orca, extra: [asks(s, [[T, "a", "1"]], true), { ...asks(s, [[T + 10, "b", "1"]], false), name: "later" }] });
    await tick(T);
    await tick(T + 10);
    expect(orca.of("poke").length).toBe(1);
    await tick(T + 15);
    await tick(T + 20);
    expect(typed(orca)).toEqual(["a 1", "b 1"]);
  });

  test("a second wake of the same reason replaces its own pending one", async () => {
    const s = imported(), orca = new FakeOrca();
    const { tick } = rig(s, { orca, extra: [asks(s, [[T, "a", "1"], [T + 5, "a", "2"]], true)] });
    await tick(T);
    await tick(T + 5);
    expect(pending(s)).toEqual([[`${LEAD}|wake:a`, "a:2#1"]]);
    show(s, CLOSED);
    await tick(T + 10);
    await tick(T + 15);
    expect(typed(orca)).toEqual(["a 2"]);
  });

  test("a held wake is not typed while the member works", async () => {
    const s = imported(), orca = new FakeOrca();
    const { tick } = rig(s, { orca, extra: [asks(s, [[T, "a", "1"]], true)] });
    await tick(T);
    s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "working", tail: CLOSED });
    await tick(T + 5);
    expect(orca.of("poke").length).toBe(0);
    show(s, CLOSED);
    await tick(T + 10);
    expect(typed(orca)).toEqual(["a 1"]);
  });

  test("with no free background slot a wake asked for once is kept pending", async () => {
    const s = imported(), orca = new FakeOrca();
    show(s, CLOSED);
    const act = new LoopActuator({ orca, pick: picked(), fulfillers: fulfillers.filter((f) => f.kinds), bgSlots: 0 });
    const loop = new Loop(s, { observers: [], reconcilers: [...fulfillers, asks(s, [[T, "a", "1"]], false)] }, act, { projects: () => ["fx"] });
    loop.boot(T);
    await loop.tick(T);
    expect(pending(s)).toEqual([[`${LEAD}|wake:a`, "a:1#1"]]);
    expect(orca.of("poke").length).toBe(0);
  });

  test("a second wake on one tick waits, though the first is already sent", async () => {
    const s = imported(), orca = new FakeOrca();
    show(s, CLOSED);
    const act = new LoopActuator({ orca, pick: picked(), fulfillers: fulfillers.filter((f) => f.kinds) });
    const poke = fulfillers.find((f) => f.name === "poke")!;
    const run = (reason: string, tick: number) => poke.exec({ project: "fx", squad: "demo", member: LEAD, subject: `${LEAD}|wake:${reason}`, kind: "poke", episode: `${reason}:1#1`, payload: { text: reason, reason } },
      { store: s, now: T, tick, act } as never);
    expect(await run("a", 1)).toMatchObject({ done: true });
    expect(await run("b", 1)).toHaveProperty("wait");
    expect(await run("b", 2)).toMatchObject({ done: true });
    expect(typed(orca)).toEqual(["a", "b"]);
  });

  test("a wake left pending under the bare member, from before the upgrade, is still typed", async () => {
    const s = imported(), orca = new FakeOrca();
    const { tick } = rig(s, { orca, extra: [asks(s, [[T, "a", "1"]], true)] });
    await tick(T);
    s.db.run("UPDATE episodes SET subject = ?1, action = json_set(action, '$.action.subject', ?1) WHERE kind = 'action:poke'", [LEAD]);
    show(s, CLOSED);
    await tick(T + 10);
    expect(typed(orca)).toEqual(["a 1"]);
  });
});
