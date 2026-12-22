// plan-lines.ts — the plan's unit-line grammar, pure (no side effects at load): `U<n> — <title> — deps: … — Tier: …`.
// `squad-state.ts` (register-plan) and the board's plan facts share it, so a plan the Thinker's approval shows
// counts the same units the Lead later registers. A bad line throws PlanLineError; register-plan turns it
// into its exit 1, planUnitFacts into null.

import { EXT_REF_FORMS, NO_REPO, parseExtRef } from "./ext-ref.ts";

export type UnitText = { about?: string; done?: string; check?: string; links?: string[] };
export type PlanUnit = { n: number; id: string; title: string; deps: string[]; ext: string[]; tier: string; held: boolean; blocks: string[]; lane: string | null; laneRule: string | null; person: boolean; text: UnitText };

export class PlanLineError extends Error {}
function fail(msg: string): never { throw new PlanLineError(msg); }
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());   // ascii_downcase, as squad-state.ts

// A line that starts a unit (a bullet is allowed); the same test register-plan uses to pick them.
export const UNIT_LINE = /^\s*(?:[-*]\s+)?U[0-9]+[a-z]?\s*(?:—|--)/;

export function parsePlanLine(n: number, line: string, service = "linear", repo?: string): PlanUnit {
  const m = line.match(/^\s*(?:[-*] )?(?<id>U[0-9]+[a-z]?) (?:—|--) (?<rest>[^\n]*)$/);
  if (!m?.groups) fail(`line ${n}: malformed unit line (want \`U<n> — <title> — deps: … — Tier: …\`): ${line}`);
  const id = m.groups.id;
  const f = { title: [] as string[], deps: null as string | null, ext: null as string | null, tier: null as string | null, held: false, blocks: null as string | null, lane: null as string | null, merge: null as string | null };
  for (const s of m.groups.rest.split(/ (?:—|--) /).map((x) => x.replace(/^\s+|\s+$/g, ""))) {
    if (/^deps\s*:/i.test(s)) {
      if (f.deps !== null) fail(`line ${n}: ${id} has two deps: fields`);
      f.deps = s.replace(/^deps\s*:\s*/i, "");
    } else if (/^ext[- ]?deps?\s*:/i.test(s)) {
      if (f.ext !== null) fail(`line ${n}: ${id} has two ext-deps: fields`);
      f.ext = s.replace(/^ext[- ]?deps?\s*:\s*/i, "");
    } else if (/^blocks\s*:/i.test(s)) {
      if (f.blocks !== null) fail(`line ${n}: ${id} has two blocks: fields`);
      f.blocks = s.replace(/^blocks\s*:\s*/i, "");
    } else if (/^tier\s*:/i.test(s)) {
      if (f.tier !== null) fail(`line ${n}: ${id} has two Tier: fields`);
      f.tier = s.replace(/^tier\s*:\s*/i, "");
    } else if (/^lane\s*:/i.test(s)) {
      if (f.lane !== null) fail(`line ${n}: ${id} has two Lane: fields`);
      f.lane = s.replace(/^lane\s*:\s*/i, "");
    } else if (/^merge\s*:/i.test(s)) {
      if (f.merge !== null) fail(`line ${n}: ${id} has two Merge: fields`);
      f.merge = s.replace(/^merge\s*:\s*/i, "");
    } else if (/^\(?held\)?$/i.test(s)) f.held = true;
    else if (f.deps !== null || f.ext !== null || f.tier !== null || f.held || f.blocks !== null || f.lane !== null || f.merge !== null) fail(`line ${n}: ${id} has an unknown field after deps/Tier: ${s}`);
    else f.title.push(s);
  }
  const title = f.title.join(" — ");
  if (title === "") fail(`line ${n}: ${id} has no title`);
  if (f.tier === null) fail(`line ${n}: ${id} has no Tier: (standard|hard)`);
  const tw = lower(f.tier).match(/^([a-z]+)/)?.[1] ?? "";
  if (tw !== "standard" && tw !== "hard") fail(`line ${n}: ${id} Tier: must start with standard or hard, got: ${f.tier}`);
  // `Lane: light|normal [(rule: <id>)]`: the first word picks the lane; no field means normal (nothing stored).
  let lane: string | null = null, laneRule: string | null = null;
  if (f.lane !== null) {
    const lm = f.lane.match(/^(light|normal)(?:\s*\(\s*rule\s*:\s*([^()]*?)\s*\))?\s*$/i);
    if (!lm) fail(`line ${n}: ${id} Lane: must be light or normal, optionally followed by (rule: <id>), got: ${f.lane}`);
    lane = lower(lm[1]);
    laneRule = lm[2] ? lm[2] : null;
  }
  // `Merge: person`: the unit's PR merges only after a person approved its head (squad/approval.ts).
  if (f.merge !== null && !/^person$/i.test(f.merge)) fail(`line ${n}: ${id} Merge: must be person, got: ${f.merge}`);
  const dt = f.deps ?? "";
  if (/\bexternal\b/i.test(dt)) fail(`line ${n}: ${id} deps: names an external dep — record it with add-ext-dep, not in deps:`);
  const bad = [...dt.matchAll(/\b[A-TV-Z][0-9]+[a-z]?\b(?!-)/g)].map((x) => x[0]);
  if (bad.length) fail(`line ${n}: ${id} deps: ${bad.join(", ")} is not a unit id (only U<n>)`);
  const ids = [...new Set([...dt.matchAll(/\bU[0-9]+[a-z]?\b(?!-)/g)].map((x) => x[0]))];
  if (!ids.length && !/^(none\b[^\n]*)?$/i.test(dt)) fail(`line ${n}: ${id} deps: has no unit id (use none): ${dt}`);
  if (ids.includes(id)) fail(`line ${n}: ${id} lists itself as a dep`);
  // `— blocks: U109[, U105]`: this unit is fixed first and those started units wait on it (wait-on).
  const bt = f.blocks ?? "";
  const bids = [...new Set([...bt.matchAll(/\bU[0-9]+[a-z]?\b(?!-)/g)].map((x) => x[0]))];
  if (f.blocks !== null && !bids.length) fail(`line ${n}: ${id} blocks: has no unit id: ${bt}`);
  if (bids.includes(id)) fail(`line ${n}: ${id} lists itself in blocks:`);
  // `— ext-deps: <squad>/<slug>[, acme/app#12, ABC-12, …]`: another squad's unit in this project (U46), a GitHub PR, a
  // ticket (ext-ref.ts; a bare ticket id is `service`'s) or a red main (a bare `main` is `repo`'s: "" when the squad's
  // is not known, which refuses it; no `repo` at all when only the text is shown), recorded as ext_deps.
  const ext: string[] = [];
  if (f.ext !== null) {
    for (const r of f.ext.split(/[\s,]+/).filter((x) => x !== "" && !/^none$/i.test(x))) {
      const x = parseExtRef(r, service, repo) ?? (r === "main" && repo === undefined ? { text: r } : null);
      if (!x && r === "main") fail(`line ${n}: ${id} ext-deps: ${NO_REPO}`);
      if (!x) fail(`line ${n}: ${id} ext-deps: '${r}' is not ${EXT_REF_FORMS} (another project's unit is out of scope)`);
      if (!ext.includes(x.text)) ext.push(x.text);
    }
  }
  return { n, id, title, deps: ids, ext, tier: tw, held: f.held || /\(held\)/i.test(f.tier), blocks: bids, lane, laneRule, person: f.merge !== null, text: {} };
}

// A unit's text is its block: the lines after the unit line up to the next unit line, a heading or `---`.
// A label may be indented, flush or a bullet, bold or plain (`  Done: x`, `Done: x`, `- **Done:** x`, `**Done:** x`).
// What/Goal/What it does fill about (the first wins), Done and Check fill theirs, every Link adds to links (URLs
// split on spaces or commas; anything else refuses the plan); any other label ends the current one and is not stored. A label's continuation lines run until a blank line, another label or bullet.
const LABEL = /^\s*(?:[-*]\s+)?(?:\*\*)?([A-Z][A-Za-z0-9\/-]*(?: [A-Za-z0-9\/-]+){0,5}?)(?::\*\*|\*\*:|:)\s?(.*)$/;
export function unitParts(lines: string[], at: number, onLink: (line: number, text: string) => void = () => {}): Record<string, string[]> {
  const parts: Record<string, string[]> = {};
  let cur: string | null = null;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (UNIT_LINE.test(l) || /^#{1,6}\s/.test(l) || /^\s*---+\s*$/.test(l)) break;
    if (l.trim() === "") { cur = null; continue; }
    const m = l.match(LABEL);
    if (m) {
      const k = m[1].toLowerCase();
      const key = k === "what" || k === "goal" || k === "what it does" ? "what" : k === "done" || k === "check" || k === "link" ? k : null;
      if (key === null || (key === "what" && parts.what)) { cur = null; continue; }
      cur = key;
      const rest = m[2].replace(/^\*\*\s*/, "");
      if (cur === "link") onLink(i + 1, rest);
      else (parts[cur] ??= []).push(rest);
    } else if (/^\s*[-*]\s+/.test(l)) cur = null;
    else if (cur === "link") onLink(i + 1, l);
    else if (cur) parts[cur].push(l);
  }
  return parts;
}

/** A plan text's parsed unit lines; throws PlanLineError on the first one that does not parse. */
export const planUnits = (text: string, service = "linear"): PlanUnit[] =>
  text.split("\n").flatMap((line, i) => (UNIT_LINE.test(line) ? [parsePlanLine(i + 1, line, service)] : []));

// {steps, hard, start_now} counted from a plan's unit lines; null when there are none or any line does not parse.
// start_now = units with no deps, no unfinished ext dep and no hold (the ready-units rule); `extDone` says which
// refs are done, and without it every ref counts as unfinished.
export function planUnitFacts(text: string, extDone: (ref: string) => boolean = () => false, service = "linear"): { steps: number; hard: number; start_now: number } | null {
  try {
    const us = planUnits(text, service);
    if (!us.length) return null;
    return { steps: us.length, hard: us.filter((u) => u.tier === "hard").length, start_now: us.filter((u) => !u.deps.length && !u.held && u.ext.every(extDone)).length };
  } catch (e) { if (e instanceof PlanLineError) return null; throw e; }
}

// A ticket id as a title writes it in brackets: `ABC-12`, `12` or `#12`.
export const TICKET_ID = "[A-Za-z][A-Za-z0-9_]*-[0-9]+|#?[0-9]+";
const LEADING_TICKET = new RegExp(`^\\s*\\[(${TICKET_ID})\\]`);
/** The `[ID]` a unit title starts with, as a slug carries it (lowercase, no `#`), or null. */
export function leadingTicket(title: string): string | null {
  const id = LEADING_TICKET.exec(title)?.[1];
  return id ? lower(id.replace(/^#/, "")) : null;
}
// `u3-prd-123-fix`, `prd-123-fix` or `u3-12-fix`: the ticket id leads the slug, after the unit id when there is one.
const SLUG_TICKET = /^(?:u[0-9]+[a-z]?-[0-9]+|(?:u[0-9]+[a-z]?-)?[a-z][a-z0-9_]*-[0-9]+)(?:-|$)/i;
/** Whether a unit slug typed by hand (add-unit) carries a ticket id. */
export const slugHasTicket = (slug: string): boolean => SLUG_TICKET.test(slug);

// A unit's links (`Link:` in its block, add-unit --link): web URLs only, since the board renders them as anchors.
export const LINKS_MAX = 5;
export const LINK_CHARS = 500;
export function isWebUrl(x: string): boolean {
  if (!/^https?:\/\/[^\s/?#]/i.test(x)) return false;
  try { return new URL(x).hostname !== ""; } catch { return false; }
}
/** Whether a URL that parses carries a user name or password. */
export function hasLogin(x: string): boolean {
  const u = new URL(x);
  return u.username !== "" || u.password !== "";
}
/** Why `v` is not a `ticket_url` setting (`-` = unset), or null: an http(s) URL holding `{id}`, in plain URL characters. */
export function ticketUrlProblem(v: string): string | null {
  if (v === "-") return null;
  const filled = v.replaceAll("{id}", "1");
  const ok = v.includes("{id}") && v.length <= LINK_CHARS && /^[A-Za-z0-9._~:/?#\[\]@!&()*+,;=%-]*$/.test(filled) && isWebUrl(filled)
    && !hasLogin(filled);
  return ok ? null : `ticket_url must be an http(s) URL holding {id}, without spaces, quotes or a login, or - for none (got '${v.slice(0, 80)}')`;
}
/** Why these links are refused, or null. */
export function linksProblem(links: string[]): string | null {
  const bad = links.find((x) => !isWebUrl(x));
  // A refusal is printed and logged. register-plan splits a line on commas and spaces, so a password can end up in pieces: with an `@` in any value, none is quoted.
  const got = links.some((x) => x.includes("@")) ? "a value not shown: it may hold a login" : `got '${bad?.slice(0, 80)}'`;
  if (bad !== undefined) return `Link: takes http(s) URLs — use another label (e.g. Files:) for notes (${got})`;
  if (links.some(hasLogin)) return "Link: a URL must not carry a login (user:password@)";
  if (links.some((x) => x.length > LINK_CHARS)) return `Link: a URL is longer than ${LINK_CHARS} characters`;
  return links.length > LINKS_MAX ? `Link: at most ${LINKS_MAX} links per unit (got ${links.length})` : null;
}
