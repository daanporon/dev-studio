// self-review-start.test.ts — self-review U3: the one start path of a review round (bin/loop/squad/self-review.ts),
// `ds review start`, the `review-start` fulfiller and the board's write. Project "tool" holds
// conventions/self-review.md (a dev-studio round), as does "fork"; "shop" does not (a project round).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitsJson } from "../../bin/board/board-data.ts";
import { OperatorRefusal, reviewCore } from "../../bin/board/operator-writes.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { accountRows } from "../../bin/loop/db/import-json.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import reviewStartFulfiller from "../../bin/loop/fulfil/review-start.ts";
import squadStart from "../../bin/loop/fulfil/squad-start.ts";
import { localDate } from "../../bin/loop/reconcilers/briefing.ts";
import { reviewAsk, reviewBlock, reviewStart, reviewState } from "../../bin/loop/squad/self-review.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = 1_800_000_000, DAY = 86_400;
const temps: string[] = [], stores: Store[] = [];
let savedRoot: string | undefined;
beforeEach(() => { savedRoot = process.env.DS_STATE_ROOT; });
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = savedRoot;
});

function fixture(on: string[] = ["tool", "fork", "shop"]) {
  const d = mkdtempSync(join(tmpdir(), "zzreview-")); temps.push(d);
  const state = join(d, "state"), conv = join(d, "conv");
  mkdirSync(state, { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  copyFileSync(join(ROOT, "tests", "fixtures", "loop", "accounts.tsv"), join(state, "accounts.tsv"));
  process.env.DS_STATE_ROOT = state;
  const s = open(state); stores.push(s);
  importConfig(s, state, conv);
  for (const r of accountRows(state)) s.upsert(r.table, r.key, r.set);
  for (const p of ["tool", "fork", "shop"]) {
    const repo = join(d, "repos", p);
    mkdirSync(join(repo, "conventions"), { recursive: true });
    if (p !== "shop") writeFileSync(join(repo, "conventions", "self-review.md"), "recipe\n");
    mkdirSync(join(state, p, "squads"), { recursive: true });
    s.upsert("projects", { label: p }, { home_repo: `path:${repo}`, observed_at: T });
  }
  for (const p of on) turn(s, p, "on");
  return { s, state };
}
const turn = (s: Store, project: string, value: string) =>
  s.upsert("config", { project, file: "limits.conf", key: "self_review" }, { value, observed_at: 5_000_000_000 });
const requests = (s: Store, kind: string) => s.db.query("SELECT * FROM requests WHERE kind = ? ORDER BY id").all(kind) as Row[];
const squadRow = (s: Store, project: string, topic: string, extra: Record<string, unknown> = {}) =>
  s.upsert("squads", { project, topic }, { status: "running", doc: "{}", observed_at: T, updated_at: T, ...extra });
const question = (s: Store, project: string, squad: string, id: string, status: string) =>
  s.db.run("INSERT INTO questions (id, project, squad, asker, question, blocking, asked_at, status) VALUES (?, ?, ?, 'lead', 'which fixes?', 1, ?, ?)", [id, project, squad, T, status]);
const start = (s: Store, project: string, now = T) => s.tx(() => reviewStart(s, project, "cli", now));

async function tick(s: Store) {
  const fulfillers = [reviewStartFulfiller, squadStart];
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers });
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers as never }, act, { projects: () => ["tool", "fork", "shop"] });
  loop.boot(T);
  for (const now of [T, T + 5]) { await loop.tick(now); await act.drain(); }
}

test("the switch is off by default: a start is refused and files nothing", () => {
  const { s } = fixture([]);
  expect(reviewBlock(s, "tool")).toBe("Self-review is off for tool: turn it on in Settings → Self-review");
  expect(start(s, "tool").ok).toBe(false);
  expect(requests(s, "squad-start")).toHaveLength(0);
  expect(reviewState(s, "tool")).toEqual({ kind: "dev-studio", on: false, open: null, starting: false });
});

test("a start files the investigate squad-start with the recipe framing, per kind", () => {
  const { s } = fixture();
  const day = localDate(T), from = localDate(T - 7 * DAY);
  expect(start(s, "tool")).toMatchObject({ ok: true, topic: `self-review-${day}` });
  expect(start(s, "shop")).toMatchObject({ ok: true, topic: `self-review-${day}` });
  const [tool, shop] = requests(s, "squad-start").map((r) => JSON.parse(String(r.payload)));
  expect(tool).toMatchObject({ slug: `self-review-${day}`, type: "feature", start: "investigate", by: "cli" });
  expect(tool.framing).toBe(`Weekly self-review of dev-studio, ${from} to ${day}. Follow ~/.dev-studio/conventions/self-review.md, dev-studio round. Facts: ~/.dev-studio/bin/ds review-input tool --scope dev-studio --since ${T - 7 * DAY} --until ${T}`);
  expect(shop.framing).toBe(`Weekly self-review of shop, ${from} to ${day}. Follow ~/.dev-studio/conventions/self-review.md, project round. Dev-studio findings go to ds-feedback. Facts: ~/.dev-studio/bin/ds review-input shop --scope project --since ${T - 7 * DAY} --until ${T}`);
});

test("no framing names a repo-relative path, and a round with an old relative-path framing still sets the window", () => {
  const { s } = fixture();
  const until = T - 3 * DAY;
  for (const [p, kind] of [["tool", "dev-studio"], ["shop", "project"]] as const) {
    squadRow(s, p, "self-review-old", { status: "closed", framing: `Weekly self-review. Follow conventions/self-review.md, ${kind} round. Facts: bin/ds review-input ${p} --scope ${kind} --since ${until - 7 * DAY} --until ${until}` });
    start(s, p);
  }
  for (const r of requests(s, "squad-start")) {
    const framing = String(JSON.parse(String(r.payload)).framing);
    expect(framing).toContain(`--since ${until} --until ${T}`);
    const bare = framing.replaceAll("~/.dev-studio/conventions/self-review.md", "").replaceAll("~/.dev-studio/bin/ds", "");
    expect(bare).not.toContain("conventions/self-review.md");
    expect(bare).not.toContain("bin/ds");
  }
  expect(requests(s, "squad-start")).toHaveLength(2);
});

test("an undecided round refuses the next one, naming it, until its direction question is answered", () => {
  const { s } = fixture();
  const topic = `self-review-${localDate(T)}`;
  start(s, "tool");
  // Still starting: every dev-studio round is one series, a project round is its own.
  expect(reviewBlock(s, "fork")).toBe(`a self-review is already starting: tool/${topic}`);
  expect(reviewBlock(s, "shop")).toBeNull();
  const req = requests(s, "squad-start")[0]!;
  s.db.run("UPDATE requests SET done_at = ? WHERE id = ?", [T, Number(req.id)]);
  squadRow(s, "tool", topic, { framing: JSON.parse(String(req.payload)).framing });
  const open = `a self-review is still open: tool/${topic} (its direction question is not answered)`;
  expect(reviewBlock(s, "tool")).toBe(open); // no question asked yet
  question(s, "tool", topic, "direction-review", "open");
  expect(reviewBlock(s, "fork")).toBe(open);
  expect(reviewState(s, "fork")).toMatchObject({ open: { project: "tool", topic } });
  expect(reviewBlock(s, "shop")).toBeNull();
  s.db.run("UPDATE questions SET status = 'answered' WHERE squad = ?", [topic]);
  expect(reviewBlock(s, "fork")).toBeNull();
  // A re-ask is open again; a closed squad never blocks.
  question(s, "tool", topic, "direction-review-2", "open");
  expect(reviewBlock(s, "tool")).toBe(open);
  squadRow(s, "tool", topic, { want: "gone" });
  expect(reviewBlock(s, "tool")).toBeNull();
  // The name is taken, so the same day's next round gets -2.
  expect(start(s, "tool")).toMatchObject({ ok: true, topic: `${topic}-2` });
});

test("a filed review-start becomes the squad, and the board then shows it open", async () => {
  const { s, state } = fixture();
  const asked = s.tx(() => reviewAsk(s, "tool", "cli"));
  expect(asked.ok).toBe(true);
  expect(reviewState(s, "tool").starting).toBe(true);
  expect(s.tx(() => reviewAsk(s, "fork", "cli"))).toMatchObject({ ok: false, why: expect.stringContaining("already filed") });
  await tick(s);
  const [r] = requests(s, "review-start");
  expect(JSON.parse(String(r!.result))).toMatchObject({ ok: true });
  const topic = JSON.parse(String(r!.result)).topic;
  const sq = s.db.query("SELECT framing FROM squads WHERE project = 'tool' AND topic = ?").get(topic) as Row;
  expect(String(sq.framing)).toContain("Follow ~/.dev-studio/conventions/self-review.md, dev-studio round.");
  expect(JSON.parse(String(requests(s, "squad-start")[0]!.payload)).start).toBe("investigate");
  expect(limitsJson("tool", state)!.self_review).toEqual({ kind: "dev-studio", on: true, open: { project: "tool", topic }, starting: false, time: "off", days: "mon", next: null });
});

test("a review-start refused by the loop fails with the reason and records one event", async () => {
  const { s } = fixture();
  s.tx(() => reviewAsk(s, "tool", "board"));
  turn(s, "tool", "off");
  await tick(s);
  const [r] = requests(s, "review-start");
  expect(JSON.parse(String(r!.result))).toMatchObject({ ok: false, error: "Self-review is off for tool: turn it on in Settings → Self-review" });
  expect(s.db.query("SELECT 1 FROM events WHERE kind = 'review_start_refused'").all()).toHaveLength(1);
  expect(requests(s, "squad-start")).toHaveLength(0);
});

test("the board's write refuses with 409 and files nothing", () => {
  const { s } = fixture([]);
  let err: unknown;
  try { s.tx(() => reviewCore(s, { project: "tool" }, "board")); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(OperatorRefusal);
  expect(err).toMatchObject({ status: 409, message: "Self-review is off for tool: turn it on in Settings → Self-review" });
  expect(requests(s, "review-start")).toHaveLength(0);
});

test("ds review start prints a refusal at once; with the switch on it files the request", () => {
  const { s } = fixture([]);
  const ds = (...a: string[]) => Bun.spawnSync([join(ROOT, "bin", "ds"), "review", ...a], { env: { ...process.env } });
  const off = ds("start", "tool");
  expect(off.exitCode).toBe(1);
  expect(off.stderr.toString()).toContain("Self-review is off for tool");
  expect(requests(s, "review-start")).toHaveLength(0);
  turn(s, "tool", "on");
  expect(ds("start", "tool").exitCode).toBe(0);
  expect(requests(s, "review-start")).toHaveLength(1);
});

test("an undecided project round of a project does not block its dev-studio round", () => {
  const { s } = fixture();
  const saved = process.env.DS_FEEDBACK_ORIGIN;
  process.env.DS_FEEDBACK_ORIGIN = "https://github.com/example-org/dev-studio.git";
  try {
    // "shop" ran a project round before it was recognised as dev-studio by its repo.
    squadRow(s, "shop", "self-review-old", { framing: "Weekly self-review of shop, project round. Facts: x --scope project --since 1 --until 2" });
    s.db.run("UPDATE projects SET owner = 'example-org', name = 'dev-studio' WHERE label = 'shop'");
    expect(reviewBlock(s, "shop")).toBeNull();
    expect(reviewState(s, "shop").kind).toBe("dev-studio");
  } finally { if (saved === undefined) delete process.env.DS_FEEDBACK_ORIGIN; else process.env.DS_FEEDBACK_ORIGIN = saved; }
});
