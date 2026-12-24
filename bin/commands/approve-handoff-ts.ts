// ds approve-handoff-ts — a Thinker approves its plan and hands it to the Lead (U192): what bin/role/approve-handoff.sh runs.
import { copyFileSync, existsSync, mkdtempSync, accessSync, constants, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { ROOT, readJson, run as runCmd, writeErr, writeOut } from "../lib/shared";
import { planQuestionId, planQuestions } from "../loop/squad/plan-approved";

export const help = `<state> <plan> <lead_wt> — dry-run register-plan, approve the plan, resolve its question, hand it to the Lead (approve-handoff.sh)`;

export async function run(argv: string[]): Promise<number> {
  const SS = join(ROOT, "bin", "role", "squad-state.sh");
  const ORCH = process.env.ORCH || join(ROOT, "bin", "role", "orch.sh");
  const usage = (): number => { writeErr("usage: approve-handoff.sh <state> <plan> <lead_wt>\n"); return 2; };
  if (argv.length !== 3) return usage();
  const [STATE, PLAN_ARG, LEAD_WT] = argv;
  const PLAN = PLAN_ARG ? resolve(PLAN_ARG) : PLAN_ARG;
  if (!STATE || !PLAN_ARG || !LEAD_WT) return usage();
  if (!existsSync(STATE) || !isFile(STATE)) { writeErr(`approve-handoff: no state file at ${STATE}\n`); return 1; }
  try { accessSync(PLAN, constants.R_OK); } catch { writeErr(`approve-handoff: cannot read plan '${PLAN_ARG}'\n`); return 1; }

  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir() || "/tmp", "approve-handoff."));
  try {
    const scratch = join(dir, "state.json");
    copyFileSync(STATE, scratch);
    const dry = await runCmd([SS, scratch, "register-plan", PLAN]);
    if (dry.rc !== 0) {
      writeErr(dry.err);
      writeErr(`approve-handoff: register-plan refused '${PLAN_ARG}' — nothing in ${STATE} changed; fix the plan and retry\n`);
      return 1;
    }
    writeErr(dry.err);
    const nUnits = dry.out.split("\n").filter((l) => l !== "").length;

    const ap = await runCmd([SS, STATE, "approve-plan", PLAN]);
    writeOut(ap.out); writeErr(ap.err);
    if (ap.rc !== 0) return ap.rc;
    const topic = basename(STATE, ".json");
    const st = readJson(STATE);
    const QID = planQuestionId(topic, PLAN);
    // The newest open one: a re-ask under a new id is the question the operator was answering.
    const open = planQuestions<any>(st?.waiting_on_you ?? [], topic, PLAN).at(-1);
    let cleared: string, self: { title?: string; answer?: string; direction?: string } | null = null;
    if (open) {
      const rq = await runCmd([SS, STATE, "resolve-question", String(open.id), "--answer", "approved"]);
      writeOut(rq.out); writeErr(rq.err);
      if (rq.rc !== 0) return rq.rc;
      cleared = `${open.id} resolved`;
    } else {
      // The board's answer closes the question before the Thinker gets here: that is no mismatch.
      const done = await answered(SS, STATE, topic, PLAN);
      if (!done && (st?.autonomy ?? "checkpoints") !== "lfg") writeErr(`approve-handoff: warning: no open question '${QID}' in ${STATE} — queue left alone (was approval asked under a different id?)\n`);
      // small-plans-start-themselves: a plan the store started has no operator approval to hand over.
      self = done?.self_start ?? null;
      cleared = `no open '${QID}' question to resolve${done ? `, ${done.id} already answered` : ""}`;
    }
    // U269: the approval widens the squad's framing — say so in the state (once per plan) and in the handoff.
    const date = new Date().toISOString().slice(0, 10);
    const stNow = readJson(STATE);
    const framing = String(stNow?.framing ?? "");
    const pname = basename(PLAN);
    const pick = self ? `"${self.title}: ${self.answer}" (${self.direction})` : "";
    const [mark, note] = self ? [`${pname} started by itself on`, `${pname} started by itself on the operator's pick ${pick}`] : [`operator approved ${pname};`, `operator approved ${pname}`];
    if (!framing.includes(mark)) {
      const next = `${framing}${framing ? " " : ""}· ${date}: ${note}; the squad builds it`;
      const sf = await runCmd([SS, STATE, "set-framing", next]);
      writeOut(sf.out); writeErr(sf.err);
      if (sf.rc !== 0) return sf.rc;
    }
    // A squad still on waiting-on-you with nothing left open runs again (an answer outside `answer()`, or one from before it ended the wait).
    const now = readJson(STATE);
    if (now?.status === "waiting-on-you" && !(now.waiting_on_you ?? []).length) {
      const ss = await runCmd([SS, STATE, "set-status", "running"]);
      writeOut(ss.out); writeErr(ss.err);
      if (ss.rc !== 0) return ss.rc;
    }
    const word = self ? `Started by itself (register-plan dry-run passed: ${nUnits} units). Ready to build.\nThis small plan started by itself for squad ${topic} on ${date}, on the operator's pick ${pick}; they were not asked to approve it and can stop it from the board. It is in approved_plans`
      : `Approved (${cleared}, register-plan dry-run passed: ${nUnits} units). Ready to build.\nThe operator approved this plan for squad ${topic} on ${date} (it is in approved_plans)`;
    const body = `report-path=${PLAN}\n${word}. It widens the squad's framing: build it.`;
    const sent = await runCmd([ORCH, "send-worker", LEAD_WT, "handoff", body]);
    writeOut(sent.out); writeErr(sent.err);
    if (sent.rc !== 0) return sent.rc;
    writeOut(`approve-handoff: ${PLAN} ${self ? "started by itself" : "approved"} (${cleared}, ${nUnits} units) and handed off to ${LEAD_WT}\n`);
    return 0;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The answered approval question for this plan, among the latest answers, or null.
async function answered(ss: string, state: string, topic: string, plan: string): Promise<any> {
  const list = await runCmd([ss, state, "answered-questions", "--limit", "20"]);
  if (list.rc !== 0) return null;
  for (const id of new Set(list.out.split("\n").map((l) => l.split("\t")[1] ?? "").filter((i) => i.startsWith("plan-")))) {
    const q = await runCmd([ss, state, "question", id]);
    if (q.rc !== 0) continue;
    try { const x = JSON.parse(q.out); if (planQuestions([x], topic, plan).length) return x; } catch { /* not JSON: not a match */ }
  }
  return null;
}

function isFile(p: string): boolean { try { return require("node:fs").statSync(p).isFile(); } catch { return false; } }
