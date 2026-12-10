// member-ready.test.ts — KTD4 (board chat): memberReady() on a squad member read by worktree, on a
// copy of tests/fixtures/loop/state. Each guard refuses with its own why; an idle member with an
// empty prompt read since its last output is ready; a board chat to a Claude member is not held by
// output alone (screenNoise). (The Studio's handle path: studio.test.ts.)
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainScreen } from "../../bin/backend/tmux.ts";
import { readState } from "../../bin/loop/observers/contract.ts";
import { LIVE_SCREEN_S, memberReady, promptDraft, workingOnScreen, type ReadyOpts } from "../../bin/loop/squad/member-ready.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const B = `${WS}/ds-dev-studio-builder-u1-spike-loop-as-coordinator-demo`;

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function idle(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzready-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", last_output_at: T - 60, tail: "some output\n│ ❯ │\n", tail_at: T - 30, unread: 0, gone_at: null, observed_at: T });
  return s;
}
const ready = (s: Store, o: Partial<ReadyOpts> = {}, now = T) =>
  memberReady(s, "fx", B, now, { quietS: 10, agent: "claude", ...o });
const chat = (s: Store, o: Partial<ReadyOpts> = {}) => ready(s, { endedTurn: true, ...o });
const set = (s: Store, row: Row) => s.upsert("observed_workers", { project: "fx", wt: B }, row);

describe("memberReady", () => {
  test("an idle member with an empty prompt read since its last output is ready", () => {
    expect(ready(idle())).toEqual({ ready: true, why: "idle" });
  });

  test("a terminal read by handle refuses while its state is working, and not without a state", () => {
    const s = idle();
    const term = (doc: Row) => s.upsert("observed_terminals", { project: "fx", handle: "h1" },
      { wt: B, doc: { last_output_at: T - 600, unread: 0, ...doc }, tail: "│ ❯ │\n", tail_at: T - 30, gone_at: null, observed_at: T });
    term({ state: "working" });
    expect(ready(s, { handle: "h1" })).toEqual({ ready: false, why: "busy: working" });
    expect(ready(s, { handle: "h1", interrupt: true }).ready).toBe(true);
    term({});
    expect(ready(s, { handle: "h1" })).toEqual({ ready: true, why: "idle" });
  });

  test("each guard refuses with its own why", () => {
    const cases: [string, (s: Store) => void][] = [
      ["no live terminal", (s) => set(s, { gone_at: T - 5 })],
      ["busy: working", (s) => set(s, { state: "working" })],
      ["busy: terminal output", (s) => set(s, { last_output_at: T - 3, tail_at: T })],
      ["busy: transcript", (s) => s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 2, observed_at: T })],
      ["screen not read since its last output", (s) => set(s, { tail_at: T - 90 })],
      ["no prompt on screen", (s) => set(s, { tail: "Running tests…\n" })],
      ["text at the prompt", (s) => set(s, { tail: "│ ❯ the operator typing │\n" })],
      ["unread mail", (s) => set(s, { unread: 2 })],
      ["a picker is open", (s) => s.db.run("INSERT INTO questions (id, project, squad, asker, status, doc) VALUES ('q1', 'fx', 'demo', ?, 'open', ?)", [B, JSON.stringify({ source: "picker", tool_use_id: "toolu_1" })])],
      ["a menu is open", (s) => set(s, { tail: "What do you want to do?\n  1. Stop and wait for limit to reset\n│ ❯ │\n" })],
      ["a loop message goes first (poke)", (s) => s.request("poke", { text: "hi" }, { project: "fx", squad: "demo", member: B })],
      ["an earlier message is not taken yet", (s) => s.db.run("INSERT INTO deliveries (project, squad, member, kind, text, tries, state, at, verify_at) VALUES ('fx', 'demo', ?, 'chat', 'x', 1, 'accepted', ?, ?)", [B, T - 5, T - 4])],
    ];
    for (const [why, arrange] of cases) {
      const s = idle();
      arrange(s);
      expect([why, ready(s)]).toEqual([why, { ready: false, why }]);
    }
  });

  test("an ended turn is ready while subagent bookkeeping still moves the transcript's mtime", () => {
    // ended-bookkeeping.jsonl: the turn ended at T-60, then data-flow-records lines with no timestamp.
    const fixture = join(ROOT, "tests", "fixtures", "liveness", "ended-bookkeeping.jsonl");
    const text = readFileSync(fixture, "utf8");
    const transcript = (s: Store, path = fixture, entrypoint = "cli", mtime = T - 2) =>
      s.upsert("observed_transcripts", { path }, { project: "fx", wt: B, mtime, entrypoint, observed_at: T });
    const copy = (s: Store, body: string) => { const p = join(s.root, "t.jsonl"); writeFileSync(p, body); transcript(s, p, "cli", T - 1); };
    for (const state of ["working", "done", "idle"]) {
      const s = idle();
      set(s, { state });
      transcript(s);
      expect([state, chat(s)]).toEqual([state, { ready: true, why: "idle" }]);
      expect(chat(s, { quietS: 120, screenNoise: "ignore" }).why).toBe("busy: transcript"); // the turn ended 60 s ago
      expect(ready(s).why).toBe("busy: transcript"); // not a chat: the mtime holds
      set(s, { tail_at: T - 5 }); // a live chat needs a screen at most LIVE_SCREEN_S old
      expect(chat(s, { screenNoise: "ignore", live: true })).toEqual({ ready: true, why: "idle" });
    }
    const held: [string, string, (s: Store) => void][] = [
      ["open turn", "busy: transcript", (s) => copy(s, text + '{"type":"user","timestamp":"2027-01-15T07:59:30.000Z","message":{"content":"go on"}}\n')],
      ["no record time", "busy: transcript", (s) => copy(s, text.replace(/"timestamp":"[^"]*",/g, ""))],
      ["working marker", "busy: transcript", (s) => set(s, { tail: "✻ Working… (esc to interrupt)\n│ ❯ │\n" })],
      ["draft", "busy: transcript", (s) => set(s, { tail: "│ ❯ half typed │\n" })],
      ["old screen", "busy: transcript", (s) => set(s, { tail_at: T - 90 })],
      ["headless newest", "busy: transcript", (s) => transcript(s, "/x/review.jsonl", "sdk-cli", T - 1)],
    ];
    for (const [name, why, arrange] of held) {
      const s = idle();
      transcript(s);
      arrange(s);
      expect([name, chat(s).why]).toEqual([name, why]);
    }
    for (const agent of ["codex", "muse"]) {
      const s = idle();
      transcript(s);
      expect([agent, chat(s, { agent }).why]).toEqual([agent, "busy: transcript"]);
    }
  });

  test("a Claude dialog the driver does not answer holds the member, though its prompt box is empty", () => {
    const dialog = readFileSync(join(ROOT, "tests", "fixtures", "screens", "claude-auto-mode-dialog.txt"), "utf8").trimEnd();
    const closed = dialog.slice(dialog.indexOf("Esc to cancel\n") + "Esc to cancel\n".length);
    const why = (tail: string, agent = "claude") => { const s = idle(); set(s, { tail }); return ready(s, { agent }).why; };
    expect(why(dialog)).toBe("a dialog is open");
    expect(why(closed)).toBe("idle");
    // No prompt box: the selected option is the last prompt row.
    expect(why(dialog.slice(0, dialog.indexOf("Esc to cancel") + "Esc to cancel".length))).toBe("a dialog is open");
    // The footer quoted in a reply, with more text before the prompt, is no dialog.
    expect(why("  Enter to confirm · Esc to cancel\n\n● That is the footer.\n│ ❯ │\n")).toBe("idle");
    expect(why(dialog, "codex")).toBe("idle");
  });

  test("Claude 2.1.337's folder-trust and Bypass Permissions screens hold the member", () => {
    for (const n of ["claude-trust-folder", "claude-bypass-warning"]) {
      const s = idle();
      set(s, { tail: readFileSync(join(ROOT, "tests", "fixtures", "screens", `${n}.txt`), "utf8").trimEnd() });
      expect([n, ready(s).why]).toEqual([n, "a dialog is open"]);
    }
  });

  test("a known menu with its option selected is named a menu, not a draft or a dialog", () => {
    for (const tail of [
      "What do you want to do?\n\n❯ 1. Stop and wait for limit to reset\n  2. Upgrade\n\nEnter to confirm · Esc to cancel\n",
      "Do you trust the files in this folder?\n\n❯ 1. Yes, proceed\n  2. No, exit\n\nEnter to confirm · Esc to cancel\n",
    ]) {
      const s = idle();
      set(s, { tail });
      expect(ready(s).why).toBe("a menu is open");
    }
  });

  test("U19: `interrupt` (board keys) needs only a live terminal: every other guard lets it through", () => {
    const s = idle();
    set(s, { state: "working", last_output_at: T - 1, tail: "Running…\n  esc to interrupt\n", tail_at: T - 20, unread: 3 });
    s.request("poke", { text: "hi" }, { project: "fx", squad: "demo", member: B });
    expect(ready(s)).toEqual({ ready: false, why: "busy: working" });
    expect(ready(s, { interrupt: true, quietS: 0 })).toEqual({ ready: true, why: "live terminal" });
    set(s, { gone_at: T - 5 });
    expect(ready(s, { interrupt: true })).toEqual({ ready: false, why: "no live terminal" });
    expect(ready(s, { interrupt: true, handle: "term_none" })).toEqual({ ready: false, why: "terminal term_none is gone" });
  });

  test("a closed picker, an answered question and another member's rows do not block", () => {
    const s = idle();
    s.db.run("INSERT INTO questions (id, project, squad, asker, status, doc) VALUES ('q1', 'fx', 'demo', ?, 'open', ?)", [B, JSON.stringify({ tool_use_id: "toolu_1" })]);
    s.upsert("observed_pickers", { project: "fx", squad: "demo", id: "q1" }, { doc: JSON.stringify({ closed: 1 }), observed_at: T });
    s.db.run("INSERT INTO questions (id, project, squad, asker, status, doc) VALUES ('q2', 'fx', 'demo', ?, 'answered', ?)", [B, JSON.stringify({ tool_use_id: "toolu_2" })]);
    s.request("poke", { text: "hi" }, { project: "fx", squad: "demo", member: `${WS}/ds-dev-studio-lead-demo` });
    // a codex driver knows no menus
    set(s, { tail: "What do you want to do?\n  1. Stop and wait\n│ ❯ │\n" });
    expect(ready(s, { agent: "codex" })).toEqual({ ready: true, why: "idle" });
  });

  describe("screenNoise: ignore (board chat)", () => {
    // Real Claude Studio screens (scrubbed): one read mid-turn with `esc to interrupt` under the prompt
    // box, one read at rest. Both have an empty prompt row.
    const SHOT = (n: string) => readFileSync(join(ROOT, "tests", "fixtures", "member-ready", n), "utf8");
    const WORKING = SHOT("claude-working.txt"), IDLE = SHOT("claude-idle.txt");
    // printed 5 s ago, transcript 5 min old, the screen read after the print
    function noisy(tail: string): Store {
      const s = idle();
      set(s, { last_output_at: T - 5, tail, tail_at: T - 2 });
      s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 300, observed_at: T });
      return s;
    }
    const chatReady = (s: Store, agent = "claude") => ready(s, { agent, screenNoise: "ignore" });

    test("the fixtures are what they claim: both show an empty prompt, only one the marker", () => {
      expect([promptDraft(WORKING), promptDraft(IDLE)]).toEqual(["", ""]);
      expect([workingOnScreen(WORKING), workingOnScreen(IDLE)]).toEqual([true, false]);
    });

    test("a Claude member that printed 5 s ago with an empty prompt and no marker is ready", () => {
      expect(chatReady(noisy(IDLE))).toEqual({ ready: true, why: "idle" });
    });

    test("the marker on screen, or a transcript written 5 s ago, is busy", () => {
      expect(chatReady(noisy(WORKING))).toEqual({ ready: false, why: "busy: working on screen" });
      const s = noisy(IDLE);
      s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 5, observed_at: T });
      expect(chatReady(s)).toEqual({ ready: false, why: "busy: transcript" });
    });

    test("a screen not read since the output still waits", () => {
      const s = noisy(IDLE);
      set(s, { tail_at: T - 8 });
      expect(chatReady(s)).toEqual({ ready: false, why: "screen not read since its last output" });
    });

    test("the words quoted higher up in a reply are not the marker", () => {
      const quoted = IDLE.replace("other squads already archived after that one.", "the pane says esc to interrupt while it works.");
      expect(quoted).not.toBe(IDLE);
      expect(chatReady(noisy(quoted))).toEqual({ ready: true, why: "idle" });
    });

    test("without the option, and for Muse or Codex, output 5 s ago is busy", () => {
      expect(ready(noisy(IDLE))).toEqual({ ready: false, why: "busy: terminal output" });
      expect(chatReady(noisy(IDLE), "codex")).toEqual({ ready: false, why: "busy: terminal output" });
      expect(chatReady(noisy(IDLE), "muse")).toEqual({ ready: false, why: "busy: terminal output" });
    });
  });

  describe("Orca `working` after an Esc (studio-hung-agent-broken U4)", () => {
    // Esc runs no Stop hook, so Orca keeps `working`. The made-up transcripts of liveness U1: a turn
    // interrupted by Esc, one that ended, one still open.
    const TRANSCRIPT = (n: string) => join(ROOT, "tests", "fixtures", "liveness", `${n}.jsonl`);
    const SHOT = (n: string) => readFileSync(join(ROOT, "tests", "fixtures", "member-ready", n), "utf8");
    const IDLE = SHOT("claude-idle.txt"), WORKING = SHOT("claude-working.txt");
    // Orca `working`, quiet a minute, the screen read after that output, the transcript 5 min old
    function escaped(turn: string, tail = IDLE): Store {
      const s = idle();
      set(s, { state: "working", tail, tail_at: T - 30 });
      s.upsert("observed_transcripts", { path: TRANSCRIPT(turn) }, { project: "fx", wt: B, mtime: T - 300, observed_at: T });
      return s;
    }
    const busy = { ready: false, why: "busy: working" };

    test("an interrupted or ended last turn with an idle screen read since the output is ready", () => {
      expect(ready(escaped("interrupted"))).toEqual({ ready: true, why: "idle" });
      expect(ready(escaped("ended"))).toEqual({ ready: true, why: "idle" });
      expect(ready(escaped("interrupted"), { screenNoise: "ignore" })).toEqual({ ready: true, why: "idle" });
    });

    test("the working marker on screen, or an open turn, is still busy: working", () => {
      expect(ready(escaped("interrupted", WORKING))).toEqual(busy);
      expect(ready(escaped("open"))).toEqual(busy);
    });

    test("a screen older than the output, text at the prompt, another agent or no transcript is still busy: working", () => {
      const old = escaped("interrupted");
      set(old, { tail_at: T - 90 });
      expect(ready(old)).toEqual(busy);
      expect(ready(escaped("interrupted", "│ ❯ the operator typing │\n"))).toEqual(busy);
      expect(ready(escaped("interrupted"), { agent: "codex" })).toEqual(busy);
      const none = idle();
      set(none, { state: "working" });
      expect(ready(none)).toEqual(busy);
    });

    test("a headless run's transcript newer than the member's own says nothing about its turn", () => {
      const s = escaped("open");
      s.upsert("observed_transcripts", { path: TRANSCRIPT("interrupted") }, { project: "fx", wt: B, mtime: T - 100, entrypoint: "sdk-cli", observed_at: T });
      expect(ready(s)).toEqual(busy);
    });

    test("a transcript last written before the member's process started is not its own", () => {
      const s = escaped("interrupted");
      set(s, { started_at: T - 200 });
      expect(ready(s)).toEqual(busy);
    });

    test("every other guard still applies", () => {
      const s = escaped("interrupted");
      set(s, { unread: 1 });
      expect(ready(s)).toEqual({ ready: false, why: "unread mail" });
    });
  });

  test("only requests filed before `before` are ahead", () => {
    const s = idle();
    const first = Number(s.request("chat", { text: "one" }, { project: "fx", squad: "demo", member: B }).row.id);
    const second = Number(s.request("chat", { text: "two" }, { project: "fx", squad: "demo", member: B }).row.id);
    expect(ready(s, { before: first })).toEqual({ ready: true, why: "idle" });
    expect(ready(s, { before: second })).toEqual({ ready: false, why: "an earlier message waits" });
  });
});

// U20b: tmux's `capture-pane -e` keeps styles; a faint (SGR 2) prompt suggestion is not a draft.
describe("a grey prompt suggestion on a tmux screen (U20b)", () => {
  const E = "\x1b";
  const box = (inner: string) => `${E}[2m╭────╮${E}[0m\n│ ${inner} │\n${E}[2m╰────╯${E}[0m\n`;
  const SUGGEST = `${E}[39m❯ ${E}[2mmark the unit done${E}[22m${E}[0m`;
  const TYPED = `${E}[39m❯ mark the unit done${E}[0m`;
  const base = { native: null, out: null, transcript: null, walk: "running", now: 100, quiet: 10 };

  test("faint runs are dropped and every other escape is stripped", () => {
    expect(plainScreen(`${E}[1m${E}[38;5;2mhi${E}[0m ${E}[2;36mgrey${E}[0m ok${E}[?25h\n`)).toBe("hi  ok\n");
    expect(plainScreen(`${E}[2mfaint${E}[22m plain ${E}[0;2mfaint again${E}[0m`)).toBe(" plain ");
    expect(plainScreen(`${E}]0;title\x07x`)).toBe("x");
    expect(plainScreen(`${E}[4:2munder${E}[0m ${E}[38:2::10:10:2mrgb${E}[0m`)).toBe("under rgb");
  });
  test("a prompt with a suggestion reads an empty draft and the member idle", () => {
    const tail = plainScreen(box(SUGGEST));
    expect(promptDraft(tail)).toBe("");
    expect(readState({ ...base, tail })).toBe("idle");
  });
  test("really typed text is kept: a draft, state unknown", () => {
    const tail = plainScreen(box(TYPED));
    expect(promptDraft(tail)).toBe("mark the unit done");
    expect(readState({ ...base, tail })).toBe("unknown");
  });
});

describe("memberReady live (Add to turn)", () => {
  const SHOT = (n: string) => readFileSync(join(ROOT, "tests", "fixtures", "member-ready", n), "utf8");
  const WORKING = SHOT("claude-working.txt");
  // A Claude member mid-turn: state working, output a second ago, transcript just written, mail waiting,
  // the marker above an empty prompt read 2 s ago.
  function midTurn(): Store {
    const s = idle();
    set(s, { state: "working", last_output_at: T - 1, tail: WORKING, tail_at: T - 2, unread: 1 });
    s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 1, observed_at: T });
    return s;
  }
  const live = (s: Store, o: Partial<ReadyOpts> = {}) => ready(s, { live: true, ...o });

  test("a working Claude member with a fresh screen and an empty prompt is ready, marked working", () => {
    expect(live(midTurn())).toEqual({ ready: true, why: "working", working: true });
    // Without live the same member is busy.
    expect(ready(midTurn()).ready).toBe(false);
    // An idle member read since its output is ready as before, not working.
    expect(live(idle())).toEqual({ ready: false, why: `screen not read in the last ${LIVE_SCREEN_S} s` });
    const s = idle();
    set(s, { tail_at: T - 3 });
    expect(live(s)).toEqual({ ready: true, why: "idle" });
    // Idle, read 3 s ago but it printed 2 s ago: an idle member keeps the since-its-output rule.
    set(s, { last_output_at: T - 2 });
    expect(live(s)).toEqual({ ready: false, why: "screen not read since its last output" });
  });

  test("a stale screen, a menu, a dialog, text at the prompt, a picker or a loop request ahead still hold it", () => {
    const dialog = readFileSync(join(ROOT, "tests", "fixtures", "screens", "claude-auto-mode-dialog.txt"), "utf8").trimEnd();
    const cases: [string, (s: Store) => void][] = [
      [`screen not read in the last ${LIVE_SCREEN_S} s`, (s) => set(s, { tail_at: T - LIVE_SCREEN_S - 1 })],
      ["a menu is open", (s) => set(s, { tail: "What do you want to do?\n  1. Stop and wait for limit to reset\n│ ❯ │\n" })],
      ["a dialog is open", (s) => set(s, { tail: dialog })],
      ["text at the prompt", (s) => set(s, { tail: WORKING.replace(/^❯ *$/m, "❯ half a thought") })],
      ["no live terminal", (s) => set(s, { gone_at: T - 5 })],
      ["a loop message goes first (poke)", (s) => s.request("poke", { text: "hi" }, { project: "fx", squad: "demo", member: B })],
      ["a picker is open", (s) => s.db.run("INSERT INTO questions (id, project, squad, asker, status, doc) VALUES ('q1', 'fx', 'demo', ?, 'open', ?)", [B, JSON.stringify({ source: "picker", tool_use_id: "toolu_1" })])],
    ];
    for (const [why, arrange] of cases) {
      const s = midTurn();
      arrange(s);
      expect([why, live(s)]).toEqual([why, { ready: false, why }]);
    }
  });

  test("live reaches only a Claude member: a Codex one is held as without it", () => {
    expect(live(midTurn(), { agent: "codex" })).toEqual({ ready: false, why: "busy: working" });
  });
});
