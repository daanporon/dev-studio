// hot-queries.test.ts — U242: the loop's per-member queries on events, orca_calls and episodes use an
// index. A statement that goes back to a full scan of one of them fails here. The statements are the
// code's own where the code exposes them (lock() is run with a spy on the db) and listed here otherwise.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Glob } from "bun";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lock } from "../../bin/loop/squad/member-state.ts";
import { ANSWERED_BY, WAITING } from "../../bin/loop/messages/messages.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";

const ROOT = join(import.meta.dir, "..", "..");
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function fresh(): Store { const d = mkdtempSync(join(tmpdir(), "zzhotq-")); temps.push(d); const s = open(d); stores.push(s); return s; }

const GUARDED = ["events", "orca_calls", "episodes", "observed_prs", "requests"];
// Statements as the code runs them; `from` names the file that holds the text, checked below.
const HOT: { from: string; sql: string; args: unknown[]; probe?: string }[] = [
  { from: "bin/loop/reconcilers/members.ts", sql: "SELECT payload FROM events WHERE kind = 'member_rebound' AND project = ? AND squad = ? AND member = ? ORDER BY id", args: ["p", "s", "w"] },
  { from: "bin/loop/reconcilers/members.ts", sql: "SELECT 1 FROM events WHERE kind = ? AND project = ? AND squad = ? AND member = ? AND payload LIKE ?", args: ["member_rebound", "p", "s", "w", "%x%"] },
  { from: "bin/loop/reconcilers/members.ts", sql: "SELECT payload FROM events WHERE kind = ? AND project = ? AND squad = ? AND member = ? AND payload LIKE ? ORDER BY id", args: ["member_rebound", "p", "s", "w", "%x%"] },
  { from: "bin/loop/reconcilers/members.ts", sql: "SELECT key FROM orca_calls WHERE project = ? AND member = ? AND key LIKE 'rebind-fence:%' GROUP BY key\n    HAVING SUM(state = 'completed') = 0 ORDER BY MIN(id)", args: ["p", "w"] },
  { from: "bin/loop/fulfil/rebind.ts", sql: "SELECT 1 FROM events WHERE kind = 'member_rebound' AND member = ? AND payload LIKE ?", args: ["w", "%x%"] },
  // loop-tick-8s U1: the episodes, observed_prs and requests lookups of the tick (migration 0056).
  { from: "bin/loop/capacity/pick.ts", sql: "WHERE e.kind = ? AND e.state = 'reserved' AND e.ended_at > ?", args: ["fallback-reserve", 1], probe: "SELECT e.*, m.id AS mid FROM episodes e JOIN members m ON 'member:' || m.id = e.subject WHERE e.kind = ? AND e.state = 'reserved' AND e.ended_at > ?" },
  { from: "bin/loop/capacity/pick.ts", sql: "SELECT subject, state, ended_at FROM episodes WHERE kind = 'account' AND ended_at > ?", args: [1] },
  { from: "bin/loop/observers/github.ts", sql: "SELECT * FROM episodes WHERE kind = ? AND ended_at IS NULL ORDER BY id", args: ["read-failing"] },
  { from: "bin/loop/observers/disk-usage.ts", sql: "SELECT 1 FROM episodes WHERE kind = ? AND ended_at IS NULL LIMIT 1", args: ["disk-pressure"] },
  { from: "bin/loop/reconcilers/lifecycle.ts", sql: "SELECT 1 FROM observed_prs WHERE project = ? AND repo = ? AND head = ? AND state = 'MERGED'", args: ["p", "r", "h"] },
  { from: "bin/loop/reconcilers/lifecycle.ts", sql: "SELECT MAX(pr) AS n FROM observed_prs WHERE project = ? AND repo = ? AND head = ? AND state = 'OPEN' AND gone_at IS NULL AND pr IS NOT ?", args: ["p", "r", "h", 1] },
  { from: "bin/loop/reconcilers/lifecycle.ts", sql: "SELECT 1 FROM requests WHERE project = ? AND squad = ? AND kind = 'finish-unit' AND done_at IS NOT NULL AND key LIKE ?", args: ["p", "s", "%x%"] },
  // ds-doctor U13: the board reads these every 5 s on a table that never loses a row.
  { from: "bin/board/board-data.ts", sql: "SELECT id, payload, result, done_at FROM requests WHERE project IS NULL AND squad IS NULL AND kind = 'doctor' AND done_at IS NOT NULL AND id < ? ORDER BY id DESC LIMIT 20", args: [1000] },
  { from: "bin/board/board-data.ts", sql: "SELECT id, created_at FROM requests WHERE project IS NULL AND squad IS NULL AND kind = 'doctor' AND done_at IS NULL AND json_extract(payload, '$.host') IS NULL ORDER BY id DESC LIMIT 1", args: [] },
  { from: "bin/board/board-server.ts", sql: "SELECT id FROM requests WHERE project IS NULL AND squad IS NULL AND kind = 'doctor' AND done_at IS NULL AND created_at > ? AND json_extract(payload, '$.host') IS NULL ORDER BY id DESC LIMIT 1", args: [1] },
];

// The lookups the tick repeats per member, each with the index of migration 0084 it
// must use. `code` is the text as the source holds it, where the statement is built at run time.
const INDEXED: { index: string; from: string; sql: string; args: unknown[]; code?: string }[] = [
  { index: "deliveries_member_at", from: "bin/loop/reconcilers/liveness.ts", sql: "SELECT MAX(at) AS at FROM deliveries WHERE project = ? AND member = ?", args: ["p", "w"] },
  { index: "deliveries_member_open", from: "bin/loop/reconcilers/liveness.ts", sql: "SELECT * FROM deliveries WHERE project = ? AND member = ? AND state = 'accepted' ORDER BY id", args: ["p", "w"] },
  { index: "deliveries_member_open", from: "bin/loop/reconcilers/phases.ts", sql: "SELECT COUNT(*) AS n FROM deliveries WHERE project = ? AND member = ? AND state = 'accepted'", args: ["p", "w"] },
  { index: "deliveries_member_open", from: "bin/loop/squad/member-ready.ts", sql: "SELECT 1 FROM deliveries WHERE project = ? AND member = ? AND state = 'accepted' LIMIT 1", args: ["p", "w"] },
  { index: "deliveries_member_open", from: "bin/loop/core/decide.ts", sql: "SELECT 1 FROM deliveries WHERE project = ? AND member = ? AND state = 'accepted' LIMIT 1", args: ["p", "w"] },
  { index: "messages_reply_to", from: "bin/loop/messages/messages.ts", sql: `SELECT m.id, ${ANSWERED_BY} AS by FROM messages m WHERE m.id = ?`, args: [1], code: "WHERE an.reply_to = m.id OR (an.id > m.id" },
  { index: "messages_reply_to", from: "bin/loop/messages/messages.ts", sql: "SELECT * FROM messages WHERE reply_to = ? AND kind = 'reply' ORDER BY id LIMIT 1", args: [1] },
  { index: "messages_needs_reply", from: "bin/loop/reconcilers/messages.ts", sql: `SELECT * FROM messages m WHERE m.project = ? AND ${WAITING} AND NOT (m.kind = 'question' AND m.from_role = 'operator') AND m.sent_at <= ? ORDER BY m.id`, args: ["p", 100],
    code: "SELECT * FROM messages m WHERE m.project = ? AND ${WAITING} AND NOT (m.kind = 'question' AND m.from_role = 'operator') AND m.sent_at <= ? ORDER BY m.id" },
  { index: "observed_terminals_open", from: "bin/loop/squad/cancel.ts", sql: "SELECT handle, observed_at FROM observed_terminals WHERE project = ? AND wt = ? AND gone_at IS NULL ORDER BY handle", args: ["p", "w"] },
  { index: "members_limited", from: "bin/loop/capacity/pick.ts", sql: "SELECT account, limited_until FROM members WHERE agent = ? AND account IS NOT NULL AND limited_until > ? AND COALESCE(status, '') NOT IN ('gone', 'closed')", args: ["claude", 100] },
  { index: "units_builder_wt", from: "bin/loop/squad/cancel.ts", sql: "SELECT 1 FROM units WHERE builder_wt = ? AND NOT (project = ? AND squad = ? AND slug = ?) AND status != 'cancelled'", args: ["w", "p", "s", "u"] },
];

function plan(s: Store, sql: string, args: unknown[]): string[] {
  return (s.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])) as { detail: string }[]).map((r) => r.detail);
}
const scans = (lines: string[]) => lines.filter((l) => GUARDED.some((t) => new RegExp(`^SCAN (TABLE )?${t}\\b(?! USING)`).test(l.trim())));

test("each hot statement is still in the code it is taken from", () => {
  for (const h of HOT) expect(readFileSync(join(ROOT, h.from), "utf8").replace(/\s+/g, " ")).toContain(h.sql.replace(/\s+/g, " "));
});

test("no hot statement scans events, orca_calls or episodes", () => {
  const s = fresh();
  for (const h of HOT) expect({ sql: h.sql, scans: scans(plan(s, h.probe ?? h.sql, h.args)) }).toEqual({ sql: h.sql, scans: [] });
});

test("the per-member events and fence lookups use the new indexes, not events_kind_at's whole kind", () => {
  const s = fresh();
  for (const h of HOT.slice(0, 3)) expect(plan(s, h.sql, h.args).join(" ")).toContain("events_kind_member");
  expect(plan(s, HOT[3].sql, HOT[3].args).join(" ")).toContain("orca_calls_member_key");
});

test("member-state lock() reads orca_calls and episodes through an index", () => {
  const s = fresh(), seen: string[] = [];
  const real = s.db.query.bind(s.db);
  (s.db as { query: unknown }).query = (sql: string) => { seen.push(sql); return real(sql); };
  lock(s, { id: 1, project: "p", squad: "s", role: "builder", suffix: "", wt: "w" });
  (s.db as { query: unknown }).query = real;
  expect(seen.length).toBeGreaterThanOrEqual(2);
  for (const sql of seen) {
    const lines = plan(s, sql, sql.split("?").slice(1).map(() => "x"));
    expect({ sql, scans: scans(lines) }).toEqual({ sql, scans: [] });
  }
});

test("the per-member lookups on members and units use their index", () => {
  const s = fresh();
  expect(plan(s, "SELECT MIN(since) AS s FROM members WHERE project = ? AND wt = ? AND since IS NOT NULL", ["p", "w"]).join(" ")).toContain("members_project_wt");
  expect(plan(s, "SELECT 1 FROM units WHERE project = ? AND squad = ? AND builder_wt = ? AND status = 'cancelled'", ["p", "s", "w"]).join(" ")).toMatch(/units_project_wt|sqlite_autoindex_units/);
});

test("the tick's episodes, observed_prs and requests lookups use their new index, never an automatic one", () => {
  const s = fresh();
  // The planner only prefers (project, repo, head) over observed_prs_repo once it has stats: many PRs per repo, one per head.
  for (let i = 0; i < 300; i++) s.db.query("INSERT INTO observed_prs (project, ref, pr, state, observed_at, repo, head) VALUES ('p', ?, ?, 'MERGED', 1, ?, ?)").run(`r#${i}`, i, `o/r${i % 2}`, `b${i}`);
  s.db.exec("ANALYZE observed_prs");
  const want: [number, string][] = [[5, "episodes_kind"], [6, "episodes_kind"], [7, "episodes_kind"], [8, "episodes_kind"], [9, "observed_prs_head"], [10, "observed_prs_head"], [11, "requests_squad_kind"]];
  for (const [i, idx] of want) {
    const h = HOT[i], lines = plan(s, h.probe ?? h.sql, h.args).join(" ");
    expect({ sql: h.sql, lines }).toEqual({ sql: h.sql, lines: expect.stringContaining(idx) });
    expect(lines).not.toContain("AUTOMATIC");
  }
});

test("each indexed statement is still in the code it is taken from", () => {
  for (const h of INDEXED) expect(readFileSync(join(ROOT, h.from), "utf8").replace(/\s+/g, " ")).toContain((h.code ?? h.sql).replace(/\s+/g, " "));
});

test("the tick's per-member lookups use their index of migration 0084", () => {
  const s = fresh();
  for (const h of INDEXED) expect({ sql: h.sql, lines: plan(s, h.sql, h.args).join(" ") }).toEqual({ sql: h.sql, lines: expect.stringContaining(h.index) });
});

test("the indexes of migration 0084 do not change what those lookups return", () => {
  const s = fresh(), run = (sql: string) => s.db.exec(sql);
  // Rows on both sides of every filter: a reply, a later answer, an open question, gone and open terminals, and so on.
  run(`INSERT INTO deliveries (project, member, kind, text, tries, state, at) VALUES
    ('p', 'w', 'poke', 't', 0, 'accepted', 5), ('p', 'w', 'poke', 't', 0, 'accepted', 9), ('p', 'x', 'poke', 't', 0, 'accepted', 20)`);
  run(`INSERT INTO members (project, squad, role, suffix, wt, agent, account, limited_until, status, observed_at, updated_at) VALUES
    ('p', 's', 'lead', '', 'w', 'claude', 'a', 500, 'working', 1, 1), ('p', 's', 'builder', '', 'b', 'claude', 'b', 50, 'working', 1, 1),
    ('p', 's', 'thinker', '', 't', 'claude', 'c', 500, 'gone', 1, 1)`);
  // Message 1 is answered by the reply to it, message 3 is still open.
  run(`INSERT INTO messages (id, key, project, squad, to_role, subject, body, from_project, from_squad, from_role, kind, needs_reply, reply_to, sent_at) VALUES
    (1, 'k1', 'p', 's', 'lead', 'q', 'b', 'p', 's', 'builder', 'question', 1, NULL, 1),
    (2, 'k2', 'p', 's', 'builder', 'a', 'b', 'p', 's', 'lead', 'reply', 0, 1, 2),
    (3, 'k3', 'p', 's', 'lead', 'q', 'b', NULL, NULL, 'loop', 'question', 1, NULL, 3)`);
  run("INSERT INTO observed_terminals (project, handle, wt, observed_at, gone_at) VALUES ('p', 'h2', 'w', 1, NULL), ('p', 'h1', 'w', 2, NULL), ('p', 'h0', 'w', 3, 4)");
  run("INSERT INTO units (project, squad, slug, builder_wt, status, observed_at, updated_at) VALUES ('p', 's', 'u', 'w', 'dispatched', 1, 1), ('p', 's', 'v', 'w', 'dispatched', 1, 1)");
  const read = () => INDEXED.map((h) => s.db.query(h.sql).all(...(h.args as never[])));
  const indexed = read();
  for (const rows of indexed) expect(rows.length).toBeGreaterThan(0);
  for (const index of new Set(INDEXED.map((h) => h.index))) run(`DROP INDEX ${index}`);
  expect(read()).toEqual(indexed);
});

// loop-tick-8s U2: every static SQL string of bin/loop is EXPLAINed on a freshly migrated db. A plan with an
// AUTOMATIC index, or a SCAN of a growing table that uses no index (a partial index shows as `SCAN … USING
// INDEX` and passes), fails and names the file, line and plan. A string built at run time cannot be
// EXPLAINed: it is skipped and counted.
const GROWING = ["events", "episodes", "orca_calls", "requests", "messages", "observed_prs", "deliveries"];
const norm = (q: string) => q.replace(/\s+/g, " ").trim();
// Statements that may scan, by file and the start of their text (a line number drifts), each with its reason.
const ALLOW: { file: string; sql: string; why: string }[] = [];

type Found = { file: string; line: number; sql: string };
function staticSql(): { found: Found[]; skipped: number } {
  const found: Found[] = []; let skipped = 0;
  for (const file of new Glob("bin/loop/**/*.ts").scanSync(ROOT)) {
    const src = readFileSync(join(ROOT, file), "utf8");
    const re = /\.(?:query|prepare)(?:<[^>]*>)?\(\s*(["'`])/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      const quote = m[1]; let out = "", dynamic = false;
      for (let i = re.lastIndex; i < src.length; i++) {
        const c = src[i];
        if (c === "\\") { out += src[i + 1]; i++; continue; }
        if (c === quote) break;
        if (quote === "`" && c === "$" && src[i + 1] === "{") { dynamic = true; break; }
        out += c;
      }
      if (dynamic) { skipped++; continue; }
      found.push({ file, line: src.slice(0, m.index).split("\n").length, sql: out });
    }
  }
  return { found, skipped };
}

test("no static statement in bin/loop uses an automatic index or scans a growing table", () => {
  const s = fresh(), { found, skipped } = staticSql();
  expect(found.length).toBeGreaterThan(300); // the scan still finds the code's statements
  const bad: string[] = [], used = new Set<number>();
  for (const f of found) {
    let lines: string[];
    try { lines = plan(s, f.sql, []); } catch { continue; } // not one statement on its own (a fragment, a pragma)
    const hit = lines.filter((l) => /AUTOMATIC/.test(l) || GROWING.some((t) => new RegExp(`^SCAN (TABLE )?${t}\\b(?! USING)`).test(l.trim())));
    if (!hit.length) continue;
    const a = ALLOW.findIndex((x) => x.file === f.file && norm(f.sql).startsWith(x.sql));
    if (a >= 0) used.add(a); else bad.push(`${f.file}:${f.line}: ${hit.join(" | ")}\n    ${norm(f.sql).slice(0, 160)}`);
  }
  expect(bad).toEqual([]);
  expect(ALLOW.filter((_, i) => !used.has(i)).map((x) => x.sql)).toEqual([]); // a stale allow entry fails too
  console.log(`hot-queries: ${found.length} static statements checked, ${skipped} built at run time skipped`);
});
