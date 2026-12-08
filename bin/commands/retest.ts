// ds retest — a squad's word on a due retest (ds-feedback-triage-plan U4). The loop pokes the Lead once the fixes
// since the last test pass are merged (lifecycle step 10, squad/retest.ts); when the Lead and Thinker settle that
// no retest is needed, or that it waits (say, for a fix round the operator has yet to approve), this records it
// for that set of PRs and the poke stops. A fix merged after it is a new set, and the retest is due again.
//   none <project> <topic> "<why>"    no retest for this set: the squad wraps up as usual
//   defer <project> <topic> "<why>"   the retest stays due (the board says so), but nobody is poked for this set
//   show <project> <topic>            the due set and the word recorded on it, as JSON
import { open, now } from "../loop/core/store.ts";
import { print } from "../loop/core/cli.ts";
import { redact } from "../loop/core/redact.ts";
import { dsLabel } from "../lib/shared";
import { toplevel } from "../loop/squad/exposed.ts";
import { senderAt } from "../loop/messages/messages.ts";
import { RETEST_DECISION, RETEST_WORDS, retestRound, retestWord } from "../loop/squad/retest.ts";

export const help = `none|defer <project> <topic> "<why>" | show <project> <topic> — record that a due retest is skipped or deferred, so the loop stops its retest poke for that set of PRs`;

const USAGE = `usage: ds retest ${help}`;

export async function run(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return args.length ? 0 : 2; }
  const usage = (why: string) => { console.error(`ds retest: ${why}\n${USAGE}`); return 2; };
  const refuse = (why: string) => { console.error(`ds retest: ${why}`); return 1; };
  const [sub, ...pos] = args;
  const word = sub === "none" || sub === "defer" ? RETEST_WORDS[sub] : null;
  if (!word && sub !== "show") return usage(`no subcommand '${sub}'`);
  if (pos.length !== (word ? 3 : 2)) return usage(word ? `${sub} <project> <topic> "<why>"` : "show <project> <topic>");
  const project = dsLabel(pos[0]), topic = pos[1];
  const s = open();
  try {
    if (!s.get("squads", { project, topic })) return refuse(`no squad ${topic} in project ${project}`);
    const due = retestRound(s.db, project, topic);
    if (!word) { print({ due, word: retestWord(s.db, project, topic) }); return 0; }
    const why = redact(pos[2].trim());
    if (!why) return usage("the why is empty");
    if (!due) return refuse(`no retest is due in ${project}/${topic} (no fix merged since the last test pass, or work is still open): nothing to record`);
    const who = senderAt(s, toplevel());
    const mine = who.project === project && who.squad === topic;
    const by = mine ? (who.suffix ? `${who.role}-${who.suffix}` : who.role) : undefined;
    const t = now(), units = due.units.map((x) => (x.pr ? `${x.slug}#${x.pr}` : x.slug));
    s.fact("retest_decided", [{ table: "episodes", key: { project, subject: topic, kind: RETEST_DECISION }, set: {
      squad: topic, episode_key: due.key, state: word, result: why, count: 0, next_at: null, source: "ds", started_at: t, observed_at: t, ended_at: t,
    } }], { project, squad: topic, ...(mine && who.member ? { member: who.member } : {}), payload: { key: due.key, decision: word, why, units, ...(by ? { by } : {}) } });
    console.log(word === "none"
      ? `no retest for ${units.join(", ")}: the squad wraps up as usual; a fix merged later is due again`
      : `retest deferred for ${units.join(", ")}: no retest poke for this set; a fix merged later is due again`);
    return 0;
  } finally { s.close(); }
}
