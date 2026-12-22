// ds ask-operator-ts — a squad role raises a question to the operator (U260): what bin/role/ask-operator.sh
// runs. Same arguments, refusals, squad-state.sh and backend calls, receipt and exit codes as the shell
// body: 0 = on the board and pinged, 1 = not on the board, 2 = bad arguments, 3 = on the board, not pinged.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { ROOT, backendPath, chomp, readJson, run as runCmd, writeErr, writeOut } from "../lib/shared";
import { prHealthLine } from "../lib/lib";
import { squadContract } from "../lib/contract-roles.ts";
import { linkWt } from "../link/split.ts";
import { alt, interp, truthy } from "./watch-ts";
import { LABEL_FORM, PLAIN_HEADING, PLAIN_LABELS, REVISION_LABELS, approvedCopyPath, planRevisions, plainSection } from "../lib/plan-plain";
import { dbPath, now, openReadOnly } from "../loop/core/store.ts";
import { AFK_RULES, RISKS, afkLine } from "../loop/squad/afk.ts";

export const help = `<state-file> <id> <asker> <true|false> --title "<~8 words>" --question "<markdown>" --option "<label>" "<what happens>" … --recommend <n|label> --why "<why>" [--blocked-by "<what stops it now>"] [--unit <slug>] [--pr <n> | --no-pr] [--doc <path>; a plan-* id with a *-plan.md doc asks for plan approval] [--self-start "<line>" --direction <question-id>: a small plan that may start without asking] [--follows <id> --because "<one line>" | --separate] — raise a question to the operator (ask-operator.sh)`;

const USAGE = 'usage: ask-operator.sh <state-file> <id> <asker> <true|false> --title "<~8 words>" --question "<markdown>" --option "<label>" "<what happens>" --option … --recommend <n|label> --why "<why>" [--blocked-by "<what stops it now>"] [--unit <slug>] [--pr <n> | --no-pr] [--doc <path>; plan approval: id plan-<short> and --doc <…-plan.md>] [--self-start "<one line: it does exactly what was picked, adds nothing new, touches nothing never decided alone>" --direction <id of the question the operator answered>] [--follows <id> --because "<one line>" | --separate] [--picker <tool_use_id> <transcript_path> <true|false> [--permission <tool> <helper-agent|""> <shown-text> <cwd>]]';

// advise-now (conventions/escalation.md, "Advise now, unless something blocks it"): does the recommended
// label wait, park or file the work? "don't wait" and "lift the hold" say the opposite, so they go first.
const NOT_WAITING = /\b(?:(?:don['’]?t|do not|no|not|never|without|stop)\s+(?:wait(?:ing)?|park(?:ing)?|hold(?:ing)?|defer(?:ring)?|file|later)|(?:lift|release|remove|drop|end|clear)\s+(?:(?:the|its|this|that)\s+)?hold)\b/gi;
const WAITING = /\b(?:wait(?:s|ing)?|park(?:s|ed|ing)?|later|hold(?:s|ing)?|defer(?:s|red|ring)?|postpon(?:e|es|ed|ing))\b|^\s*file\b|(?<!\b(?:the|a|an|this|that)\s)\bfile\s+(?:it|them|this|a|an|as|for)\b/i;
const waits = (label: string): boolean => WAITING.test(label.replace(NOT_WAITING, " "));
const arr = (v: any): any[] => (Array.isArray(v) ? v : []);
const isLeadOrBuilder = (a: string): boolean => a === "lead" || a === "builder" || a.startsWith("builder-");
const isThinker = (a: string): boolean => a === "thinker" || a.startsWith("thinker-");
// afk-decide: the project's `AFK:` line when the operator is away, "" when not (or not a loop root: AFK is a loop.db spell).
const afkNow = (root: string, label: string): string => {
  if (!existsSync(join(root, ".loop-migrated")) || !existsSync(dbPath(root))) return "";
  try {
    const s = openReadOnly(root);
    try { return afkLine(s, label, now()); } finally { s.close(); }
  } catch (e: any) { writeErr(`ask-operator: could not read whether AFK is on (${e?.message ?? e}) — asking as with AFK off\n`); return ""; }
};
const codepoints = (s: string): number => Array.from(s).length;
const THREAD_FLAGS = ["--follows", "--because", "--separate"];
const THREAD_MAX = 10;
// A thread step's name for a question with no title (the old form): its first line, kept short.
const shortQuestion = (q: string): string => {
  const line = q.trim().split("\n")[0];
  return codepoints(line) > 80 ? `${Array.from(line).slice(0, 79).join("")}…` : line;
};

class Exit { constructor(public code: number) {} }

export async function run(argv: string[]): Promise<number> {
  try { return await main(argv); } catch (e) { if (e instanceof Exit) return e.code; throw e; }
}

async function main(argv: string[]): Promise<number> {
  const BACKEND = backendPath();
  const SS = join(ROOT, "bin", "role", "squad-state.sh");
  const bad = (m: string): never => { writeErr(`ask-operator: ${m}\n${USAGE}\n`); throw new Exit(2); };
  const refuse = (m: string): never => { writeErr(`ask-operator: ${m}\n`); throw new Exit(1); };
  const ss = async (args: string[]): Promise<number> => {
    // "$SS" … >/dev/null: stderr passes through; under set -e a failure ends the script with its code.
    const r = await runCmd([SS, ...args]);
    if (r.err) writeErr(r.err);
    return r.rc;
  };

  if (argv.length < 5) bad("too few arguments");
  const [STATE, ID, ASKER, BLOCKING] = argv;
  let rest = argv.slice(4);
  if (BLOCKING !== "true" && BLOCKING !== "false") bad(`blocking must be true or false, got '${BLOCKING}'`);
  let TITLE = "", UNIT = "", PR = "", PR_EXPLICIT = false, NO_PR = false, PICKER_TID = "", PICKER_TPATH = "", PICKER_ANS = "", DOC = "";
  let PERMISSION: Record<string, string> | null = null;
  const CHOICES: { label: string; does: string }[] = [];
  let Q = "", SUG = "", WHY = "", OPTS = "";
  let FOLLOWS = "", BECAUSE = "", SEPARATE = false;
  let BLOCKED_BY = ""; // advise-now: what stops the work now, the card's "Why not now"
  let ASKED = ""; // afk-quieter: the operator's request a plan decided while they are away was written for
  let AFK_RISK = "", RISK_WHY = ""; // afk-decide (conventions/afk.md): the asker's rating while the operator is away
  let SELF_START = "", DIRECTION = ""; // small-plans-start-themselves: the Thinker's line and the operator's answer it builds on
  // --follows/--because/--separate, in either form: consumes the flag at the head of `rest`.
  const threadFlag = (): void => {
    const a = rest[0];
    if (a === "--separate") { SEPARATE = true; rest = rest.slice(1); return; }
    const v = (rest[1] ?? "").replace(/\s+/g, " ").trim();
    if (!v) bad(`${a} needs a value`);
    if (a === "--follows") { if (FOLLOWS) bad("a question follows one question: a second --follows is refused"); FOLLOWS = v; }
    else BECAUSE = v;
    rest = rest.slice(2);
  };

  if (rest[0].startsWith("--")) {
    let REC = "";
    const labels: string[] = [];
    while (rest.length > 0) {
      const a = rest[0];
      if (a === "--title") { if (rest.length < 2) bad("--title needs a value"); TITLE = rest[1]; rest = rest.slice(2); }
      else if (a === "--question") { if (rest.length < 2) bad("--question needs a value"); Q = rest[1]; rest = rest.slice(2); }
      else if (a === "--option") {
        if (!(rest.length >= 3 && rest[1] !== "" && rest[2] !== "")) bad("--option needs a label and what happens");
        if (rest[1].includes("|")) bad("an option label can't contain '|'");
        labels.push(rest[1]); CHOICES.push({ label: rest[1], does: rest[2] }); rest = rest.slice(3);
      }
      else if (a === "--recommend") { if (rest.length < 2) bad("--recommend needs a value"); REC = rest[1]; rest = rest.slice(2); }
      else if (a === "--why") { if (rest.length < 2) bad("--why needs a value"); WHY = rest[1]; rest = rest.slice(2); }
      else if (a === "--unit") {
        if (!(rest.length >= 2 && rest[1] !== "")) bad("--unit needs a slug");
        if (UNIT) bad("one affected unit per question");
        UNIT = rest[1]; rest = rest.slice(2);
      }
      else if (a === "--pr") {
        PR_EXPLICIT = true;
        if (!(rest.length >= 2 && /^[0-9]+$/.test(rest[1]))) bad("--pr needs a PR number");
        if (PR) bad(`one question per PR: a second --pr (${rest[1]}) is refused — ask about #${PR} here and raise ${rest[1]} as its own question`);
        PR = rest[1]; rest = rest.slice(2);
      }
      else if (a === "--no-pr") { NO_PR = true; rest = rest.slice(1); }
      else if (a === "--doc") {
        if (!(rest.length >= 2 && rest[1] !== "")) bad("--doc needs a path");
        DOC = rest[1]; rest = rest.slice(2);
      }
      else if (a === "--picker") {
        if (!(rest.length >= 4 && rest[1] !== "" && rest[2] !== "")) bad("--picker needs <tool_use_id> <transcript_path> <true|false>");
        if (rest[3] !== "true" && rest[3] !== "false") bad(`--picker answerable must be true or false, got '${rest[3]}'`);
        PICKER_TID = rest[1]; PICKER_TPATH = rest[2]; PICKER_ANS = rest[3]; rest = rest.slice(4);
      }
      else if (a === "--permission") {
        if (!(rest.length >= 5 && rest[1] !== "" && rest[3] !== "")) bad("--permission needs <tool> <helper-agent> <shown-text> <cwd>");
        PERMISSION = { picker_kind: "permission", tool: rest[1], agent: rest[2], shown: rest[3], cwd: rest[4] }; rest = rest.slice(5);
      }
      else if (a === "--blocked-by") { if (!(rest.length >= 2 && rest[1].trim() !== "")) bad("--blocked-by needs one line: what stops the work now"); BLOCKED_BY = rest[1].replace(/\s+/g, " ").trim(); rest = rest.slice(2); }
      else if (THREAD_FLAGS.includes(a)) threadFlag();
      else if (a === "--afk-risk") { if (rest.length < 2) bad("--afk-risk needs low, medium or high"); AFK_RISK = rest[1]; rest = rest.slice(2); }
      else if (a === "--asked") { if (!(rest.length >= 2 && rest[1].trim() !== "")) bad("--asked needs the operator's request in one line"); ASKED = rest[1].replace(/\s+/g, " ").trim(); rest = rest.slice(2); }
      else if (a === "--risk-why") { if (!(rest.length >= 2 && rest[1].trim() !== "")) bad("--risk-why needs one line"); RISK_WHY = rest[1].replace(/\s+/g, " ").trim(); rest = rest.slice(2); }
      else if (a === "--self-start") { if (!(rest.length >= 2 && rest[1].trim() !== "")) bad("--self-start needs your line: why this plan needs no approval"); SELF_START = rest[1].replace(/\s+/g, " ").trim(); rest = rest.slice(2); }
      else if (a === "--direction") { if (!(rest.length >= 2 && rest[1].trim() !== "")) bad("--direction needs the id of the question the operator answered"); DIRECTION = rest[1].trim(); rest = rest.slice(2); }
      else bad(`unknown argument '${a}'`);
    }
    if (!(TITLE !== "" && codepoints(TITLE) <= 80)) bad("--title is required, 80 characters at most (it is the board's one-line row)");
    if (!Q) bad("--question is required");
    if (labels.length < 2) bad("give at least 2 --option");
    // A mirrored picker keeps its own labels: the board's answer is pressed as that label, and a refusal would bury the question.
    const bare = PICKER_TID ? undefined : labels.find((l) => /^[\p{L}\p{N}]$/u.test(l.trim()));
    if (bare !== undefined) bad(`name the option: \`${bare}\` says nothing on the card — use 1–3 words`);
    if (!WHY) bad("--why is required");
    if (/^[0-9]+$/.test(REC)) {
      const n = Number(REC);
      if (n >= 1 && n <= labels.length) SUG = labels[n - 1];
    } else for (const l of labels) if (l === REC) SUG = l;
    if (PERMISSION && !PICKER_TID) bad("--permission goes with --picker");
    if (!SUG) bad(`--recommend must name one of the options (1-${labels.length} or its label)`);
    OPTS = labels.join("|");
    if (codepoints(Q) > 300 && !Q.includes("\n")) writeErr("ask-operator: write it as markdown: a plain lead, bullets, the ask last (conventions/escalation.md)\n");
  } else {
    const at = rest.findIndex((a, i) => i >= 3 && THREAD_FLAGS.includes(a));
    if (at >= 0) {
      const positional = rest.slice(0, at);
      rest = rest.slice(at);
      while (rest.length > 0) { if (!THREAD_FLAGS.includes(rest[0])) bad(`unknown argument '${rest[0]}'`); threadFlag(); }
      rest = positional;
    }
    if (!((rest.length === 3 || rest.length === 4) && rest[1] !== "" && rest[2] !== "")) bad("suggestion and why are required");
    [Q, SUG, WHY] = rest; OPTS = rest[3] ?? "";
  }
  const HEAD = TITLE || Q; // what the card note, receipt and reply show
  if (NO_PR && PR_EXPLICIT) bad("--pr and --no-pr together: a question is about a PR or it is not");
  if (FOLLOWS && SEPARATE) bad("--follows and --separate together: a question continues one or is separate");
  if (FOLLOWS && !BECAUSE) bad('--follows needs --because "<one line: what the operator said that moved it on>"');
  if (BECAUSE && !FOLLOWS) bad("--because goes with --follows");
  if (FOLLOWS === ID) bad(`--follows ${FOLLOWS} is this question's own id: re-ask under it without --follows`);
  // afk-decide (conventions/afk.md): the rating goes with its one-line why, on an ordinary question.
  if (AFK_RISK && !RISK_WHY) bad('--afk-risk needs --risk-why "<one line: why this level>"');
  if (RISK_WHY && !AFK_RISK) bad("--risk-why goes with --afk-risk");
  if (AFK_RISK && !(RISKS as readonly string[]).includes(AFK_RISK)) bad(`--afk-risk is low, medium or high, got '${AFK_RISK}'`);
  if (AFK_RISK && (PR_EXPLICIT || PICKER_TID)) bad(`--afk-risk and ${PICKER_TID ? "--picker" : "--pr"} together: a ${PICKER_TID ? "picker" : "PR question"} is asked as it always is, AFK or not`);
  if (!SELF_START !== !DIRECTION) bad("--self-start and --direction go together");
  const DECIDE = AFK_RISK === "low" || AFK_RISK === "medium";

  // A bad --unit is checked first (before any PR check or gh read): its own line, exit 2, no usage, and the
  // squad's real unit slugs so the agent can retry.
  // A rated question may name a unit the plan has not added yet (conventions/afk.md).
  if (UNIT && !AFK_RISK && existsSync(STATE)) {
    const units = arr(readJson(STATE)?.units);
    if (!units.some((u) => u?.slug === UNIT)) {
      const list = units.map((u) => interp(u?.slug) + (u?.plan_unit ? ` (${interp(u.plan_unit)})` : "")).filter((s) => s.trim());
      writeErr(`ask-operator: unknown unit '${UNIT}' in ${STATE} — ${list.length ? `this squad's units: ${list.join(", ")}` : "has no units yet — register the plan first, or leave out --unit"}\n`);
      throw new Exit(2);
    }
  }

  // The refusal for a PR question: who posts it, and the asker's next step. Reads only the state file and
  // loop.db (pr-ready.ts exit 4 = no observed row; no gh read here).
  const refuseLoopPr = async (prs: string[]): Promise<never> => {
    const j = existsSync(STATE) ? readJson(STATE) : undefined;
    const pr = prs.find((r) => isUnitPr(r)) ?? prs[0] ?? "";
    const unit = pr ? arr(j?.units).find((u) => interp(u?.pr) === pr && alt(u?.status, "") !== "done" && alt(u?.status, "") !== "cancelled") : undefined;
    const topic = basename(STATE, ".json");
    const slug = interp(unit?.slug) || "<slug>";
    const open = pr ? arr(j?.waiting_on_you).find((q) => q?.asker === "loop" && interp(q?.pr) === pr) : undefined;
    const base = "the loop asks PR questions";
    const isBuilder = ASKER === "builder" || ASKER.startsWith("builder-");
    const fix = (why: string): string => isBuilder
      ? `${base}; #${pr} ${why} — fix it in your unit, and if the cause is outside your unit tell your Lead: ~/.dev-studio/bin/role/send-role.sh ${topic} lead "<subject>" "<body>"`
      : `${base}; #${pr} ${why} — its Builder fixes it first: ~/.dev-studio/bin/role/send-role.sh ${topic} builder-${slug} "<subject>" "<body>"; if the operator must decide, ask about the unit with --unit ${slug} and no PR number in --title`;
    if (open) refuse(`${base}; #${pr} already has its question on the board as ${interp(open.id)} — nothing to post, the operator answers it there`);
    let msg = "";
    if (pr && unit && existsSync(STATE)) {
      const r = await runCmd([process.execPath, join(ROOT, "bin", "loop", "squad", "pr-ready.ts"), STATE, pr]);
      // review-comment-escalation-gap U2: review threads the Builder answered (tagged replies) are such a gate.
      if (r.rc === 0) msg = `${base}; #${pr} has only human gates left (review threads its Builder answered included), so the loop posts it once its Builder has finished — nothing to post`;
      else if (r.rc === 1) msg = fix(`is not ready (${chomp(r.out)}), so nobody asks yet`);
      else msg = fix("is in a state the loop has not read yet, so nobody asks yet");
    } else msg = fix("is not one of this squad's unit PRs; the loop posts only those");
    return refuse(msg);
  };

  // One of this squad's live unit PRs (the ones the loop asks about).
  const isUnitPr = (pr: string): boolean => {
    if (!existsSync(STATE)) return false;
    const j = readJson(STATE);
    if (j === undefined) return false;
    return arr(j?.units).some((u) => interp(u?.pr) === pr && alt(u?.status, "") !== "done" && alt(u?.status, "") !== "cancelled");
  };

  if (!PR && !NO_PR) {
    // U86: a PR reference in the title (`#<n>` not glued to an identifier, or `/pull/<n>`). The question body
    // is context: a PR named there does not tie the question to it. The old form has no title: its question is the headline.
    const found: string[] = [];
    for (const m of HEAD.matchAll(/(^|[^A-Za-z0-9_.])#[0-9]+|\/pull\/[0-9]+/g)) found.push(...(m[0].match(/[0-9]+/g) ?? []));
    const refs = [...new Set(found)].sort();
    if (refs.length === 1) PR = refs[0];
    else if (refs.length > 1 && !PICKER_TID) {
      // a mirrored picker is already open: not a PR question, however many it names
      if (isLeadOrBuilder(ASKER)) {
        if (refs.some((r) => isUnitPr(r))) await refuseLoopPr(refs);
      } else bad(`one question per PR: the title names ${refs.map((r) => "#" + r).join(" ")} — ask about one PR per question (--pr <n> to be explicit, --no-pr when it is about none)`);
    }
  }

  // The loop asks PR questions: an explicit --pr from a Builder or Lead is refused; a PR named in the
  // title only when it is one of this squad's unit PRs.
  if (PR && !PICKER_TID && isLeadOrBuilder(ASKER)) {
    if (PR_EXPLICIT || isUnitPr(PR)) await refuseLoopPr([PR]);
    PR = "";
  }
  if (PICKER_TID) PR = "";
  if (AFK_RISK && PR) bad(`--afk-risk on a question about PR #${PR} (its title names it): a PR question is asked as it always is — drop --afk-risk and --risk-why, or give --no-pr when it is not about that PR`);

  // U70: a question about a PR waits for the PR to be ready for a human.
  if (PR && existsSync(STATE)) {
    const bun = process.execPath;
    const prReady = join(ROOT, "bin", "loop", "squad", "pr-ready.ts");
    let r = await runCmd([bun, prReady, STATE, PR]);
    let verdict = chomp(r.out), vrc = r.rc;
    if (vrc === 4) { // the loop has no row for it: read it once
      const nwo = verdict.startsWith("fetch ") ? verdict.slice(6) : verdict;
      verdict = ""; vrc = 0;
      if (!nwo) writeErr(`ask-operator: cannot tell which GitHub repo PR #${PR} is in — asking without the readiness check\n`);
      else {
        const label = basename(dirname(dirname(STATE)));
        const h = await prHealthLine(nwo, PR, label);
        if (h.ok) {
          const line = chomp(h.line);
          const tab = line.indexOf("\t");
          const first = tab < 0 ? line : line.slice(0, tab), restH = tab < 0 ? line : line.slice(tab + 1);
          r = await runCmd([bun, prReady, "--judge", restH, ...(first === "closed" ? ["--closed"] : [])]);
          if (r.err) writeErr(r.err);
          verdict = chomp(r.out); vrc = r.rc;
        } else writeErr(`ask-operator: could not read PR #${PR} from GitHub — asking without the readiness check\n`);
      }
    }
    if (vrc !== 0 && vrc !== 1) writeErr(`ask-operator: the PR readiness check failed (exit ${vrc}) — asking without it\n`);
    if (vrc === 1) refuse(`PR #${PR} is not ready (${verdict}): send its Builder to fix it first`);
  }

  if (!existsSync(STATE)) refuse(`NOT on the board — no state file at ${STATE} (your spec's state= path; ls ~/.dev-studio/state/*/squads/)`);
  const st = readJson(STATE);
  const runId = st?.run_id;
  // A squad off Orca (U11b) has no Run: its loop.db row's backend says it is live all the same.
  const sqDir = dirname(resolve(STATE)), offOrca = basename(sqDir) === "squads"
    && squadContract(dirname(dirname(sqDir)), basename(dirname(sqDir)), basename(STATE, ".json")) !== null;
  if ((!truthy(runId) || runId === "") && !offOrca)
    refuse(`NOT on the board — ${STATE} has no run_id (not a live squad's state file)`);
  // afk-decide: while the operator is away a Lead's or Thinker's question is rated first; a Thinker decides a low or
  // medium one itself. A PR question, a picker and an lfg squad's question pass as always (conventions/afk.md).
  {
    const real = realpathSync(STATE), label = basename(dirname(dirname(real)));
    const away = afkNow(dirname(dirname(dirname(real))), label);
    if (!away && AFK_RISK) bad(`--afk-risk: AFK is off for ${label} — ask as usual, without --afk-risk and --risk-why`);
    const rater = ASKER === "lead" || isThinker(ASKER);
    if (away && rater && !AFK_RISK && !PICKER_TID && !PR && alt(st?.autonomy, "") !== "lfg")
      refuse([`NOT on the board — the operator is away: rate the question first (${ASKER === "lead" ? "a Lead only says high; a low or medium one is its Thinker's to decide" : "a low or medium one you decide yourself"}).`,
        away, ...AFK_RULES,
        `Ask again with the new form plus --afk-risk <low|medium|high> --risk-why "<one line: why this level>"; a medium one names its work with --unit <slug> or --doc <plan>.`].join("\n"));
    if (DECIDE && !isThinker(ASKER))
      refuse(`NOT on the board — --afk-risk ${AFK_RISK} is a Thinker's to decide: ${ASKER === "lead" ? "ask your Thinker to rate and decide it, or ask with --afk-risk high" : "only --afk-risk high puts it on the board"}`);
  }
  // A role with a question open says whether a new one continues it or is a separate decision. A re-ask of
  // an open id and a mirrored picker pass; open mirrors don't count.
  const waiting = arr(st?.waiting_on_you);
  const reasked = waiting.find((q) => q?.id === ID);
  const mine = waiting.filter((q) => q?.id !== ID && q?.asker === ASKER && q?.source !== "picker");
  const nameOf = (q: any): string => truthy(q?.title) && interp(q.title) ? interp(q.title) : shortQuestion(interp(q?.question));
  if (!FOLLOWS && !SEPARATE && !PICKER_TID && !DECIDE && !reasked && mine.length)
    refuse(`NOT on the board — you already have ${mine.length === 1 ? "an open question" : `${mine.length} open questions`} on this squad:\n${mine.map((q) => `  ${interp(q.id)}: ${nameOf(q)}`).join("\n")}\nAsk again with one of: --follows <id> --because "<what the operator said that moved it on>" (continues it; that card closes), the same <id> as above (replaces it), or --separate (a separate decision; both stay open).`);
  // The thread: the followed question's own steps plus one for it. A re-ask of an open id keeps its thread.
  let threaded: Record<string, any> = {}, closes = "";
  if (FOLLOWS && reasked?.follows === FOLLOWS) {
    // The same follow-up asked again: its steps stand (the predecessor's answer is now our own closing note).
    const kept = arr(reasked.thread);
    threaded = { follows: FOLLOWS, thread: kept.map((s, i) => (i === kept.length - 1 ? { ...s, because: BECAUSE } : s)) };
  } else if (FOLLOWS) {
    const r = await runCmd([SS, STATE, "question", FOLLOWS]);
    if (r.rc !== 0) {
      if (r.rc !== 1) { writeErr(r.err); throw new Exit(r.rc); }
      writeErr(`ask-operator: --follows ${FOLLOWS}: no open or answered question with that id in this squad\n`);
      throw new Exit(2);
    }
    const old = JSON.parse(r.out);
    const isOpen = old.status === "open";
    if (isOpen) closes = FOLLOWS;
    const step = { id: FOLLOWS, title: nameOf(old), since: old.since ?? null, answer: isOpen || !old.answer ? null : old.answer, because: BECAUSE };
    threaded = { follows: FOLLOWS, thread: [...arr(old.thread), step].slice(-THREAD_MAX) };
  } else if (reasked?.follows) threaded = { follows: reasked.follows, thread: arr(reasked.thread) };

  // U3: a linked document (--doc). A plan approval is a plan-* question whose --doc is a plan file (`*-plan.md`);
  // it needs the plain section. The id alone makes no approval: `plan-shape` is an ordinary question.
  let DOC_PATH = "", plainLines: { label: string; text: string }[] = [], revLines: { label: string; text: string }[] = [], revNum = 0, planApproval = false;
  {
    const real = realpathSync(STATE);
    const dir = dirname(real); // …/<label>/squads
    const label = basename(dirname(dir));
    const root = dirname(dirname(dir)); // the real state root
    const topic = basename(real, ".json");
    let docFile = "";
    if (DOC) {
      let rp = "";
      try { rp = realpathSync(resolve(DOC)); } catch { refuse(`--doc ${DOC} does not exist`); }
      const where = `state/${label}/squads/ or state/${label}/archive/`;
      const okDir = dirname(rp) === join(realpathSync(root), label, "squads") || dirname(rp) === join(realpathSync(root), label, "archive");
      if (!(rp.endsWith(".md") && statSync(rp).isFile() && okDir)) refuse(`--doc must be an existing .md file directly in ${where} (got ${DOC})`);
      docFile = rp;
    } else if (ID.startsWith("plan-") && !PICKER_TID) {
      // The id names a plan beside the state file: likely an approval ask that forgot --doc.
      const cand = join(dir, `${topic}-${ID.slice(5)}-plan.md`);
      if (existsSync(cand)) writeErr(`ask-operator: ${ID} is asked as an ordinary question — to ask for plan approval, ask it again with --doc ${cand}\n`);
    }
    if (docFile) {
      DOC_PATH = relative(realpathSync(root), docFile);
      if (ID.startsWith("plan-") && docFile.endsWith("-plan.md")) {
        planApproval = true; // recorded on the entry: the board and ds review-input read it, not the id
        const sec = plainSection(readFileSync(docFile, "utf8"));
        if (!sec) return refuse(`${ID}: the plan ${basename(docFile)} has no "## ${PLAIN_HEADING}" section — add it near the top with the five lines ${PLAIN_LABELS.map((l) => `- **${l}:**`).join(" ")} (conventions/plan-shape.md), then ask again`);
        if (sec.missing.length) refuse(`${ID}: the "## ${PLAIN_HEADING}" section of ${basename(docFile)} is missing ${sec.missing.map((l) => `- **${l}:**`).join(", ")} — add them, one per line like ${LABEL_FORM("What you get")} (conventions/plan-shape.md), then ask again`);
        plainLines = sec.lines;
        // R5: a plan already approved needs a complete revision note, newer than the saved approved copy's.
        const approved = chomp((await runCmd([SS, STATE, "plan-approved", docFile])).out) === "yes";
        if (approved) {
          const revs = planRevisions(readFileSync(docFile, "utf8"));
          const newest = revs[0];
          const copy = approvedCopyPath(docFile);
          const copyRev = existsSync(copy) ? (planRevisions(readFileSync(copy, "utf8"))[0]?.rev ?? 1) : 1;
          const fix = `add it right under "## ${PLAIN_HEADING}" (conventions/plan-shape.md, "The revisions section"), then ask again`;
          if (!newest) refuse(`${ID}: ${basename(docFile)} was approved before and has no "## Revisions" note — write "### Rev ${copyRev + 1} — <YYYY-MM-DD> — <short reason>" with the lines ${REVISION_LABELS.map((l) => `- **${l}:**`).join(" ")} (one per line, form ${LABEL_FORM("What changed")}); ${fix}`);
          if (newest.missing.length) refuse(`${ID}: the newest revision note (Rev ${newest.rev}) of ${basename(docFile)} is missing ${newest.missing.map((l) => `- **${l}:**`).join(", ")} (one per line, like ${LABEL_FORM("What changed")}) — ${fix}`);
          if (newest.rev <= copyRev) refuse(`${ID}: the newest revision note of ${basename(docFile)} is Rev ${newest.rev}, but the approved version already has Rev ${copyRev} (no earlier note counts as Rev 1) — add "### Rev ${copyRev + 1} — <YYYY-MM-DD> — <short reason>" for this change; ${fix}`);
          revLines = newest.lines; revNum = newest.rev;
        }
      } else {
        const sec = plainSection(readFileSync(docFile, "utf8"));
        if (sec && !sec.missing.length) plainLines = sec.lines;
      }
    }
  }

  if (ASKED && !(DECIDE && planApproval))
    bad("--asked goes with a plan approval decided while the operator is away (a plan-* id, --doc <…-plan.md>, --afk-risk medium)");
  if (DECIDE && planApproval && AFK_RISK === "low")
    refuse(`NOT decided — ${ID}: a plan approval is never low: rate it medium (after you reviewed your own plan once more) with --recommend approved, or high`);
  if (DECIDE && planApproval && SUG !== "approved")
    refuse(`NOT decided — ${ID}: a plan approval decided as medium takes the option \`approved\` (--recommend approved); anything else waits for the operator as high`);
  // Advice to wait names what blocks the work. PR questions, plan approvals, mirrored pickers and the loop's own cards are left alone.
  if (!BLOCKED_BY && !PR && !planApproval && !PICKER_TID && ASKER !== "loop" && ASKER !== "sweep" && waits(SUG))
    refuse(`NOT on the board — you recommend "${SUG}", which waits, parks or files the work: recommend doing it now, or name what stops it now with --blocked-by "<another unit, PR, person or date it needs, or a size that needs its own plan>" ("not urgent" or "outside the first plan" is no blocker; conventions/escalation.md, "Advise now"). --blocked-by goes with the --title/--option form`);
  if (SELF_START && !(planApproval && SUG === "approved")) bad("--self-start goes with a plan approval (a plan-* id, --doc <…-plan.md>) that recommends the option `approved`");
  if (DECIDE) return decide();
  // small-plans-start-themselves: the store decides (squad-state.sh self-start-plan); a refusal is asked the normal way.
  let selfStartRefused = "";
  if (SELF_START) {
    const why = await selfStart();
    if (!why) return 0;
    selfStartRefused = why;
    writeOut(`Not started by itself: ${why}. Asking the operator instead.\n`);
  }

  // side-loop-host u8b: a side member's picker hook runs this on main (picker-hook-ts, a split call), where the
  // backend's `current` would name main's view of the side path: the card is the member row's `<host>::<path>` id.
  const linked = linkWt();
  const wt = linked ?? chomp((await runCmd([BACKEND, "current"])).out);
  // Only a BLOCKING question stops the squad; a non-blocking one (a follow-up to file) just queues.
  if (BLOCKING === "true") { const rc = await ss([STATE, "set-status", "waiting-on-you"]); if (rc !== 0) return rc; }
  let picker: Record<string, any> = {};
  if (PICKER_TID) picker = { source: "picker", tool_use_id: PICKER_TID, transcript_path: PICKER_TPATH, picker_answerable: PICKER_ANS === "true", ...PERMISSION };
  if (UNIT) picker = { ...picker, unit: UNIT };
  picker = { ...picker, ...threaded };
  if (planApproval) picker = { ...picker, plan_approval: true };
  if (AFK_RISK) picker = { ...picker, afk_risk: AFK_RISK, risk_why: RISK_WHY };
  if (BLOCKED_BY) picker = { ...picker, why_not_now: BLOCKED_BY };
  if (selfStartRefused) picker = { ...picker, self_start_refused: selfStartRefused };
  {
    const rc = await ss([STATE, "enqueue-question", ID, ASKER, BLOCKING, Q, wt, SUG, WHY, OPTS, TITLE, JSON.stringify(CHOICES), JSON.stringify(picker), PR, DOC_PATH]);
    if (rc !== 0) return rc; // wt: resolve clears its note
  }

  // Receipt: trust the file, not the commands above.
  const after = readJson(STATE);
  if (!arr(after?.waiting_on_you).some((q) => q?.id === ID)) refuse(`NOT on the board — '${ID}' is missing from ${STATE} after enqueue`);

  // The predecessor, still open, closes now that its follow-up is on the board.
  let continued = FOLLOWS !== "";
  if (closes && (await ss([STATE, "resolve-question", closes, "--answer", `continued in ${ID}: ${BECAUSE}`, "--via", "reality"])) !== 0) {
    continued = false;
    writeErr(`ask-operator: ${ID} is on the board, but ${closes} could not be closed — close it: ${SS} ${STATE} resolve-question ${closes} --answer "continued in ${ID}" --via reality\n`);
  }

  // U86: one PR has one open question — close the open one with a note naming the new id.
  if (PR) {
    for (const q of arr(readJson(STATE)?.waiting_on_you)) {
      if (interp(q?.pr) !== PR || q?.id === ID) continue;
      const old = interp(q?.id);
      if (!old) continue;
      await runCmd([SS, STATE, "resolve-question", old, "--answer", `replaced by question ${ID}`, "--via", "reality"]);
    }
  }
  writeOut(`ON BOARD: ${ID} (${BLOCKING === "true" ? "blocking" : "non-blocking"}) — ${HEAD}\n`);
  if (!TITLE) writeErr('ask-operator: you used the old form — next time give --title, --option "<label>" "<what happens>" (2+), --recommend, --why (see conventions/escalation.md)\n');
  if (continued) writeOut(`CONTINUES: ${FOLLOWS} (closed)\n`);
  // Only the cards still open: a same-PR one was just closed above, whatever the flag said.
  const left = new Set(arr(readJson(STATE)?.waiting_on_you).map((q) => q?.id));
  const apart = mine.filter((q) => left.has(q?.id)).map((q) => interp(q.id));
  if (SEPARATE && apart.length) writeOut(`SEPARATE from: ${apart.join(", ")}\n`);
  let rc = 0;
  // A side member's terminal has no card on main to note: the board entry is the whole signal.
  if (!linked && (!wt || (await runCmd([BACKEND, "ping", wt, `NEEDS YOU: ${HEAD}`])).rc !== 0)) {
    writeErr(`ask-operator: on the board but NOT pinged (no card note on ${wt || "your worktree"}) — say so in your reply\n`);
    rc = 3;
  }

  // What the agent pastes into its own terminal reply, so the operator sees it where they read.
  writeOut(`\nPut this in your reply, then stop:\n  NEEDS YOU: ${HEAD}\n  Suggested: ${SUG} — ${WHY}\n  Answer here, or run /ds-q for the picker.\n${revLines.length ? `  Revision (Rev ${revNum}):\n${revLines.map((l) => `    ${l.label}: ${l.text}\n`).join("")}` : ""}${plainLines.map((l) => `  ${l.label}: ${l.text}\n`).join("")}`);
  return rc;

  // "" when the plan started, else why not.
  async function selfStart(): Promise<string> {
    const extras = { ...threaded, plan_approval: true, ...(UNIT ? { unit: UNIT } : {}) };
    const r = await runCmd([SS, STATE, "self-start-plan", ID, ASKER, BLOCKING, Q, "", SUG, WHY, OPTS, TITLE, JSON.stringify(CHOICES), JSON.stringify(extras), "", DOC_PATH,
      JSON.stringify({ line: SELF_START, direction: DIRECTION, plan: realpathSync(resolve(DOC)) })]);
    if (r.rc !== 0) return chomp(r.err).split("\n").at(-1)!.replace(/^squad-state: (self-start-plan: )?/, "") || `squad-state.sh failed (exit ${r.rc})`;
    if (r.err) writeErr(r.err);
    await closeFollowed("started");
    writeOut(`STARTED BY ITSELF: ${ID} — ${HEAD}\n  On the operator's answer to ${DIRECTION}. The board shows them what started, with OK and Stop it; nothing waits for it.\n`);
    writeOut(`Hand it over now (~/.dev-studio/bin/role/approve-handoff.sh <state> ${DOC} <lead_wt>), and say in your reply that it started by itself, not that the operator approved it.\n`);
    return "";
  }

  // The question this one continues, still open, closes with it.
  async function closeFollowed(done: string): Promise<void> {
    if (closes && (await ss([STATE, "resolve-question", closes, "--answer", `continued in ${ID}: ${BECAUSE}`, "--via", "reality"])) !== 0)
      writeErr(`ask-operator: ${ID} is ${done}, but ${closes} could not be closed — close it: ${SS} ${STATE} resolve-question ${closes} --answer "continued in ${ID}"\n`);
  }

  // afk-decide: the question answered at once with the recommendation via afk, never on the board (squad-state.sh
  // decide-question); a re-asked open card closes with it.
  async function decide(): Promise<number> {
    let extras: Record<string, any> = { afk_risk: AFK_RISK, risk_why: RISK_WHY, ...threaded };
    if (UNIT) extras = { ...extras, unit: UNIT };
    if (planApproval) extras = { ...extras, plan_approval: true };
    if (BLOCKED_BY) extras = { ...extras, why_not_now: BLOCKED_BY };
    const dec = { risk: AFK_RISK, why: RISK_WHY, unit: UNIT, plan: DOC_PATH, asked: ASKED };
    const rc = await ss([STATE, "decide-question", ID, ASKER, BLOCKING, Q, "", SUG, WHY, OPTS, TITLE, JSON.stringify(CHOICES), JSON.stringify(extras), "", DOC_PATH, JSON.stringify(dec)]);
    if (rc !== 0) return rc;
    const r = await runCmd([SS, STATE, "question", ID]);
    const got = r.rc === 0 ? JSON.parse(r.out) : null;
    if (got?.status !== "answered") refuse(`NOT decided — '${ID}' is not answered in the loop's store after decide-question`);
    await closeFollowed("decided");
    writeOut(`DECIDED: ${ID} (afk, ${AFK_RISK}) — ${HEAD}\n  Taken: ${SUG} — ${WHY}\n`);
    writeOut("Carry on as if the operator had answered it; the PR merges as usual.\n");
    if (planApproval) writeOut(`The plan counts as approved: hand it over as for the operator's nod (~/.dev-studio/bin/role/approve-handoff.sh <state> ${DOC} <lead_wt>).\n`);
    writeOut("Say in your reply what you decided and why; the operator can change it later.\n");
    return 0;
  }
}
