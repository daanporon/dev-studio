// operator.ts — helpers the ported operator commands share (U263): a `ds … want|request` call that keeps
// this process's stdio, jq's raw/@tsv/string-interpolation renderings of a JSON value, bash's `read` split,
// and the helpers those commands call (limitSrc, shipMode, skipLensesProblem).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, stateRoot, readIfs } from "./shared";
import { PROVIDER_SETTINGS } from "../backend/registry";
import { confWord, textWord } from "./lib";
import { ownHostLine, ownText } from "./settings-rows.ts";
import { isHostKey } from "./host-settings.ts";
import { limitFromEnv } from "../loop/settings/limits.ts";
import { ticketUrlProblem } from "../loop/squad/plan-lines.ts";
import { ticketWatchEventsProblem, ticketWatchProblem } from "../loop/squad/ticket-watch-config.ts";
import { watchFoldersProblem } from "../loop/squad/watch-folders-config.ts";

/** `exec "$ROOT/bin/ds" --state "$STATE" <args>`: the loop's CLI with this process's stdio; returns its exit code. */
export async function dsExec(args: string[]): Promise<number> {
  try {
    const p = Bun.spawn([join(ROOT, "bin", "ds"), "--state", stateRoot(), ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return await p.exited;
  } catch { return 127; }
}

/** `--wait <s>` for a `ds` call when the front gave one (`wait_args`). */
export const waitArgs = (wait: string): string[] => (wait ? ["--wait", wait] : []);

/** jq -r of a value: a string raw, null `null`, anything else compact JSON. */
export function jqRaw(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "null";
  return JSON.stringify(v);
}
/** jq's `// ""`: null, false and a missing field read as empty. */
export const jqOr = (v: unknown): unknown => (v === null || v === undefined || v === false ? "" : v);

/** jq @tsv of one value (null empty; \t \n \r \\ escaped). */
export function tsvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

/** `read -r a b c` on the default IFS: n-1 whitespace-separated words, the rest of the line (trimmed) in the last. */
export const readFields = (line: string, n: number): string[] => readIfs(line, n);

/** The non-blank, non-comment lines of a conf (`grep -vE '^[[:space:]]*(#|$)'`). */
export function confLines(text: string): string[] {
  return text.split("\n").filter((l, i, a) => !(i === a.length - 1 && l === "") && !/^[ \t\n\v\f\r]*(#|$)/.test(l));
}

/** awk's `$1==k` first row of a conf text: its whitespace-split fields, or null. */
export function awkRow(text: string, k: string): string[] | null {
  for (const line of text.split("\n")) {
    const f = line.split(/[ \t]+/).filter((w) => w !== "");
    if (f[0] === k) return f;
  }
  return null;
}

/** The effective roster of a project's roles.conf text over the default's (U267, bin/loop/settings/roster.ts):
 *  the default's lines in order, a project line in its role's place, a project-only role after them.
 *  A role named twice keeps its last line, as the loop does. */
export function rosterLines(own: string, dflt: string): string[] {
  const name = (l: string): string => l.split(/[ \t]+/).filter((w) => w !== "")[0] ?? "";
  return [...new Map([...confLines(dflt), ...confLines(own)].map((l): [string, string] => [name(l), l])).values()];
}

/** The ds_limit env var name (the old shell lib ds_limit_env). */
const ENV_NAMES: Record<string, string> = { context_warn: "DS_RESUME_MAX_CTX", limit_pct: "DS_SWEEP_LIMIT_PCT",
  pick_session_max: "DS_PICK_SESSION_MAX", pick_weekly_max: "DS_PICK_WEEKLY_MAX", unit_token_x: "DS_UNIT_TOKEN_X",
  auto_merge: "DS_LOOP_AUTO_MERGE" };
export const limitEnvName = (key: string): string => ENV_NAMES[key] ?? `DS_LIMIT_${key.toUpperCase()}`;

/** ds_limit_src <label> <key>: [value, env|override|default|unset]; the override is the project's limits.conf rows. */
export function limitSrc(label: string, key: string): [string, string] {
  // U25, KTD16: a `[host]` key is this host's (env|host|default); the project's row of it is unread.
  if (isHostKey(key)) { const h = ownHostLine(key, limitEnvName(key)); return [h.value?.split(/\s+/)[0] ?? "", h.source ?? "unset"]; }
  const ev = limitFromEnv(key) ?? "";
  if (ev) return [ev, "env"];
  const own = textWord(ownText(label, "limits.conf"), key);
  if (own) return [own, "override"];
  const v = confWord(join(ROOT, "conventions", "limits.conf"), key);
  return v ? [v, "default"] : ["", "unset"];
}

/** ds_ship_mode <label> [<repo>]: the project's override (its ship-mode row), else the first projects.conf row
 *  naming the label (or, given a repo, a selector the repo path contains), else ce-pipeline. */
export function shipMode(label: string, repo = ""): string {
  const mode = (ownText(label, "ship-mode").split("\n")[0] ?? "").replace(/[ \t\n\v\f\r]/g, "");
  if (mode) return mode;
  const conf = join(ROOT, "conventions", "projects.conf");
  if (existsSync(conf)) {
    for (const line of readFileSync(conf, "utf8").split("\n")) {
      const [sel, mode] = readFields(line, 3);
      if (!sel || sel.startsWith("#") || !mode) continue;
      if (sel === label || (repo && repo.includes(sel))) return mode;
    }
  }
  return "ce-pipeline";
}

export const SHIP_MODES = "ce-pipeline no-mistakes direct-PR local-only";

/** ds_review_skip_lenses_problem: why a review_skip_lenses value is invalid; "" when it is valid. */
export function skipLensesProblem(v: string): string {
  if (v === "-") return "";
  let lenses = v.split(",");
  if (v === "" || v.startsWith(",") || v.endsWith(",") || v.includes(",,")) lenses = [""];
  for (const lens of lenses) {
    if (!/^[a-z][a-z0-9_-]*$/.test(lens)) return `review_skip_lenses must be comma-separated lowercase lens names, or - (got '${v}')`;
    const n = lens.replace(/-reviewer$/, "").replace(/-researcher$/, "");
    if (n === "correctness") return `review_skip_lenses cannot drop correctness: every review runs it (got '${v}')`;
  }
  return "";
}

function briefingDaysOk(v: string): boolean {
  if (v === "daily") return true;
  if (v === "") return false;
  const d = "(mon|tue|wed|thu|fri|sat|sun)";
  const re = new RegExp(`^${d}(-${d})?$`);
  return v.split(",").every((part) => re.test(part));
}

/** Why an `afk_working_hours` value is refused (automatic-afk-working-hours): `off` or `<days>@HH:MM-HH:MM`, one word
 *  (the board keeps a setting's first word), days as briefing_days takes them, the start before the end on one day. */
function workingHoursProblem(v: string): string {
  if (v === "off") return "";
  const m = /^([^@\s]+)@([^@\s-]+)-([^@\s-]+)$/.exec(v);
  if (!m) return `afk_working_hours must be off or <days>@HH:MM-HH:MM, like mon-fri@09:00-18:00, with no spaces (got '${v}')`;
  if (!briefingDaysOk(m[1])) return `afk_working_hours: the days must be daily, or comma-separated mon..sun days and ranges like mon-fri, mon,wed,fri (got '${m[1]}')`;
  const t = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  if (!t.test(m[2]) || !t.test(m[3])) return `afk_working_hours: the times must be HH:MM, 24h (00:00-23:59) (got '${m[2]}-${m[3]}')`;
  if (m[2] >= m[3]) return `afk_working_hours: the start must be before the end, on the same day (got '${m[2]}-${m[3]}'; hours that cross midnight are not supported)`;
  return "";
}

const posNum = (v: string): boolean => /^[0-9]+(\.[0-9]+)?$/.test(v) && Number(v) > 0;

/** Why `val` is not a valid value for the limits.conf `key` (the shape checks limits.sh set makes once
 *  the key is known); "" when it is valid. Shared by limits-ts.ts and bin/loop/settings/settings.ts. */
export function limitValueProblem(key: string, val: string): string {
  const WS = /[ \t\n\v\f\r]/;
  const isTime = key === "briefing_time" || key === "review_time", isDays = key === "briefing_days" || key === "review_days";
  if (isTime || isDays) { /* validated by the shape checks below */ }
  else if (key === "review_risk_paths") {
    if (val === "" || WS.test(val)) return "review_risk_paths must be comma-separated shell globs, or -";
  } else if (key === "feedback_repo") {
    // ds-feedback-github-issues U1: the GitHub repo feedback issues go to, owner/name, or - (off).
    if (val !== "-" && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(val)) return `feedback_repo must be owner/name, or - (got '${val}')`;
  } else if (key === "ticket_url") {
    const why = ticketUrlProblem(val);
    if (why) return why;
  } else if (key === "watch_folders") {
    // watched folders U1: the folders whose changes by others the morning brief reports, or -.
    const why = watchFoldersProblem(val);
    if (why) return why;
  } else if (key === "ticket_watch") {
    // ticket-watch U1: where the ticket watch reads, `<provider>:<scope>` entries (linear:PRD,OPS), or -.
    const why = ticketWatchProblem(val);
    if (why) return why;
  } else if (key === "ticket_watch_events") {
    const why = ticketWatchEventsProblem(val);
    if (why) return why;
  } else if (key === "afk_working_hours") {
    const why = workingHoursProblem(val);
    if (why) return why;
  } else if (key === "tracker_assignee") {
    if (val !== "-" && !/^[A-Za-z0-9._+@-]+$/.test(val)) return `tracker_assignee must be a Linear email or display name without spaces, or - (got '${val}')`;
  } else {
    const wide = key === "expected_checks" || key === "review_skip_lenses";
    if (val === "" || (wide ? /[^A-Za-z0-9._,-]/ : /[^A-Za-z0-9._-]/).test(val)) return `bad value '${val}'`;
  }
  if (isTime && !/^(off|([01][0-9]|2[0-3]):[0-5][0-9])$/.test(val)) return `${key} must be off or HH:MM, 24h (00:00-23:59) (got '${val}')`;
  if (isDays && !briefingDaysOk(val)) return `${key} must be daily, or comma-separated mon..sun days and ranges like mon-fri, mon,wed,fri, mon-wed,fri (got '${val}')`;
  if (key === "compact_mode_studio") { if (!["compact", "off"].includes(val)) return `${key} must be compact or off (got '${val}')`; }
  else if (key === "studio_move") { if (!["auto", "ask", "off"].includes(val)) return `${key} must be auto, ask or off (got '${val}')`; }
  else if (key === "board_https" || key === "web_terminal") { if (!["off", "tailscale"].includes(val)) return `${key} must be off or tailscale (got '${val}')`; }
  else if (key === "link_listen") { if (!["auto", "on", "off"].includes(val)) return `${key} must be auto, on or off (got '${val}')`; }
  else if (key.startsWith("compact_mode_")) { if (!["compact", "clear", "off"].includes(val)) return `${key} must be compact, clear or off (got '${val}')`; }
  if (key === "auto_merge" && !["off", "squash", "merge", "rebase"].includes(val)) return `${key} must be off, squash, merge or rebase (got '${val}')`;
  if (key === "base_update" && !["merge", "rebase"].includes(val)) return `${key} must be merge or rebase (got '${val}')`;
  if (key === "feedback" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "builder_host_brake" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "herdr_sound" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "side_hosts" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "debrief" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "thinker_spend" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "thinker_threads" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "afk_hours" && !/^[1-9][0-9]{0,4}$/.test(val)) return `${key} must be whole hours, 1 or more (got '${val}')`;
  if (key === "thinker_rule_min" && !/^[0-9]+$/.test(val)) return `${key} must be whole minutes (got '${val}')`;
  if (key === "unblock_first" && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if ((key === "ticket_required" || key === "plan_self_start") && !["on", "off"].includes(val)) return `${key} must be on or off (got '${val}')`;
  if (key === "tracker" && !["none", "linear"].includes(val)) return `${key} must be none or linear (got '${val}')`;
  if (key === "worktree_provider" && !(PROVIDER_SETTINGS as readonly string[]).includes(val)) return `${key} must be ${PROVIDER_SETTINGS.join(", ")} (got '${val}')`;
  switch (key) {
    case "review_block_severity": case "review_block_severity_risky":
      if (!["P0", "P1", "P2", "P3"].includes(val)) return `${key} must be P0, P1, P2 or P3 (got '${val}')`;
      break;
    case "review_risk_paths":
      if (val.startsWith(",") || val.endsWith(",") || val.includes(",,")) return "review_risk_paths must be comma-separated shell globs, or -";
      break;
    case "review_skip_lenses":
      return skipLensesProblem(val);
    case "review_delta_wide_lines": case "review_delta_full_lines": case "review_unit_max": case "flow_stuck_floor_min": case "flow_quiet_min": case "needs_grace_min": case "refusal_needs_min": case "lead_card_needs_h":
    case "loop_stall_banner_n": case "loop_stall_banner_min": case "expose_down_min": case "expose_warn_min": case "chat_quiet_s": case "chat_queue_min": case "msg_chase_min": case "rest_min": case "msg_reply_alert_min": case "archive_debrief_min": case "reopen_idle_min": case "prompt_wait_min": case "empty_turn_min": case "gone_min": case "reviewer_idle_h": case "unit_spend_max": case "unit_spend_stop_x": case "reset_auto_use_h": case "reset_heads_up_h":
      if (/[^0-9]/.test(val)) return `${key} must be a non-negative integer (got '${val}')`;
      break;
    case "feedback_draft_batch":
      if (!/^\d+$/.test(val) || Number(val) < 1 || Number(val) > 100) return `feedback_draft_batch must be a whole number from 1 to 100 (got '${val}')`;
      break;
    case "tick_alarm_ms":
      if (!/^\d+$/.test(val)) return `tick_alarm_ms must be a non-negative integer of ms, 0 = off (got '${val}')`;
      break;
    case "tick_alarm_windows":
      if (!/^\d+$/.test(val) || Number(val) < 1 || Number(val) > 20) return `tick_alarm_windows must be a whole number from 1 to 20 (got '${val}')`;
      break;
    case "briefing_merges_lag_min":
      if (!/^\d+$/.test(val) || Number(val) > 120) return `briefing_merges_lag_min must be whole minutes from 0 to 120 (got '${val}')`;
      break;
    case "chat_files_keep_d":
      if (!/^\d+$/.test(val) || Number(val) < 1 || Number(val) > 365) return `chat_files_keep_d must be whole days from 1 to 365 (got '${val}')`;
      break;
    case "notes_cap":
      if (!/^\d+$/.test(val) || Number(val) < 1 || Number(val) > 100) return `notes_cap must be a whole number from 1 to 100 (got '${val}')`;
      break;
    case "expose_stop_s":
      if (!/^\d+$/.test(val) || Number(val) < 10 || Number(val) > 100) return `expose_stop_s must be whole seconds from 10 to 100 (got '${val}')`;
      break;
    case "max_builders":
      if (val !== "-" && (val.startsWith("0") || /[^0-9]/.test(val))) return `max_builders must be a positive integer, or - for no limit (got '${val}')`;
      break;
    case "max_light_builders":
      if (val === "" || /[^0-9]/.test(val)) return `max_light_builders must be a non-negative integer (got '${val}')`;
      break;
    case "light_lane_cpu_h":
      if (!posNum(val)) return `light_lane_cpu_h must be a positive number of CPU-hours (got '${val}')`;
      break;
    case "github_budget_share":
      if (!posNum(val) || Number(val) > 1) return `github_budget_share must be a number above 0 and at most 1 (got '${val}')`;
      break;
    case "restart_rss_gb":
    case "agent_mem_max_gb":
      if (val !== "-" && !posNum(val)) return `${key} must be a positive number of GB, or - for off (got '${val}')`;
      break;
  }
  return "";
}
