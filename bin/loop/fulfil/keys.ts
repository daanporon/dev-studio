// fulfil/keys.ts — kind `keys`: type keys into a member's agent terminal, Enter only when asked
// (backend `keys`): a digit answers a picker at once. Payload {text, enter?}. Off Orca the text goes through
// squad/member-send.ts: a backend without keys, or a failed terminal.send, fails at once (it is not typed twice).
//
// Board chat U19: a payload {keys, via: "board"} presses named keys (contract.ts KEYS, or one digit or
// lowercase letter) with no Enter added: Escape stops a working agent, Up/Down/Enter or a digit picks in
// its menu. It needs only a live terminal (memberReady `interrupt`), so it passes while the member works.
// A press older than KEYS_STALE_S fails (a key typed late lands on whatever shows then): the actuator holds a
// paused member's press, so one filed before a pause goes stale rather than landing after it.
// A payload with `draft` is the chat's Clear button (one C-c): pressed only while memberReady still reads
// "text at the prompt" and the prompt still shows that text, so it never lands on a working agent or an empty box.
// A member presses through its driver (Orca: the keys' bytes through the adapter's `keys`; a contract
// squad: `terminal.send {keys}`), the Studio through its adopted handle. One try: a failed press is not
// typed again later. Result {ok: true, state: "sent", keys} or {ok: false, error}.
import { failRequest, finishRequest, memberAt, requestActions, type Fulfiller } from "../core/actuator.ts";
import { errOf } from "../io/orca.ts";
import { payloadOf } from "../core/kinds.ts";
import type { Action } from "../core/plugins.ts";
import { studioKeys } from "../squad/studio-send.ts";
import { memberType } from "../squad/member-send.ts";
import { KEYS, KEYS_MAX, KEYS_STALE_S, keyOk } from "../chat/keys.ts";
import { memberReady, promptDraft, shownDraft } from "../squad/member-ready.ts";
import { paused } from "../pause/pause.ts";
import { STUDIO_SQUAD, studioView } from "../squad/studio.ts";

type X = Parameters<Fulfiller["exec"]>[1];

// Why a Clear press is not made, or null: the screen must still hold the draft the operator saw.
function changed(store: X["store"], a: Action, wt: string, now: number, handle: string | null, draft: string): string | null {
  const agent = handle ? studioView(store, a.project)?.member?.agent as string | null : memberAt(store, a, wt).agent;
  const r = memberReady(store, a.project, wt, now, { quietS: 0, handle, agent, screenNoise: "ignore" });
  const row = (handle ? store.db.query("SELECT tail, tail_at FROM observed_terminals WHERE project = ? AND handle = ?").get(a.project, handle)
    : store.db.query("SELECT tail, tail_at FROM observed_workers WHERE project = ? AND wt = ?").get(a.project, wt)) as { tail: string | null; tail_at: number | null } | null;
  const tail = String(row?.tail ?? "");
  // A screen read before the last Clear still shows its text: a second Ctrl-C would land in an empty box.
  if (store.db.query(`SELECT 1 FROM requests WHERE project = ? AND member = ? AND kind = 'keys' AND done_at >= ?
      AND json_extract(payload, '$.draft') IS NOT NULL AND json_extract(result, '$.ok') = 1 LIMIT 1`).get(a.project, wt, row?.tail_at ?? 0))
    return "not cleared: the screen was not read since the last Clear";
  if (r.why === "text at the prompt") return shownDraft(tail) === draft ? null : "not cleared: the text at the prompt changed";
  // The refusals after the prompt check (mail, an earlier request, this one included) all mean an empty box.
  return `not cleared: ${promptDraft(tail) === "" && !r.why.startsWith("busy") ? "the prompt is empty" : r.why}`;
}

async function press(a: Action, x: X, keys: unknown[], draft?: string) {
  const { store, now } = x, wt = a.member, id = (a.payload as { request?: number }).request;
  if (!wt || !keys.length || keys.length > KEYS_MAX || !keys.every(keyOk)) return { failed: `keys are 1 to ${KEYS_MAX} of ${KEYS.join("|")} or one digit or lowercase letter` };
  const fail = (error: string) => { finishRequest(store, a, { ok: false, error }, now); return { done: true as const, result: error }; };
  const at = Number(id == null ? now : store.get("requests", { id })?.created_at ?? now);
  if (now - at > KEYS_STALE_S) return fail(`not pressed: filed ${now - at} s ago`);
  const studio = a.squad === STUDIO_SQUAD;
  if (!studio && paused(store, { project: a.project, squad: a.squad ?? null, member: wt })) return fail("paused");
  const handle = studio ? (studioView(store, a.project)?.member?.handle as string | null) ?? null : null;
  if (studio && !handle) return fail("no Studio terminal adopted");
  const ready = memberReady(store, a.project, wt, now, { quietS: 0, interrupt: true, handle });
  if (!ready.ready) return fail(ready.why);
  const stale = draft === undefined ? null : changed(store, a, wt, now, handle, draft);
  if (stale) return fail(stale);
  const seat = x.act.seat(store, a.project, a.squad ?? null, `${a.subject}:${a.episode}`, wt, now);
  if (handle) {
    const o = await studioKeys(seat, handle, keys as string[]);
    if (o.code !== 0) return fail(errOf(o, "keys"));
  } else {
    const m = memberAt(store, a, wt), r = await x.act.driver(seat, m.agent).keys(m, keys);
    if (!r.ok) return fail(r.error);
  }
  finishRequest(store, a, { ok: true, state: "sent", keys }, now);
  return { done: true as const };
}

const keys: Fulfiller = {
  name: "keys",
  scope: "host",
  kinds: ["keys"],
  run: (ctx) => requestActions(ctx, ["keys"]),
  async exec(a, x) {
    const p = payloadOf<"keys">(a);
    if (Array.isArray(p.keys)) return press(a, x, p.keys, p.draft);
    if (!a.member || !p.text) return { failed: "keys need a member and text" };
    const seat = x.act.seat(x.store, a.project, a.squad ?? null, `${a.subject}:${a.episode}`, a.member, x.now);
    const o = await memberType(seat, a.member, memberAt(x.store, a, a.member).gen, p.text, !!p.enter);
    // The text landed and only the Enter did not: typing it again would double it.
    if (o.code !== 0) return p.enter && /Enter failed/.test(o.err) ? { failed: `typed the text but not the Enter: ${errOf(o, "keys")}` }
      : o.final ? { failed: errOf(o, "keys") } : { retry: errOf(o, "keys") };
    if (p.enter) seat.typed?.(a.member);
    finishRequest(x.store, a, { ok: true }, x.now);
    return { done: true };
  },
  giveUp: failRequest,
};
export default keys;
