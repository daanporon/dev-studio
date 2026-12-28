// login-card.ts — the Needs-you card for an account whose Claude login ended (claude-login-ended U3).
//
// Run by the limits reconciler each tick, per project, with the workers it built (any role, the Studio
// too), next to credits-card.ts. For every live login hold (login.ts) with a member of this project on it:
// one `alert`, subject `login.card|<agent>/<account>`, card kind login_ended (card-place.ts: Needs-you at
// once), titled `<label>: login ended`, pointing at its own Log in again button (the board shows it where
// the account's row would) and `ds account login` (way-relogin-board U1), and saying who is on the account (the ones the picker cannot move first, marked). Unlike the credits card, a member that moved does not take it away:
// the login still needs the operator. It is raised while anyone is on the account, the Studio included.
// The card carries `login: {agent, account}`; fulfil/studio.ts's dismiss acts on the answers:
//   Logged in      ends the hold (login.ts clearLogin, by board; a relogin ends it by itself, by relogin); a reading after it that still says
//                  ended holds the account again, as a new hold (a new card)
//   Switch it off  switches the account off (setAccountEnabled false)
// It clears itself (alert-clear) when the hold ends or nobody of the project is on the account. When every
// member moved: one quiet card, subject `login.moved|<agent>/<account>`, card kind login_moved, cleared when
// the hold ends. The members seen on a held account are kept in the episode
// {subject login.card|<agent>/<account>, kind login-seen}, state {hold, wts}.
//
// `keychainCard`: one card per project, subject `keychain.card`, card kind keychain_unseen, while any of its agents
// cannot reach the Mac's login keychain (an open `limited` episode with state `keychain`, limits.ts). Their accounts
// are fine, so there is no Log in again: the card gives the repair of the session they run in (lib/mac-session.ts).
import { alertId } from "../core/actuator.ts";
import type { Action, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { SWITCH_OFF, stuck } from "./credits-card.ts";
import { hasServer, serverStop, type ServerBackend } from "../../backend/project-servers.ts";
import { desktopSession, outsideFix, outsideText } from "../../lib/mac-session.ts";
import { hostOf, onSide, sideBackend, squadBackend } from "../squad/backend.ts";
import { studioBackend } from "../squad/studio.ts";
import { liveLoginHolds, type LoginHold } from "./login.ts";
import type { Picker, Worker } from "../reconcilers/limits.ts";

export const LOGIN_KIND = "login_ended";
export const LOGIN_MOVED_KIND = "login_moved";
export const LOGGED_IN = "Logged in";
export { SWITCH_OFF };
export const KEYCHAIN = "keychain";                  // the limited episode's state
export const KEYCHAIN_CARD = "keychain_unseen";      // the card's kind
const CARD = "login.card|", MOVED = "login.moved|";

type On = { w: Worker; studio: boolean; stuck: boolean };

const name = (h: { agent: string; account: string }) => `${h.agent}/${h.account}`;
const whoOf = (o: On) => `${o.w.who} (${o.w.squad})${o.stuck ? " — cannot move" : ""}`;

// The `ds account login` line for the account: by its label when that names it alone, else by its id.
export function loginCommand(agent: string, account: string, label: string | null, labelUnique: boolean): string {
  const name = label && labelUnique && /^[A-Za-z0-9._@+-]+$/.test(label) ? label : account;
  return `ds account login ${name}${agent === "claude" ? "" : ` --agent ${agent}`}`;
}

// The account's `ds account login` line: by the label the fetch read when it is the only one with it.
export function loginCommandFor(store: Store, agent: string, account: string): { label: string; cmd: string } {
  const acct = store.get("observed_accounts", { agent, account });
  const real = String(acct?.label ?? "").trim() && acct?.label !== "-" ? String(acct?.label).trim() : null;
  const unique = !!real && Number((store.db.query("SELECT COUNT(*) AS n FROM observed_accounts WHERE agent = ? AND label = ?").get(agent, real) as Row).n) === 1;
  return { label: real ?? `${agent}/${account}`, cmd: loginCommand(agent, account, real, unique) };
}

export function cardText(label: string, cmd: string, who: string[]): string {
  return `${label}: login ended — press Log in again here if it shows, or run \`${cmd}\`. Stuck on it: ${who.join(", ")}. A login made there ends this by itself; after a /login in a terminal press ${LOGGED_IN}, or ${SWITCH_OFF} to disable the account and restart them.`;
}

// The project's cards as their alert claims tell them: the episode a card is up with, and its clear.
function claims(ctx: TickCtx, actions: Action[]) {
  const { store, project: P } = ctx;
  const claim = (subject: string, kind: string) => store.get("episodes", { project: P, subject, kind: `action:${kind}` });
  const up = (subject: string): string | null => {
    const sent = claim(subject, "alert")?.episode_key;
    if (typeof sent !== "string") return null;
    return claim(subject, "alert-clear")?.episode_key === `cleared@${sent}` ? null : sent;
  };
  const clear = (subject: string) => {
    const ep = up(subject);
    if (ep) actions.push({ project: P, squad: null, member: null, subject, kind: "alert-clear", episode: `cleared@${ep}`, payload: { target: "project", id: alertId(subject, ep) } });
  };
  return { claim, up, clear };
}

/** The project terminal server a worker runs in: null on Orca (its own app) or on a side host (its record is there). */
export function serverOf(store: Store, project: string, w: Pick<Worker, "squad" | "m">, studio: boolean): ServerBackend | null {
  if (onSide(w.m?.host)) return null;
  const b = studio ? studioBackend(store.get("projects", { label: project })) : squadBackend(store, project, w.squad);
  return hasServer(b) ? b : null;
}

/** The project's one keychain card: raised while any of `workers` cannot reach the login keychain, else cleared. */
export function keychainCard(ctx: TickCtx, workers: { w: Worker; studio: boolean }[]): Action[] {
  const { store, project: P, now: t } = ctx, actions: Action[] = [], { up, clear } = claims(ctx, actions), subject = "keychain.card";
  const on = workers.filter(({ w }) => store.get("episodes", { project: P, subject: w.wt, kind: "limited" })?.state === KEYCHAIN);
  if (!on.length) { clear(subject); return actions; }
  if (up(subject)) return actions;
  const who = on.map(({ w, studio }) => (studio ? "the Studio" : `${w.who} (${w.squad})`) + (onSide(w.m?.host) ? ` on ${hostOf(w.m)}` : ""));
  actions.push({ project: P, squad: null, member: null, subject, kind: "alert", episode: `keychain|${P}@${t}`, payload: {
    title: "Agents cannot reach the Mac's login keychain", card: KEYCHAIN_CARD,
    text: `${outsideText(`the agents of ${P} run`)}. Seen on: ${who.join(", ")}. To repair it, ${keychainFix(store, P, on)}.` } });
  return actions;
}
/** How to get `on`, agents of `P` that cannot reach the login keychain, back: the words after "To repair it, ". */
export function keychainFix(store: Store, P: string, on: { w: Pick<Worker, "squad" | "m">; studio: boolean }[]): string {
  // One repair per host, each side host by name: a project's tmux socket is called the same on every host, so a side
  // host's line pasted here would stop this host's agents. A herdr socket's path is known on its own host only.
  const servers = new Map<string, Set<ServerBackend>>();
  for (const { w, studio } of on) {
    const b = onSide(w.m?.host) ? sideBackend(store, P, w.squad) : serverOf(store, P, w, studio), h = hostOf(w.m);
    const bs = servers.get(h) ?? new Set<ServerBackend>();
    if (b && hasServer(b)) bs.add(b);
    servers.set(h, bs);
  }
  return [...servers].sort(([a], [b]) => Number(onSide(a)) - Number(onSide(b))).map(([h, bs]) => {
    const stops = () => [...bs].map((b) => serverStop(store.root, P, b));
    if (!onSide(h)) return outsideFix({ stops: stops(), project: P, desktop: desktopSession() });
    return `on ${h}: ${bs.has("herdr") ? `run \`ds doctor\` and use the line it gives on the login keychain row of ${h}, on that Mac's own desktop` : outsideFix({ stops: stops(), desktop: true })}`;
  }).join(". Also ");
}

// One tick's cards. `workers` are the project's running members the limits reconciler looked at.
export function loginCards(ctx: TickCtx, pick: Picker, workers: { w: Worker; studio: boolean }[]): Action[] {
  const { store, project: P, now: t } = ctx, actions: Action[] = [], { claim, up, clear } = claims(ctx, actions);
  const live = new Set<string>();
  for (const h of liveLoginHolds(store, t) as LoginHold[]) {
    const key = name(h), base = `login|${key}@${h.started}`, subject = `${CARD}${key}`;
    live.add(key);
    const on: On[] = workers.filter(({ w }) => w.agent === h.agent && w.account === h.account)
      .map(({ w, studio }) => ({ w, studio, stuck: !studio && stuck(ctx, pick, w, h) }))
      .sort((a, b) => Number(b.stuck) - Number(a.stuck));
    const seenKey = { project: P, subject, kind: "login-seen" };
    let seen: string[] = [];
    try { const s = JSON.parse(String(store.get("episodes", seenKey)?.state ?? "{}")); if (s.hold === base && Array.isArray(s.wts)) seen = s.wts.map(String); } catch { /* another hold's, or none */ }
    const add = on.map((o) => o.w.wt).filter((wt) => !seen.includes(wt));
    if (add.length) {
      seen = [...seen, ...add];
      store.upsert("episodes", seenKey, { state: JSON.stringify({ hold: base, wts: seen }), started_at: h.started, source: "loop", observed_at: t });
    }
    if (on.length) {
      const last = up(subject);
      const ep = last && (last === base || last.startsWith(`${base}@`)) ? last : `${base}@${t}`;
      if (ep !== last) {
        clear(subject);
        const { label, cmd } = loginCommandFor(store, h.agent, h.account);
        actions.push({ project: P, squad: null, member: null, subject, kind: "alert", episode: ep, payload: {
          title: `${label}: login ended`, text: cardText(label, cmd, on.map((o) => o.studio ? "the Studio" : whoOf(o))),
          card: LOGIN_KIND, fields: { login: { agent: h.agent, account: h.account }, options: [LOGGED_IN, SWITCH_OFF] } } });
      }
      continue;
    }
    clear(subject);
    const moved = workers.filter(({ w }) => seen.includes(w.wt));
    if (!moved.length) continue;
    const msub = `${MOVED}${key}`;
    if (claim(msub, "alert")?.episode_key === base) continue;
    const rungs = [...new Set(moved.map(({ w }) => `${w.agent}/${w.model || "-"}`))].join(", ");
    actions.push({ project: P, squad: null, member: null, subject: msub, kind: "alert", episode: base, payload: {
      title: `${key} login ended`, text: `${key} login ended — moved ${moved.length} member${moved.length === 1 ? "" : "s"} to ${rungs}`, card: LOGIN_MOVED_KIND } });
  }
  for (const r of store.db.query("SELECT DISTINCT subject FROM episodes WHERE project = ? AND kind = 'action:alert' AND (substr(subject, 1, ?) = ? OR substr(subject, 1, ?) = ?)")
    .all(P, CARD.length, CARD, MOVED.length, MOVED) as Row[]) {
    const subject = String(r.subject), key = subject.slice(subject.indexOf("|") + 1);
    if (!live.has(key)) clear(subject);
  }
  return actions;
}
