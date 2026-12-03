// fulfil-squad-start.test.ts — board-actions-as-wishes U6: the board's Start as the loop's `squad-start` request
// (bin/loop/fulfil/squad-start.ts): the name (the slug, one model call, or the plain name from the brief), the
// running wish, and the request's end. DS_SQUAD_NAME_CMD is a stub run in front of the real argv, so no model runs.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import squadStart from "../../bin/loop/fulfil/squad-start.ts";
import { BACKGROUND_KINDS, LoopActuator, type Exec } from "../../bin/loop/core/actuator.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { accountRows } from "../../bin/loop/db/import-json.ts";
import { oneShotArgv } from "../../bin/lib/one-shot.ts";
import { fallbackName, freeName, parseName } from "../../bin/loop/squad/squad-name.ts";
import { open as ask } from "../../bin/loop/messages/questions.ts";
import { setProposal, writeSquadDoc } from "../../bin/loop/squad/proposals.ts";
import { dismissProjectProposal, fileProjectProposal, projectProposal } from "../../bin/loop/squad/project-proposals.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = 1_800_000_000;
const ENV = ["DS_SQUAD_NAME_CMD", "DS_SQUAD_NAME_S", "STUB_MODE", "STUB_ANSWER", "STUB_ARGS", "DS_SEND_ROLE"] as const;
const saved: Record<string, string | undefined> = {};
const temps: string[] = [], stores: Store[] = [];
beforeEach(() => { for (const k of ENV) saved[k] = process.env[k]; });
afterEach(() => {
  for (const s of stores.splice(0)) s.close?.();
  for (const p of temps.splice(0)) rmSync(p, { recursive: true, force: true });
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

function fixture() {
  const d = mkdtempSync(join(tmpdir(), "zzsquadstart-")); temps.push(d);
  const state = join(d, "state"), conv = join(d, "conv");
  mkdirSync(join(state, "realp", "squads"), { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  copyFileSync(join(ROOT, "tests", "fixtures", "loop", "accounts.tsv"), join(state, "accounts.tsv"));
  const s = open(state); stores.push(s);
  importConfig(s, state, conv);
  for (const r of accountRows(state)) s.upsert(r.table, r.key, r.set);
  s.upsert("projects", { label: "realp" }, { home_repo: "path:/fake", observed_at: T });
  // The stub: records its argv and cwd, then answers STUB_ANSWER (into codex's answer file), fails or hangs.
  const stub = join(d, "name-stub"), args = join(d, "args.txt");
  writeFileSync(stub, `#!/usr/bin/env bash
{ printf '%s\\n' "$@"; echo "cwd=$(pwd)"; echo "config=\${CLAUDE_CONFIG_DIR:-}"; } > "$STUB_ARGS"
case "\${STUB_MODE:-}" in fail) exit 3;; hang) exec sleep 5;; esac
out=""; prev=""; for a in "$@"; do [ "$prev" = "--output-last-message" ] && out="$a"; prev="$a"; done
if [ -n "$out" ]; then printf '%s\\n' "$STUB_ANSWER" > "$out"; else printf '%s\\n' "$STUB_ANSWER"; fi
`);
  chmodSync(stub, 0o755);
  process.env.DS_SQUAD_NAME_CMD = stub;
  process.env.STUB_ARGS = args;
  process.env.STUB_ANSWER = "banner-timeout-fix";
  delete process.env.STUB_MODE;
  const configDir = { code: 0, out: "/fake/claude-config\n" };
  const pings: string[][] = [];
  const seat = () => ({ send: async (op: string, a: string[]) => { pings.push([op, ...a]); return { code: 0, out: "", err: "" }; } });
  const x = () => ({ store: s, project: "realp", tick: 1, now: T, fired: [], poked: new Set(),
    act: { seat, orca: { run: async (op: string) => op === "claude-config-dir" ? { ...configDir, err: "" } : { code: 1, out: "", err: "" } } } } as unknown as Exec);
  const file = (payload: Record<string, unknown>) => Number(s.requestAny("squad-start", { by: "board", ...payload }, { project: "realp", by: "board" }).row.id);
  const action = (id: number): any => {
    const r = s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;
    return { project: "realp", squad: null, member: null, subject: `req:${id}`, kind: "squad-start", episode: `req:${id}`, payload: { ...JSON.parse(String(r.payload)), request: id } };
  };
  const run = async (payload: Record<string, unknown>) => {
    const id = file(payload);
    const o: any = await squadStart.exec(action(id), x());
    expect(o.done).toBe(true);
    return JSON.parse(String((s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as Row).result));
  };
  const wish = (topic: string) => {
    const r = s.db.query("SELECT want, want_by, want_payload FROM squads WHERE project = 'realp' AND topic = ?").get(topic) as Row | null;
    return r ? { want: r.want, by: r.want_by, payload: JSON.parse(String(r.want_payload)) } : null;
  };
  const argv = () => existsSync(args) ? readFileSync(args, "utf8").split("\n") : null;
  const roster = (value: string) => s.upsert("config", { project: "realp", file: "roles.conf", key: "studio" }, { value, observed_at: T });
  return { d, s, x, file, action, run, wish, argv, roster, configDir, pings };
}

const BRIEF = "Why does the banner stay an hour after an update?";

test("a good model answer names the squad, on the Studio's claude pick with its account's config dir", async () => {
  const f = fixture();
  expect(await f.run({ framing: BRIEF })).toMatchObject({ ok: true, topic: "banner-timeout-fix", named_by: "model", agent: "claude" });
  const a = f.argv()!;
  expect(a.slice(0, 3)).toEqual(["claude", "-p", "--model"]);
  for (const flag of ["--tools", "--strict-mcp-config", "--no-session-persistence", "--effort"]) expect(a).toContain(flag);
  expect(a[a.indexOf("--tools") + 1]).toBe("");
  expect(a.join("\n")).toContain(BRIEF);
  expect(a).toContain("config=/fake/claude-config");
  const cwd = a.find((l) => l.startsWith("cwd="))!.slice(4);
  expect(cwd).toContain("ds-squad-name-");
  expect(existsSync(cwd)).toBe(false);   // the empty folder is removed
  expect(f.wish("banner-timeout-fix")).toMatchObject({ want: "running", by: "board" });
});

test("an MCP start (hermes-dev-studio-mcp U1) writes the squad's wish by the payload's by", async () => {
  const f = fixture();
  expect(await f.run({ framing: BRIEF, slug: "mcp-sq", by: "mcp:test" })).toMatchObject({ ok: true, topic: "mcp-sq", named_by: "operator" });
  expect(f.wish("mcp-sq")).toMatchObject({ want: "running", by: "mcp:test" });
});

test("a bad answer, a non-zero exit, a timeout, no pick and no config dir each give the plain name from the brief", async () => {
  const cases: [string, (f: ReturnType<typeof fixture>) => void, string][] = [
    ["bad answer", () => { process.env.STUB_ANSWER = "Sure! Here is a name: banner fix"; }, "the answer is not a name"],
    ["one word", () => { process.env.STUB_ANSWER = "banner"; }, "the answer is not a name"],
    ["too long", () => { process.env.STUB_ANSWER = "a".repeat(30) + "-" + "b".repeat(15); }, "the answer is not a name"],
    ["exit", () => { process.env.STUB_MODE = "fail"; }, "exit 3"],
    ["timeout", () => { process.env.STUB_MODE = "hang"; process.env.DS_SQUAD_NAME_S = "1"; }, "timeout after 1 s"],
    ["no pick", (f) => { f.s.db.run("DELETE FROM config WHERE file = 'roles.conf' AND key = 'studio'"); }, "no pick"],
    ["no config dir", (f) => { f.configDir.code = 1; f.configDir.out = ""; }, "no config dir"],
  ];
  for (const [name, set, why] of cases) {
    const f = fixture();
    set(f);
    const r = await f.run({ framing: BRIEF });
    expect({ name, topic: r.topic, named_by: r.named_by }).toEqual({ name, topic: "banner-hour-after", named_by: "fallback" });
    expect({ name, why: String(r.name_why) }).toEqual({ name, why: expect.stringContaining(why) });
    expect(f.wish("banner-hour-after")).toMatchObject({ want: "running" });
  }
});

test("codex and muse picks build their one-shot argv; codex's answer is read from its answer file", async () => {
  const f = fixture();
  f.roster("codex  gpt-5.4  ondemand");
  const r = await f.run({ framing: BRIEF });
  expect(r).toMatchObject({ topic: "banner-timeout-fix", named_by: "model", agent: "codex" });
  const a = f.argv()!;
  expect(a.slice(0, 2)).toEqual(["codex", "exec"]);
  expect(a[a.indexOf("--sandbox") + 1]).toBe("read-only");
  const cwd = "/tmp/empty";
  const codex = oneShotArgv("codex", { model: "m", effort: "low", prompt: "P", cwd })!;
  expect(codex).toEqual({ out: `${cwd}/.answer`, argv: ["codex", "exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral",
    "--model", "m", "--config", "model_reasoning_effort=low", "--output-last-message", `${cwd}/.answer`, "P"] });
  const muse = oneShotArgv("muse", { model: "m", effort: "low", prompt: "P", cwd })!;
  expect(muse).toEqual({ out: null, argv: ["muse", "exec", "--model", "m", "--workspace", cwd, "--reasoning-effort", "low",
    "--max-model-steps", "1", "--disable-shell", "--disable-write", "--disable-web-tools", "--disable-request-user-input", "P"] });
  const claude = oneShotArgv("claude", { model: "m", prompt: "P", cwd })!;
  expect(claude.argv).toEqual(["claude", "-p", "--model", "m", "--setting-sources", "user", "--tools", "", "--strict-mcp-config",
    "--disable-slash-commands", "--no-session-persistence", "--output-format", "text", "P"]);
  expect(oneShotArgv("gemini", { model: "m", prompt: "P", cwd })).toBeNull();
});

test("a name already taken by a squad row, a pending wish or another open squad-start gets -2", async () => {
  for (const take of ["row", "wish", "start"] as const) {
    const f = fixture();
    if (take === "row") f.s.upsert("squads", { project: "realp", topic: "banner-timeout-fix" }, { status: "closed", observed_at: T, updated_at: T });
    if (take === "wish") f.s.want("squad", "realp/banner-timeout-fix", "running", { payload: { repo: "realp" }, by: "test" });
    if (take === "start") f.file({ framing: "another brief", slug: "banner-timeout-fix" });
    expect({ take, topic: (await f.run({ framing: BRIEF })).topic }).toEqual({ take, topic: "banner-timeout-fix-2" });
  }
});

test("the operator's slug skips the call; the wish carries framing, type, autonomy, backend and start", async () => {
  const f = fixture();
  expect(await f.run({ framing: BRIEF, slug: "my-slug", type: "testing", autonomy: "lfg", backend: "orca", start: "investigate" }))
    .toMatchObject({ ok: true, topic: "my-slug", named_by: "operator", agent: null });
  expect(f.argv()).toBeNull();
  expect(f.wish("my-slug")!.payload).toMatchObject({ framing: BRIEF, type: "testing", autonomy: "lfg", backend: "orca", start: "investigate", repo: "realp" });
  // auto (the board sends no start) writes none.
  await f.run({ framing: "second brief", slug: "no-start" });
  expect(f.wish("no-start")!.payload).not.toHaveProperty("start");
  // A taken operator slug fails the request (the board refuses it first).
  expect(await f.run({ framing: "third brief", slug: "my-slug" })).toEqual({ ok: false, error: "squad my-slug already exists in realp" });
});

test("the Studio's handle is the wish's from; with no Studio there is none", async () => {
  const f = fixture();
  await f.run({ framing: BRIEF, slug: "no-studio" });
  expect(f.wish("no-studio")!.payload).not.toHaveProperty("from");
  f.s.upsert("members", { project: "realp", squad: "_studio", role: "studio" }, { handle: "term_studio1", wt: "/wt/studio", observed_at: T, updated_at: T });
  await f.run({ framing: "another", slug: "with-studio" });
  expect(f.wish("with-studio")!.payload.from).toBe("term_studio1");
});

test("an image gone from chat-files/_start fails the request, naming it; a replay of a done request does nothing", async () => {
  const f = fixture();
  const name = "0123456789abcdef.png";
  expect(await f.run({ framing: BRIEF, slug: "img", files: [name] })).toEqual({ ok: false, error: `image ${name} is gone — attach it again` });
  expect(f.wish("img")).toBeNull();
  const id = f.file({ framing: "ok", slug: "once" });
  const a = f.action(id);
  await squadStart.exec(a, f.x());
  expect(await squadStart.exec(a, f.x())).toEqual({ done: true, result: "already done" });
  expect(readFileSync(join(f.s.root, "realp", "framings", `board-start-${id}.md`), "utf8")).toBe("ok");
});

test("markdown-file-upload-support U1 (D7): a gone .md fails the strict start with `file <name> is gone`", async () => {
  const f = fixture();
  const name = "0123456789abcdef-spec.md";
  expect(await f.run({ framing: BRIEF, slug: "md", files: [name] })).toEqual({ ok: false, error: `file ${name} is gone — attach it again` });
  expect(f.wish("md")).toBeNull();
});

test("squad-start is a background kind: one tick dispatches it, the drain finishes the request", async () => {
  expect(BACKGROUND_KINDS.has("squad-start")).toBe(true);
  const f = fixture();
  const id = f.file({ framing: BRIEF });
  const act = new LoopActuator({ fulfillers: [squadStart as any], orca: new FakeOrca() as any });
  const loop = new Loop(f.s, { observers: [], reconcilers: [squadStart as any] }, act, { projects: () => ["realp"] });
  loop.boot(T);
  await loop.tick(T);
  await act.drain();
  const r = f.s.db.query("SELECT done_at, result FROM requests WHERE id = ?").get(id) as Row;
  expect(r.done_at).not.toBeNull();
  expect(JSON.parse(String(r.result))).toMatchObject({ ok: true, named_by: expect.stringMatching(/^(model|fallback)$/) });
});

test("names: the answer's one line only, the fallback skips stop words, -2 -3 past taken ones", () => {
  expect(parseName("`Banner-Fix`.")).toBe("banner-fix");
  expect(parseName("banner-fix\nmore")).toBeNull();
  expect(parseName("rm -rf /")).toBeNull();
  expect(fallbackName("Why does the banner stay an hour?")).toBe("banner-hour");
  expect(fallbackName("the of and")).toBe("squad");
  expect(freeName("x-y", new Set(["x-y", "x-y-2"]))).toBe("x-y-3");
});

// --- squad-proposal-handoff U2: a start that answers a proposal ------------------------------------------------------
const LEAD_WT = "0a1b2c3d-0000-4000-8000-00000000e1a0::/w/ds-realp-lead", THINKER_WT = "0a1b2c3d-0000-4000-8000-00000000e1a0::/w/ds-realp-thinker";
// A testing squad `sq` whose Thinker proposed `fix-banner` (p1, also answering the Lead's open q-next), each question on its card.
function proposing() {
  const f = fixture();
  delete process.env.DS_SEND_ROLE;
  const entry = (id: string, wt: string) => ({ id, asker: "thinker", blocking: false, question: `${id}?`, since: "2026-12-02T10:00:00Z", card_wt: wt });
  const doc = { status: "waiting-on-you", type: "testing", repo: "realp",
    proposed_squads: [{ id: "p1", topic: "fix-banner", repo: "path:/fake", framing: "Fix the banner", status: "proposed", since: "2026-12-02T10:00:00Z", answers: "q-next" }],
    waiting_on_you: [entry("p1", THINKER_WT), entry("q-next", LEAD_WT)] };
  f.s.db.run("INSERT INTO squads (project, topic, status, repo, lead_wt, observed_at, updated_at, doc) VALUES ('realp', 'sq', 'waiting-on-you', 'realp', ?, 1, 1, ?)",
    [LEAD_WT, JSON.stringify(doc)]);
  for (const e of doc.waiting_on_you) ask(f.s, "realp", "sq", e);
  writeFileSync(join(f.s.root, "realp", "squads", "sq.json"), JSON.stringify(doc));
  const proposal = () => (JSON.parse(String((f.s.db.query("SELECT doc FROM squads WHERE project = 'realp' AND topic = 'sq'").get() as Row).doc)).proposed_squads as Row[])[0];
  const q = (id: string) => f.s.db.query("SELECT status, answer, answered_via FROM questions WHERE project = 'realp' AND squad = 'sq' AND id = ? ORDER BY seq DESC LIMIT 1").get(id) as Row;
  const sent = () => f.s.db.query("SELECT project, squad, to_role, from_role, subject, body FROM messages ORDER BY id").all() as Row[];
  return { ...f, proposal, q, sent, ref: { topic: "sq", id: "p1" } };
}

test("a start with a proposal ref: the squad starts, the proposal is spawned as its topic, both questions answered, one Lead message", async () => {
  const f = proposing();
  expect(await f.run({ framing: "Fix the banner", slug: "fix-banner", proposal: f.ref }))
    .toMatchObject({ ok: true, topic: "fix-banner", proposal: f.ref });
  expect(f.wish("fix-banner")).toMatchObject({ want: "running", by: "board" });
  expect(f.proposal()).toMatchObject({ id: "p1", status: "spawned", spawned_as: "fix-banner" });
  for (const id of ["p1", "q-next"]) expect(f.q(id)).toEqual({ status: "answered", answer: "started squad fix-banner", answered_via: "board" });
  const doc = JSON.parse(String((f.s.db.query("SELECT doc FROM squads WHERE project = 'realp' AND topic = 'sq'").get() as Row).doc));
  expect({ status: doc.status, waiting: doc.waiting_on_you }).toEqual({ status: "running", waiting: [] });
  // After the commit: the JSON export, both cards' NEEDS YOU notes, one message to the Lead.
  expect(JSON.parse(readFileSync(join(f.s.root, "realp", "squads", "sq.json"), "utf8")).proposed_squads[0].status).toBe("spawned");
  expect(f.pings.sort()).toEqual([["ping", LEAD_WT, ""], ["ping", THINKER_WT, ""]].sort());
  expect(f.sent()).toEqual([{ project: "realp", squad: "sq", to_role: "lead", from_role: "operator", subject: "proposal p1 started", body: "proposal p1 started as fix-banner" }]);
  const ev = f.s.db.query("SELECT payload FROM events WHERE kind = 'squad_start' ORDER BY id DESC LIMIT 1").get() as Row;
  expect(JSON.parse(String(ev.payload))).toMatchObject({ ok: true, topic: "fix-banner", told: true });
});

test("a suspended squad's proposal starts: ok, told, one message row waiting for its Lead", async () => {
  const f = proposing();
  f.s.db.run("UPDATE squads SET status = 'suspended', doc = json_set(doc, '$.status', 'suspended') WHERE project = 'realp' AND topic = 'sq'");
  expect(await f.run({ framing: "Fix the banner", slug: "fix-banner", proposal: f.ref })).toMatchObject({ ok: true, topic: "fix-banner" });
  expect(f.proposal()).toMatchObject({ status: "spawned", spawned_as: "fix-banner" });
  expect(f.sent()).toEqual([{ project: "realp", squad: "sq", to_role: "lead", from_role: "operator", subject: "proposal p1 started", body: "proposal p1 started as fix-banner" }]);
  const ev = f.s.db.query("SELECT payload FROM events WHERE kind = 'squad_start' ORDER BY id DESC LIMIT 1").get() as Row;
  expect(JSON.parse(String(ev.payload))).toMatchObject({ ok: true, told: true });
});

test("a model-named start with a ref marks the proposal with the name it got; an MCP start answers as mcp:<client>", async () => {
  const f = proposing();
  expect(await f.run({ framing: "Fix the banner", proposal: f.ref, by: "mcp:test" })).toMatchObject({ ok: true, topic: "banner-timeout-fix" });
  expect(f.proposal()).toMatchObject({ status: "spawned", spawned_as: "banner-timeout-fix" });
  expect(f.q("p1")).toMatchObject({ answered_via: "mcp:test" });
});

test("a proposal dismissed between filing and fulfilling fails the request: no squad, nothing marked, no message", async () => {
  const f = proposing();
  const id = f.file({ framing: "Fix the banner", slug: "fix-banner", proposal: f.ref });
  writeSquadDoc(f.s, "realp", "sq", (d) => setProposal(d, "p1", "dismissed", { why: "not now" }), { cmd: "test", args: [] });
  const o: any = await squadStart.exec(f.action(id), f.x());
  expect(o).toEqual({ done: true, result: "failed: proposal p1 is already dismissed" });
  expect(JSON.parse(String((f.s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as Row).result))).toEqual({ ok: false, error: "proposal p1 is already dismissed" });
  expect(f.wish("fix-banner")).toBeNull();
  expect(f.q("p1").status).toBe("open");
  expect(f.sent()).toEqual([]);
  // A proposal that is gone altogether fails the same way.
  expect(await f.run({ framing: "other", slug: "other", proposal: { topic: "sq", id: "nope" } })).toEqual({ ok: false, error: "squad sq has no proposal nope" });
});

test("a replay after the commit marks nothing twice and sends no second message; a message that cannot be written still starts the squad", async () => {
  const f = proposing();
  const id = f.file({ framing: "Fix the banner", slug: "fix-banner", proposal: f.ref });
  await squadStart.exec(f.action(id), f.x());
  expect(await squadStart.exec(f.action(id), f.x())).toEqual({ done: true, result: "already done" });
  expect(f.sent().length).toBe(1);
  expect((f.s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'question_answered' AND squad = 'sq' AND json_extract(payload, '$.id') = 'p1'").get() as Row).n).toBe(1);
  // A second start of the same proposal (the board refuses it first) fails in the fulfiller too.
  expect(await f.run({ framing: "again", slug: "again", proposal: f.ref })).toEqual({ ok: false, error: "proposal p1 is already spawned" });

  const g = proposing();
  g.s.db.run("CREATE TRIGGER no_mail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'no mail today'); END");
  expect(await g.run({ framing: "Fix the banner", slug: "fix-banner", proposal: g.ref })).toMatchObject({ ok: true, topic: "fix-banner", told: false, told_why: "no mail today" });
  expect(g.proposal().status).toBe("spawned");
  const ev = g.s.db.query("SELECT payload FROM events WHERE kind = 'squad_start' ORDER BY id DESC LIMIT 1").get() as Row;
  expect(JSON.parse(String(ev.payload))).toMatchObject({ ok: true, told: false });
});

// squad-proposal-handoff U10: a project-level proposal (an MCP client's), ref {topic: "", id}.
test("a start with a project-level ref marks the row spawned as the topic, tells no Lead and pings no card; a second start fails", async () => {
  const f = fixture();
  expect(fileProjectProposal(f.s, "realp", { framing: "Fix the banner", slug: "fix-banner" }, "mcp:hermes")).toMatchObject({ id: "c1" });
  const ref = { topic: "", id: "c1" };
  const r = await f.run({ framing: "Fix the banner", slug: "fix-banner", proposal: ref });
  expect(r).toMatchObject({ ok: true, topic: "fix-banner", proposal: ref });
  expect(r).not.toHaveProperty("told");
  expect(f.wish("fix-banner")).toMatchObject({ want: "running", by: "board" });
  expect(projectProposal(f.s.db, "realp", "c1")).toMatchObject({ status: "spawned", spawned_as: "fix-banner" });
  expect(f.s.db.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
  expect(f.pings).toEqual([]);
  expect(await f.run({ framing: "again", slug: "again", proposal: ref })).toEqual({ ok: false, error: "proposal c1 is already spawned" });
  expect(f.wish("again")).toBeNull();
});

// proposal-home U2: a project-level proposal filed by a squad of another project tells that squad's Lead.
test("a start of a squad source's project proposal sends one message to the filing Lead, also on a replay", async () => {
  const f = fixture();
  delete process.env.DS_SEND_ROLE;
  fileProjectProposal(f.s, "realp", { framing: "Fix the banner", slug: "fix-banner" }, "squad:other/sq:thinker");
  const ref = { topic: "", id: "c1" };
  const id = f.file({ framing: "Fix the banner", slug: "fix-banner", proposal: ref });
  await squadStart.exec(f.action(id), f.x());
  expect(await squadStart.exec(f.action(id), f.x())).toEqual({ done: true, result: "already done" });
  expect(JSON.parse(String((f.s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as Row).result))).toMatchObject({ ok: true, topic: "fix-banner", told: true });
  expect(f.s.db.query("SELECT project, squad, to_role, from_role, subject, body FROM messages ORDER BY id").all() as Row[])
    .toEqual([{ project: "other", squad: "sq", to_role: "lead", from_role: "operator", subject: "proposal c1 started", body: "proposal c1 on realp's board started as fix-banner" }]);
  expect(f.pings).toEqual([]);
});

test("a project-level ref: dismissed or gone fails the start with no squad; an mcp start with it is refused", async () => {
  const f = fixture();
  fileProjectProposal(f.s, "realp", { framing: "Fix the banner" }, "mcp:hermes");
  const id = f.file({ framing: "Fix the banner", slug: "fix-banner", proposal: { topic: "", id: "c1" } });
  dismissProjectProposal(f.s, "realp", "c1", "not now");
  expect(await squadStart.exec(f.action(id), f.x())).toEqual({ done: true, result: "failed: proposal c1 is already dismissed" });
  expect(f.wish("fix-banner")).toBeNull();
  expect(await f.run({ framing: "other", slug: "other", proposal: { topic: "", id: "c7" } })).toEqual({ ok: false, error: "project realp has no proposal c7" });
  fileProjectProposal(f.s, "realp", { framing: "Second" }, "mcp:hermes");
  expect(await f.run({ framing: "Second", slug: "second", proposal: { topic: "", id: "c2" }, by: "mcp:hermes" }))
    .toEqual({ ok: false, error: "proposal c2 is the project's own proposal: only the board's Start box starts it" });
  expect(projectProposal(f.s.db, "realp", "c2")!.status).toBe("proposed");
  expect(f.wish("second")).toBeNull();
});
