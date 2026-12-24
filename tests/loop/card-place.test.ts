// cardPlace (bin/board/card-place.ts): which Studio cards are Needs-you asks, wait on a squad's row, are not shown or are held back.
import { Glob } from "bun";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CARD_KINDS, cardPlace, debriefTopic } from "../../bin/board/card-place.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { alertGone, dropAlerts } from "../../bin/loop/reconcilers/alerts.ts";
import { checkCardSources } from "./card-sources.ts";

const NOW = Date.parse("2026-11-13T12:00:00Z") / 1000;
const ago = (min: number) => new Date((NOW - min * 60) * 1000).toISOString().replace(/\.\d+Z$/, "Z");

describe("cardPlace", () => {
  test.each([
    ["studio.ctx by id", { id: "loop-studio.ctx-1abc", title: "studio.ctx", since: ago(500) }],
    ["old sweep studio.ctx", { id: "sweep-studio.ctx-1", title: "Studio context is high", since: ago(500) }],
    ["Restart failed by kind", { kind: "restart_failed", id: "x", title: "bank · lead: Restart failed" }],
    ["Reviews stopped by kind", { kind: "review_stopped", id: "x", title: "t" }],
    ["refusal by kind", { kind: "loop_refusal", id: "x", title: "Loop action refused" }],
    ["cancel failed by kind", { kind: "cancel_failed", id: "x", title: "Cancellation failed" }],
    ["account skills", { id: "sweep-account-skills.acct-12", title: "t" }],
    ["Agent broke again, past grace", { id: "loop-member_1-a", title: "sq · lead: Agent broke again", since: ago(30) }],
    ["Agent presence unknown, past grace", { id: "loop-member_1-a", title: "Agent presence unknown", since: ago(30) }],
    ["Agent broken kind, past grace", { kind: "agent_broken", id: "x", title: "t", since: ago(11) }],
    ["out of credits, past grace", { kind: "out_of_credits", id: "loop-studio.limit-x", title: "Studio out of credits", since: ago(60) }],
    ["Studio's account removed", { id: "loop-studio.limit-y", title: "Studio's account removed", since: ago(60) }],
    ["brief waits on the operator", { id: "brief-2026-11-16", title: "New morning brief" }],
    ["finished squad waits on Close squad", { kind: "poke_unanswered", reason: "all-done", id: "x", title: "Wrap-up stalled: Lead did not answer" }],
    ["a kept card with no since", { kind: "agent_broken", id: "x", title: "t" }],
    ["Unit spending a lot", { kind: "runaway_unit", id: "x", title: "Unit spending a lot" }],
    ["Builder paused for spend", { kind: "runaway_pause", id: "x", title: "Builder paused for spend" }],
    ["Main is red", { kind: "main_red", id: "x", title: "Main is red: tests" }],
  ])("needs: %s", (_n, a) => expect(cardPlace(a, NOW)).toBe("needs"));

  test.each([
    ["a card from before kinds that nothing tells", { id: "loop-rca_wt-a", title: "sq · lead: Red PR still blocked" }],
    ["Poke unanswered with no squad", { kind: "poke_unanswered", id: "x", title: "sq · lead: Poke unanswered" }],
    ["Loop stalled", { id: "loop-stall-1", title: "Loop stalled" }],
    ["Stop command failed", { kind: "stop_failed", id: "x", title: "Stop command failed" }],
    ["a squad kind with no squad", { kind: "pr_stale", id: "x", title: "Red PR still blocked", since: ago(1) }],
  ])("needs, nothing to sit on: %s", (_n, a) => expect(cardPlace(a, NOW)).toBe("needs"));

  test("a merge card from a rate limit is not shown", () => {
    expect(cardPlace({ kind: "merge_card", id: "x", title: "Auto-merge not armed", text: "GraphQL: API rate limit already exceeded" }, NOW)).toBe("quiet");
  });

  const red = { kind: "pr_stale", id: "x", squad: "sq", title: "Red PR still blocked" };
  test("a squad card waits lead_card_needs_h from its first raise, then is needs", () => {
    expect(cardPlace({ ...red, since: ago(11 * 60) }, NOW)).toBe("squad");
    expect(cardPlace({ ...red, since: ago(13 * 60) }, NOW)).toBe("needs");
    expect(cardPlace({ ...red, since: ago(60), first_since: ago(13 * 60) }, NOW)).toBe("needs");
    expect(cardPlace({ ...red, since: ago(1) }, NOW, 10, 240, 0)).toBe("needs");
    expect(cardPlace({ ...red, since: ago(3 * 60) }, NOW, 10, 240, 2)).toBe("needs");
  });
  test("a squad card stays on a held squad's row, and is needs with no row", () => {
    expect(cardPlace({ ...red, since: ago(13 * 60) }, NOW, 10, 240, 12, "held")).toBe("squad");
    expect(cardPlace({ ...red, since: ago(1) }, NOW, 10, 240, 12, "none")).toBe("needs");
  });

  test("a debrief card is needs whatever its id, however old", () => {
    for (const a of [{ reason: "debrief-x", id: "loop-debrief-x-abc", title: "Debrief: x" }, { id: "sweep-debrief-x-1", title: "Debrief: x" },
      { id: "sweep-debrief-x-1", title: "Debrief: x", since: ago(7 * 24 * 60) }, { reason: "debrief-x", id: "loop-debrief-x-abc", since: ago(7 * 24 * 60) }])
      expect(cardPlace(a, NOW)).toBe("needs");
  });
  test("debriefTopic: the reason, else a sweep id; a loop-debrief id alone is not parsed", () => {
    expect(debriefTopic({ reason: "debrief-a-b", id: "loop-debrief-a-b-1x" })).toBe("a-b");
    expect(debriefTopic({ id: "sweep-debrief-a-b-12" })).toBe("a-b");
    expect(debriefTopic({ id: "loop-debrief-a-b-1x" })).toBeNull();
    expect(debriefTopic({ id: "brief-2026-11-16" })).toBeNull();
  });

  test("U9: a squad's request refusal waits on the row for refusal_needs_min, then needs; any other refusal is needs", () => {
    const c = { kind: "loop_refusal", subject: "req:11246", squad: "sq", id: "x", title: "Loop action refused" };
    expect(cardPlace({ ...c, since: ago(5) }, NOW, 10, 240)).toBe("squad");
    expect(cardPlace({ ...c, since: ago(239) }, NOW, 10, 240)).toBe("squad");
    expect(cardPlace({ ...c, since: ago(241) }, NOW, 10, 240)).toBe("needs");
    expect(cardPlace({ ...c, subject: "start:sq", since: ago(5) }, NOW, 10, 240)).toBe("needs");
    expect(cardPlace({ ...c, squad: undefined, since: ago(5) }, NOW, 10, 240)).toBe("needs");
  });

  test("U2: a stopped review of a squad unit waits on the row for refusal_needs_min, then needs; with no squad it is needs", () => {
    const c = { kind: "review_stopped", squad: "sq", id: "x", title: "Reviews stopped: sq U1" };
    expect(cardPlace({ ...c, since: ago(5) }, NOW, 10, 240)).toBe("squad");
    expect(cardPlace({ ...c, since: ago(241) }, NOW, 10, 240)).toBe("needs");
    expect(cardPlace({ ...c, squad: undefined, since: ago(5) }, NOW, 10, 240)).toBe("needs");
  });

  test("a self-healing card is held back until it has lasted needs_grace_min", () => {
    const a = { kind: "agent_broken", id: "x", title: "Agent broken" };
    expect(cardPlace({ ...a, since: ago(2) }, NOW)).toBe("later");
    expect(cardPlace({ ...a, since: ago(9) }, NOW)).toBe("later");
    expect(cardPlace({ ...a, since: ago(10) }, NOW)).toBe("needs");
    expect(cardPlace({ ...a, since: ago(2) }, NOW, 1)).toBe("needs");
    expect(cardPlace({ id: "loop-studio.limit-z", title: "Studio out of credits", since: ago(3) }, NOW)).toBe("later");
  });

  test("provider-billing-fallback U4: an account out of credits is Needs-you after the grace; the moved card is not shown", () => {
    const card = { kind: "out_of_credits", id: "loop-credits.card_muse_default-k", title: "muse/default out of credits" };
    expect(cardPlace({ ...card, since: ago(3) }, NOW)).toBe("later");
    expect(cardPlace({ ...card, since: ago(10) }, NOW)).toBe("needs");
    expect(cardPlace({ kind: "credits_moved", id: "loop-credits.moved_muse_default-k", title: "muse/default out of credits", since: ago(60) }, NOW)).toBe("quiet");
  });

  test("claude-login-ended U3: a login-ended card is Needs-you at once; the moved card is not shown", () => {
    const card = { kind: "login_ended", id: "loop-login.card_claude_x-k", title: "work: login ended" };
    expect(cardPlace({ ...card, since: ago(0) }, NOW)).toBe("needs");
    expect(cardPlace({ kind: "login_moved", id: "loop-login.moved_claude_x-k", title: "claude/x login ended", since: ago(60) }, NOW)).toBe("quiet");
  });

  test("studio.ctx and Restart failed never wait", () => {
    expect(cardPlace({ id: "loop-studio.ctx-1", title: "studio.ctx", since: ago(0) }, NOW)).toBe("needs");
    expect(cardPlace({ kind: "restart_failed", id: "x", title: "t", since: ago(0) }, NOW)).toBe("needs");
  });

  test("the brief and a finished squad never wait", () => {
    expect(cardPlace({ id: "brief-2026-11-16", title: "New morning brief", since: ago(0) }, NOW)).toBe("needs");
    expect(cardPlace({ kind: "poke_unanswered", reason: "all-done", id: "x", title: "t", since: ago(0) }, NOW)).toBe("needs");
  });
});

describe("U287 merge cards", () => {
  const card = { kind: "merge_card", id: "x", title: "Merge-ready PR left open", text: "merge it by hand" };
  test("another cause waits for the grace, then is Needs-you", () => {
    expect(cardPlace({ ...card, since: new Date((NOW - 60) * 1000).toISOString() }, NOW)).toBe("later");
    expect(cardPlace({ ...card, since: new Date((NOW - 3600) * 1000).toISOString() }, NOW)).toBe("needs");
  });
});

describe("loopnotes U3: cards that need a person", () => {
  const cards = [
    { id: "sweep-studio.adopt-1", title: "Studio terminal not adopted" },
    { id: "sweep-x-2", title: "Lifecycle failed" },
  ];
  test("an adopt card and a Lifecycle-failed card are later inside the grace, needs after it", () => {
    for (const c of cards) {
      expect(cardPlace({ ...c, since: new Date((NOW - 60) * 1000).toISOString() }, NOW)).toBe("later");
      expect(cardPlace({ ...c, since: new Date((NOW - 3600) * 1000).toISOString() }, NOW)).toBe("needs");
    }
  });
  test("an unrelated title is needs at once", () => {
    expect(cardPlace({ id: "sweep-other-1", title: "Something else", since: new Date((NOW - 60) * 1000).toISOString() }, NOW)).toBe("needs");
  });
});

// Where every kind goes.
const PLACES: Record<"needs" | "squad" | "quiet", string[]> = {
  needs: ["board_tls", "board_stopped", "link_stopped", "remove_stopped", "pr_read_failing", "ticket_watch_failed", "start_failed",
    "agent_busy", "start_stuck", "start_blocked", "host_tidy", "settings_file", "restart_by_hand", "send_failed", "message_undelivered",
    "action_unhandled", "pr_answer_empty", "pr_human_gates", "leftover_stuck", "merge_card", "out_of_credits", "login_ended", "agent_broken",
    "agent_unknown", "agent_rebroke", "studio_limited", "studio_context", "studio_adopt", "studio_start", "studio_move_up",
    "studio_move_backend", "restart_failed", "lifecycle_failed", "cancel_failed", "account_skills", "questions_dropped", "debrief",
    "archive_slow", "permission_prompt", "dialog_held", "self-review", "reset_expiring", "runaway_unit", "runaway_pause",
    "ext_dep_missing", "main_red", "plan_self_started", "plan_stopped", "disk_low", "ticks_slow", "step_failing", "pause_stuck", "account_wait", "feedback_words", "review_stopped", "loop_refusal", "stop_failed"],
  squad: ["pr_stale", "msg_unanswered", "merge_waits_lead", "work_left", "plan_unapproved", "old_pr_open", "stop_ignored", "rebind_failed",
    "rebind_settle_failed", "run_mail_stuck", "stray_terminal", "duplicate_agent", "poke_not_taken", "poke_unanswered", "nest_drift", "tracker"],
  quiet: ["credits_moved", "login_moved", "gh_cache_cleared"],
};
const HEALS = ["out_of_credits", "agent_broken", "agent_unknown", "agent_rebroke", "pr_read_failing", "ticket_watch_failed", "start_failed",
  "send_failed", "merge_card", "studio_limited", "studio_adopt", "lifecycle_failed"];
const STAYS = ["board_tls", "board_stopped", "link_stopped", "remove_stopped", "settings_file", "restart_by_hand", "leftover_stuck"];

describe("U2: the table of card kinds", () => {
  const rows = Object.entries(PLACES).flatMap(([place, kinds]) => kinds.map((k) => [k, place] as const));

  test("every kind has a row here", () => {
    expect(Object.keys(CARD_KINDS).sort()).toEqual(rows.map(([k]) => k).sort());
    expect(Object.values(CARD_KINDS).filter((k) => k.place === "quiet" && !k.reason).length).toBe(0);
  });

  test.each(rows)("%s is %s", (kind, place) => {
    const card = { kind, id: "x", title: "t", squad: "sq" };
    expect(CARD_KINDS[kind]?.place).toBe(place);
    expect(cardPlace({ ...card, since: ago(500) }, NOW)).toBe(place);
    if (place === "squad") expect(cardPlace({ ...card, since: ago(13 * 60) }, NOW)).toBe("needs");
    if (place === "needs") expect(cardPlace({ ...card, squad: undefined, since: ago(5) }, NOW)).toBe(HEALS.includes(kind) ? "later" : "needs");
    expect(!!CARD_KINDS[kind]?.stays).toBe(STAYS.includes(kind));
  });

  test("a kind the table does not know goes to Needs-you", () => {
    expect(cardPlace({ kind: "something_new", id: "x", title: "t", since: ago(1) }, NOW)).toBe("needs");
  });
});

const ROOT = join(import.meta.dir, "..", "..");
const check = (path: string, text: string) => checkCardSources([{ path, text }], ROOT).problems;

describe("U2: every source names its card", () => {
  test("the sources under bin/loop and bin/review", () => {
    const sources = [...new Glob("bin/{loop,review}/**/*.ts").scanSync(ROOT)].sort().map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
    const found = checkCardSources(sources, ROOT);
    expect(found.problems).toEqual([]);
    expect(found.kinds.size).toBe(Object.keys(CARD_KINDS).length);
  });

  test.each([
    ["an action without a kind", `out.push({ project, squad: "sq", kind: "alert", payload: { title: "T", text: "x" } });`, "card without a kind"],
    ["an alertAction without a kind", `alertAction(store, { project, squad: null, key, title: "T" });`, "card without a kind"],
    ["an alert() without a kind", `await alert(store, project, subject, episode, text, { title: "T" });`, "card without a kind"],
    ["a kind nobody listed", `await alert(store, project, subject, episode, text, { fields: { kind: "new_one" } });`, 'kind "new_one" is not in CARD_KINDS'],
    ["a squad kind without a squad", `alertAction(store, { project, squad: null, key, card: "old_pr_open" });`, "`squad` kind \"old_pr_open\" without a squad"],
    ["a squad kind in fields without a squad", `await alert(store, project, subject, episode, text, { fields: { kind: "tracker" } });`, "`squad` kind \"tracker\" without a squad"],
    ["a kind made at run time", `alertAction(store, { project, squad: null, key, card: kindOf(key) });`, "card kind cannot be read"],
  ])("%s fails, with file and line", (_n, line, problem) => {
    expect(check("bin/loop/reconcilers/made-up.ts", `// made up\n${line}\n`)).toEqual([`bin/loop/reconcilers/made-up.ts:2: ${problem}`]);
  });
});

describe("U2: age does not end a card that stays", () => {
  const temps: string[] = [], stores: Store[] = [];
  afterEach(() => {
    for (const s of stores.splice(0)) s.close();
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("at 25 hours a stopped web board card is kept and a brief is ended", () => {
    const d = mkdtempSync(join(tmpdir(), "zzloop-"));
    temps.push(d);
    const s = open(d);
    stores.push(s);
    for (const a of [{ id: "loop-board-1", kind: "board_stopped" }, { id: "brief-2026-11-12" }])
      s.db.run("INSERT INTO observed_alerts (project, id, doc, observed_at) VALUES ('p', ?, ?, ?)",
        [a.id, JSON.stringify({ ...a, asker: "sweep", title: "t", since: ago(25 * 60) }), NOW]);
    expect(dropAlerts({ store: s, project: "p", now: NOW } as never).map((a) => (a.payload as { id: string }).id)).toEqual(["brief-2026-11-12"]);
  });

  const fixture = (card: Record<string, unknown>, status = "in-progress") => {
    const d = mkdtempSync(join(tmpdir(), "zzloop-"));
    temps.push(d);
    const s = open(d);
    stores.push(s);
    s.upsert("squads", { project: "p", topic: "sq" }, { status, doc: {}, observed_at: NOW, updated_at: NOW });
    s.db.run("INSERT INTO observed_alerts (project, id, doc, observed_at) VALUES ('p', 'c', ?, ?)",
      [JSON.stringify({ id: "c", asker: "sweep", title: "t", squad: "sq", ...card }), NOW]);
    return s;
  };
  const ended = (s: Store, hours: number) => dropAlerts({ store: s, project: "p", now: NOW + hours * 3600 } as never).length;

  test("a squad card's day starts when it moves to Needs-you, counted from its first raise", () => {
    const s = fixture({ kind: "pr_stale", since: ago(0), first_since: ago(0) });
    expect(ended(s, 35)).toBe(0);
    expect(ended(s, 36)).toBe(1);
  });
  test("a squad card's day does not run while its squad is on hold", () => {
    const s = fixture({ kind: "pr_stale", since: ago(48 * 60) }, "on-hold");
    expect(ended(s, 0)).toBe(0);
    s.db.run("UPDATE squads SET status = 'in-progress' WHERE topic = 'sq'");
    expect(ended(s, 23)).toBe(0);
    expect(ended(s, 24)).toBe(1);
  });
  test("a Rebind failed card is there at 25 hours and gone a day after it moved", () => {
    const s = fixture({ kind: "rebind_failed", since: ago(0) });
    expect(ended(s, 25)).toBe(0);
    expect(ended(s, 36)).toBe(1);
  });

  test("the card for a merge that waits on the Lead still goes once its PR merged", () => {
    const d = mkdtempSync(join(tmpdir(), "zzloop-"));
    temps.push(d);
    const s = open(d);
    stores.push(s);
    s.upsert("observed_prs", { project: "p", ref: "o/r#7" }, { pr: 7, state: "MERGED", observed_at: NOW });
    const card = { asker: "sweep", kind: "merge_waits_lead", id: "sweep-x", title: "Merge-ready PR left open", question: "PR #7 (sq/u1) is merge-ready" };
    expect(alertGone(s, "p", card, NOW)).toBe("the PR merged");
  });
});
