// review-steering.ts — `ds review-input`'s host-wide facts: where the operator had to steer and what
// the tokens bought, for all projects, each beside the window before (same length, ending where this
// one starts). It counts and lists, and judges nothing. bin/commands/review-input.ts prints them for the project
// `dev_studio_review` names.
import type { Row, Store } from "../core/store.ts";
import { spentOf, type TokenRow } from "../reconcilers/tokens.ts";
import { tokens } from "../../commands/briefing-input.ts";

export const STEER_CAP = { chats: 200, chat: 300, overruled: 60, field: 120, dismissed: 20, squads: 10 } as const;
// The row a request with no project (a host-wide board action) is counted under.
const HOST_ROW = "(host)";

type Chat = { squad: string; role: string; at: number; text: string };
type Overruled = { title: string; suggestion: string; answer: string };
export type Steering = {
  // `total` counts every project; each project lists its newest, grouped by squad and role.
  chats: { total: number; before: { project: string; count: number }[]; projects: { project: string; total: number; items: Chat[] }[] };
  overruled: { total: number; projects: { project: string; total: number; items: Overruled[] }[] };
  answered: { project: string; via: Record<string, number> }[];
  dismissed: { total: number; projects: { project: string; total: number; ids: string[] }[] };
  actions: { project: string; kinds: Record<string, number> }[];
};

// The two daily-brief snapshots a window's spend is read from, by their dates.
type Span = { from: string; to: string };
export type Spend = {
  projects: { project: string; tokens: number | null; span: Span | null; before: number | null; before_span: Span | null;
    squads: { squad: string; tokens: number; before: number | null }[] }[];
  roles: { role: string; tokens: number }[];
  models: { model: string; tokens: number }[];
};

const obj = (s: unknown): Row => { try { const v = JSON.parse(String(s ?? "{}")); return v && typeof v === "object" && !Array.isArray(v) ? v as Row : {}; } catch { return {}; } };
const clip = (s: unknown, max: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > max ? t.slice(0, max - 1) + "…" : t; };
const count = (into: Record<string, number>, key: string) => { into[key] = (into[key] ?? 0) + 1; };
function grouped<T>(rows: T[], key: (r: T) => string): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return [...out].sort(([a], [b]) => a.localeCompare(b));
}
const sum = <T>(xs: T[], n: (x: T) => number) => xs.reduce((a, x) => a + n(x), 0);

export function steering(s: Store, projects: string[], since: number, until: number): Steering {
  const q = (sql: string, ...a: (string | number)[]) => s.db.query(sql).all(...a) as Row[];
  const mine = new Set(projects);
  const scoped = (rows: Row[]) => rows.filter((r) => mine.has(String(r.project)));
  const board = (from: number, to: number) => q("SELECT id, project, squad, member, kind, payload, result, created_at FROM requests WHERE requested_by = 'board' AND created_at >= ? AND created_at <= ? ORDER BY created_at, id", from, to)
    .filter((r) => r.project == null || mine.has(String(r.project)));
  const now = board(since, until);

  const roles = new Map(q("SELECT wt, role FROM members").map((m) => [String(m.wt), String(m.role)]));
  const chats = now.filter((r) => r.kind === "chat").map((r) => ({ project: String(r.project ?? HOST_ROW), squad: String(r.squad ?? "-"),
    role: roles.get(String(r.member)) ?? "?", at: Number(r.created_at), text: clip(obj(r.payload).text, STEER_CAP.chat) }));
  const chatProjects = grouped(chats, (c) => c.project).map(([project, all]) => ({
    project, total: all.length,
    // Already oldest first: the newest are kept, then grouped.
    items: all.slice(-STEER_CAP.chats).sort((a, b) => a.squad.localeCompare(b.squad) || a.role.localeCompare(b.role) || a.at - b.at)
      .map(({ squad, role, at, text }) => ({ squad, role, at, text })),
  }));
  // The window before ends a second early, so a chat at `since` is counted once.
  const before = grouped(board(since - (until - since), since - 1).filter((r) => r.kind === "chat"), (r) => String(r.project ?? HOST_ROW))
    .map(([project, rows]) => ({ project, count: rows.length }));

  const answered = scoped(q("SELECT project, id, title, question, suggestion, answer, answered_via FROM questions WHERE status = 'answered' AND answered_at >= ? AND answered_at <= ? ORDER BY answered_at, seq", since, until));
  const differs = answered.filter((r) => {
    const suggestion = String(r.suggestion ?? "").trim().toLowerCase();
    return (r.answered_via === "board" || r.answered_via === "terminal") && !String(r.id).startsWith("picker-") && !!suggestion
      && !String(r.answer ?? "").trim().toLowerCase().includes(suggestion);
  });
  const overruled = grouped(differs, (r) => String(r.project)).map(([project, all]) => ({
    project, total: all.length,
    items: all.slice(-STEER_CAP.overruled).map((r) => ({ title: clip(r.title || r.question, STEER_CAP.field),
      suggestion: clip(r.suggestion, STEER_CAP.field), answer: clip(r.answer, STEER_CAP.field) })),
  }));
  const via = grouped(answered, (r) => String(r.project)).map(([project, rows]) => {
    const out: Record<string, number> = {};
    for (const r of rows) count(out, String(r.answered_via ?? "unknown"));
    return { project, via: out };
  });

  // A dismiss with an answer ("Mark read") answered its card; a refused one dismissed nothing.
  const bare = (r: Row) => r.kind === "dismiss" && !String(obj(r.payload).answer ?? "").trim() && obj(r.result).ok !== false;
  const dismissed = grouped(now.filter(bare), (r) => String(r.project ?? HOST_ROW)).map(([project, rows]) => ({
    project, total: rows.length, ids: rows.slice(-STEER_CAP.dismissed).map((r) => String(obj(r.payload).id ?? "?")),
  }));
  // Chats, answers and the dismissals above have their own parts.
  const actions = grouped(now.filter((r) => r.kind !== "chat" && r.kind !== "answer" && !bare(r)), (r) => String(r.project ?? HOST_ROW)).map(([project, rows]) => {
    const kinds: Record<string, number> = {};
    for (const r of rows) count(kinds, String(r.kind));
    return { project, kinds };
  });

  return {
    chats: { total: chats.length, before, projects: chatProjects },
    overruled: { total: differs.length, projects: overruled },
    answered: via,
    dismissed: { total: sum(dismissed, (d) => d.total), projects: dismissed },
    actions,
  };
}

type Snapshot = { id: number; date: string; at: number; spend: Record<string, number> };

// The squad totals each daily brief stored in its request (`spend`, since each squad started).
// `;` follows `:`, so the key range holds this label's briefs and reads them by the key's index.
function snapshots(s: Store, label: string): Snapshot[] {
  const pre = `briefing:${label}:`;
  return (s.db.query("SELECT id, key, payload, created_at FROM requests WHERE key >= ? AND key < ? ORDER BY id").all(pre, `briefing:${label};`) as Row[]).flatMap((r) => {
    const p = obj(r.payload);
    if (!p.spend || typeof p.spend !== "object") return [];
    return [{ id: Number(r.id), date: String(r.key).slice(pre.length), at: Number(p.until ?? r.created_at), spend: p.spend as Record<string, number> }];
  });
}

// Each squad's spend between the snapshots nearest the two edges; null when one snapshot is both.
function between(all: Snapshot[], from: number, to: number): { span: Span; squads: Map<string, number> } | null {
  const nearest = (edge: number) => all.reduce<Snapshot | null>((best, x) => (!best || Math.abs(x.at - edge) <= Math.abs(best.at - edge) ? x : best), null);
  const a = nearest(from), b = nearest(to);
  if (!a || !b || a.id === b.id) return null;
  const squads = new Map<string, number>();
  for (const [squad, total] of Object.entries(b.spend)) {
    const spent = Number(total) - Number(a.spend[squad] ?? 0);
    if (spent > 0) squads.set(squad, spent);
  }
  return { span: { from: a.date, to: b.date }, squads };
}

export function spend(s: Store, projects: string[], since: number, until: number): Spend {
  const out = projects.map((project) => {
    const all = snapshots(s, project);
    const now = between(all, since, until), before = between(all, since - (until - since), since);
    return {
      project,
      tokens: now ? sum([...now.squads.values()], (n) => n) : null, span: now?.span ?? null,
      before: before ? sum([...before.squads.values()], (n) => n) : null, before_span: before?.span ?? null,
      squads: [...now?.squads ?? []].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, STEER_CAP.squads)
        .map(([squad, n]) => ({ squad, tokens: n, before: before ? before.squads.get(squad) ?? 0 : null })),
    };
  });

  const roles = new Map<string, number>(), models = new Map<string, number>();
  for (const r of s.db.query("SELECT worker, role, model, input, cache_write, cache_read, output, cw_1h, cw_5m FROM observed_tokens WHERE model != '<synthetic>'").all() as ({ worker: string; role: string | null } & TokenRow)[]) {
    const role = r.worker.endsWith(":review") ? "builder review" : r.role || "?";
    const model = r.model || "?", n = spentOf(r);
    roles.set(role, (roles.get(role) ?? 0) + n);
    models.set(model, (models.get(model) ?? 0) + n);
  }
  const dearest = (m: Map<string, number>) => [...m].map(([k, n]) => [k, Math.trunc(n)] as const).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { projects: out, roles: dearest(roles).map(([role, tokens]) => ({ role, tokens })), models: dearest(models).map(([model, tokens]) => ({ model, tokens })) };
}

const showing = (total: number, shown: number) => (total > shown ? `${total}, showing ${shown}` : String(total));
const pairs = (r: Record<string, number>) => Object.entries(r).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([k, n]) => `${k} ×${n}`).join(", ");
const at = (e: number) => new Date(e * 1000).toISOString().slice(5, 16).replace("T", " ");

export function renderSpend(t: Spend): string[] {
  const L = ["## Tokens", "Weighted as the board counts them. Project and squad figures come from the daily briefs' snapshots (dates shown).", ""];
  const total = (n: number | null, span: Span | null) => (n === null || !span ? "no snapshot" : `${tokens(n)} (${span.from} → ${span.to})`);
  L.push("### Per project, and its dearest squads");
  if (!t.projects.length) L.push("- none");
  const bare = t.projects.filter((p) => !p.span && !p.before_span);
  for (const p of t.projects.filter((x) => !bare.includes(x))) {
    L.push(`- ${p.project}: ${total(p.tokens, p.span)}; window before: ${total(p.before, p.before_span)}`);
    for (const q of p.squads) L.push(`  - ${q.squad}: ${tokens(q.tokens)}; before: ${q.before === null ? "no snapshot" : tokens(q.before)}`);
  }
  if (bare.length) L.push(`- no snapshot: ${bare.map((p) => p.project).join(", ")}`);
  const lines = (xs: { name: string; tokens: number }[]) => (xs.length ? xs.map((x) => `- ${x.name}: ${tokens(x.tokens)}`) : ["- none"]);
  L.push("", "### Per role — the last 7 days only, no window before", ...lines(t.roles.map((r) => ({ name: r.role, tokens: r.tokens }))));
  L.push("", "### Per model — the last 7 days only, no window before", ...lines(t.models.map((m) => ({ name: m.model, tokens: m.tokens }))), "");
  return L;
}

export function renderSteering(x: Steering): string[] {
  const shown = sum(x.chats.projects, (p) => p.items.length);
  const L = ["## Where the operator steered", "", `### Board chats (${showing(x.chats.total, shown)})`,
    `- window before: ${x.chats.before.map((b) => `${b.project} ${b.count}`).join(", ") || "none"}`];
  for (const p of x.chats.projects) {
    L.push("", `#### ${p.project} (${showing(p.total, p.items.length)})`);
    let group = "";
    for (const c of p.items) {
      const head = `${c.squad} · ${c.role}`;
      if (head !== group) L.push(`- ${group = head}`);
      L.push(`  - ${at(c.at)} ${c.text}`);
    }
  }
  L.push("", `### Answers that differ from the suggestion (${showing(x.overruled.total, sum(x.overruled.projects, (p) => p.items.length))}) — matched by text, so some only word it differently`);
  if (!x.overruled.total) L.push("- none");
  for (const p of x.overruled.projects) {
    L.push(`#### ${p.project} (${showing(p.total, p.items.length)})`);
    for (const o of p.items) L.push(`- ${o.title} | suggested: ${o.suggestion} | answered: ${o.answer}`);
  }
  L.push("", `### Questions by how they were answered (${sum(x.answered, (a) => sum(Object.values(a.via), (n) => n))})`,
    ...(x.answered.length ? x.answered.map((a) => `- ${a.project}: ${pairs(a.via)}`) : ["- none"]));
  L.push("", `### Cards dismissed without an answer (${showing(x.dismissed.total, sum(x.dismissed.projects, (p) => p.ids.length))})`,
    ...(x.dismissed.projects.length ? x.dismissed.projects.map((p) => `- ${p.project} (${showing(p.total, p.ids.length)}): ${p.ids.join(", ")}`) : ["- none"]));
  L.push("", `### Other actions by hand on the board (${sum(x.actions, (a) => sum(Object.values(a.kinds), (n) => n))})`,
    ...(x.actions.length ? x.actions.map((a) => `- ${a.project}: ${pairs(a.kinds)}`) : ["- none"]), "");
  return L;
}
