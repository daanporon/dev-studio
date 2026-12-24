// step-alarm.ts — a Studio card for a loop step that keeps failing (kind `step_failing`).
//
// tick.ts notes the outcome of every guarded step, and calls end() last in the tick. This is no reconciler, and it
// writes the card itself: the step that fails may be the one that raises or clears cards. Per (step, project):
//   - the first failing tick opens a spell (episode kind KIND, subject `step:<name>`, project "" for a host-wide step).
//     A tick with one failed call of the step counts as failing, whatever its other calls did.
//   - ALARM_S (10 min) on, with MIN_FAILS failing ticks, one card says the step and its error: on that project, or
//     on every project for a host-wide step. It is tried again next tick if it could not be written.
//   - a tick where the step ran and did not fail ends the spell and resolves the card. So does IDLE_S without a run
//     (the step is gone, or the loop was down). alerts.ts (alertGone) clears a card this could not.
// actuator.ts is loaded only when a card is written or cleared: it imports tick.ts, which imports this file, and with a
// static import here the board's data module was read before messages.ts had set the values it needs.
// Open spells are read from the db once per process, so a healthy tick reads and writes nothing.
import { redact } from "./redact.ts";
import type { Row, Store } from "./store.ts";

export const KIND = "step_fail", ALARM_S = 600, IDLE_S = 1200, MIN_FAILS = 3;
type Spell = { step: string; project: string; since: number; last: number; fails: number; error: string; alerted: boolean };
const subject = (step: string) => `step:${step}`;
const keyOf = (project: string, step: string) => `${project}\t${step}`;

/** Is the episode of this subject and kind that began at `since` still open? */
export function spellOpen(store: Store, project: string, subject: string, kind: string, since: number): boolean {
  const e = store.get("episodes", { project, subject, kind });
  return !!e && e.ended_at == null && Number(e.started_at) === since;
}

/** Is the failing spell of this step that began at `since` still open? */
export const stepFailing = (store: Store, project: string, step: string, since: number) => spellOpen(store, project, subject(step), KIND, since);

export class StepAlarm {
  private ran = new Map<string, { step: string; project: string; error: string | null }>();   // this tick
  private open: Map<string, Spell> | null = null;
  constructor(private store: Store) {}

  note(step: string, project: string, error: string | null): void {
    const k = keyOf(project, step);
    this.ran.set(k, { step, project, error: error ?? this.ran.get(k)?.error ?? null });
  }

  async end(projects: string[], at: number): Promise<void> {
    const ran = this.ran, open = this.open ??= this.load();
    this.ran = new Map();
    for (const [k, s] of open) {
      if (ran.get(k)?.error === null || at - s.last > IDLE_S) await this.close(k, s, projects, at);
    }
    for (const [k, { step, project, error }] of ran) {
      if (error === null) continue;
      const s = open.get(k) ?? { step, project, since: at, last: at, fails: 0, error, alerted: false };
      Object.assign(s, { last: at, fails: s.fails + 1, error: redact(error).replace(/\s+/g, " ").trim().slice(0, 300) });
      open.set(k, s);
      if (!s.alerted && at - s.since >= ALARM_S && s.fails >= MIN_FAILS) s.alerted = await this.raise(s, projects);
      this.store.upsert("episodes", { project, subject: subject(step), kind: KIND }, { squad: null, started_at: s.since, ended_at: null, episode_key: String(s.since),
        state: s.alerted ? "alerted" : "failing", count: s.fails, result: s.error, source: "loop", observed_at: at });
    }
  }

  private load(): Map<string, Spell> {
    const rows = this.store.db.query("SELECT * FROM episodes WHERE kind = ? AND ended_at IS NULL").all(KIND) as Row[];
    return new Map(rows.map((r) => {
      const step = String(r.subject).slice("step:".length), project = String(r.project);
      return [keyOf(project, step), { step, project, since: Number(r.started_at), last: Number(r.observed_at), fails: Number(r.count ?? 0), error: String(r.result ?? ""), alerted: r.state === "alerted" }];
    }));
  }

  private async raise(s: Spell, projects: string[]): Promise<boolean> {
    const { alert } = await import("./actuator.ts");
    let ok = true;
    for (const p of s.project ? [s.project] : projects) {
      const o = await alert(this.store, p, subject(s.step), String(s.since), `The loop step "${s.step}" has failed for ${ALARM_S / 60} minutes: ${s.error || "no error text"}. The card goes away once the step works again.`,
        { title: "Loop step keeps failing", option: "Fix what the error names, or update dev-studio", why: "the work this step does is standing still",
          fields: { kind: "step_failing", step: s.step, step_project: s.project, failing_since: s.since } });
      ok &&= o.code === 0;
    }
    return ok;
  }

  private async close(k: string, s: Spell, projects: string[], at: number): Promise<void> {
    this.open!.delete(k);
    this.store.upsert("episodes", { project: s.project, subject: subject(s.step), kind: KIND }, { state: "over", ended_at: at, observed_at: at });
    if (!s.alerted) return;
    const { resolveAlert } = await import("./actuator.ts");
    for (const p of s.project ? [s.project] : projects) await resolveAlert(this.store, p, subject(s.step), String(s.since));
  }
}
