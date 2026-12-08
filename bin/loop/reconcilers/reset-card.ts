// reset-card.ts — raises the heads-up card of a free reset the loop is about to use
// (expiring-reset-auto-use U2; the card and its answers: capacity/reset-card.ts). Per project: one `alert`
// per grant inside the heads-up window, subject `reset.card|<agent>/<account>/<grant>`. An answered card
// stays answered; one the alerts reconciler cleared (a grant not usable for a while, a skip undone) comes
// back as a new episode once the grant is wanted again.
import { accountLabel } from "../capacity/accounts.ts";
import { cardGone, RESET_KIND, SKIP, USE_NOW } from "../capacity/reset-card.ts";
import { autoUseAt, autoUseH, reportedGrants } from "../capacity/reset-expiry.ts";
import { alertId } from "../core/actuator.ts";
import type { Action, Reconciler, TickCtx } from "../core/plugins.ts";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");
/** `Thu 10 Dec 23:00`, in the host's time zone. */
export function dayTime(s: number): string {
  const d = new Date(s * 1000);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function resetCards(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx, out: Action[] = [];
  const hours = autoUseH(store);
  for (const { agent, account, grant } of reportedGrants(store)) {
    if (grant.use_by == null) continue;
    const c = { agent, account, grant: grant.id, use_by: grant.use_by };
    if (cardGone(store, c, now) != null) continue;
    const subject = `reset.card|${agent}/${account}/${grant.id}`, base = `${subject}@${grant.use_by}`;
    const sent = store.get("episodes", { project, subject, kind: "action:alert" })?.episode_key;
    let episode = base;
    if (typeof sent === "string" && (sent === base || sent.startsWith(`${base}@`))) {
      const cleared = store.get("episodes", { project, subject: `drop:${alertId(subject, sent)}`, kind: "action:alert-clear" });
      if (!cleared) continue;
      episode = `${base}@${now}`;
    }
    const label = accountLabel(store, agent, account), at = autoUseAt(grant, hours)!;
    const refills = grant.refills.length ? `, which refills ${grant.refills.join(", ")},` : "";
    const when = at > now ? `at ${dayTime(at)}` : "now";
    out.push({ project, squad: null, member: null, subject, kind: "alert", episode, payload: {
      title: `${label}: free reset expires ${dayTime(grant.use_by)}`,
      text: `The free reset "${grant.label || grant.id}" of ${agent} account ${label}${refills} expires ${dayTime(grant.use_by)}. The loop uses it ${when} unless you skip it. A used reset cannot be undone.`,
      card: RESET_KIND, fields: { reset: c, options: [USE_NOW, SKIP] } } });
  }
  return out;
}

export default { name: "reset-card", run: resetCards } satisfies Reconciler;
