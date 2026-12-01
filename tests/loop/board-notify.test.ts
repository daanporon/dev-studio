import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "..", "..", "web", "board.html"), "utf8");
const line = (name: string) => { const i = page.indexOf(`const ${name} = `); return page.slice(i, page.indexOf("\n", i)); };
const fn = (name: string) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf("\n}\n", i) + 2); };
const mdPlain = (s: string) => s;
const { tabTitle, tabIcon, notifyState, freshRows, notifyRow } = new Function("mdPlain", `${line("tabTitle")}\n${line("tabIcon")}\n${line("notifyState")}\n${line("freshRows")}\n${fn("notifyRow")}\nreturn { tabTitle, tabIcon, notifyState, freshRows, notifyRow };`)(mdPlain);
const nkey = (n: any) => n.label + "/" + n.squad + "/" + n.id;
const row = (id: string, title = "Q " + id) => ({ label: "p", squad: "s", id, title });

test("tab title carries the needs-you count, none at zero", () => {
  expect(tabTitle("proj", 2)).toBe("(2) proj — dev-studio");
  expect(tabTitle("proj", 0)).toBe("proj — dev-studio");
  expect(tabTitle("", 0)).toBe("dev-studio board");
});

test("favicon has the red dot only when something needs you", () => {
  expect(decodeURIComponent(tabIcon(1))).toContain("<circle");
  expect(decodeURIComponent(tabIcon(0))).not.toContain("<circle");
});

test("notification state: insecure names the setting, granted honors the off switch", () => {
  expect(notifyState(true, null, false)).toBe("unsupported");
  expect(notifyState(false, "default", false)).toBe("insecure");
  expect(notifyState(true, "denied", false)).toBe("blocked");
  expect(notifyState(true, "default", false)).toBe("default");
  expect(notifyState(true, "granted", true)).toBe("off");
  expect(notifyState(true, "granted", false)).toBe("on");
  expect(page).toContain("board_https");
  expect(page).toContain('nstate === "default" && !notifyLater'); // the bar: secure page, not asked, not dismissed
});

test("first load seeds the seen set; only later rows are fresh, once each", () => {
  const seen = new Set<string>();
  expect(freshRows([row("1"), row("2")], seen, nkey).length).toBe(2); // the first load: the page ignores this result
  expect(freshRows([row("1"), row("2"), row("3")], seen, nkey).map((r: any) => r.id)).toEqual(["3"]);
  expect(freshRows([row("1"), row("2")], seen, nkey)).toEqual([]);          // a row that left...
  expect(freshRows([row("1"), row("2"), row("3")], seen, nkey)).toEqual([]); // ...and came back does not notify twice
});

test("a notification carries the title, body and the row key as tag; a click opens the row", () => {
  const made: any[] = [];
  class N { title: string; opts: any; onclick: any; closed = false; constructor(t: string, o: any) { this.title = t; this.opts = o; made.push(this); } close() { this.closed = true; } }
  let opened = "";
  notifyRow(N, row("3", "Approve plan: notify?"), "p/s/3", "p · s", (k: string) => { opened = k; });
  expect(made.length).toBe(1);
  expect(made[0].title).toBe("Approve plan: notify?");
  expect(made[0].opts).toEqual({ body: "p · s", tag: "p/s/3" });
  (globalThis as any).window = { focus() {} };
  made[0].onclick();
  expect(opened).toBe("p/s/3");
  expect(made[0].closed).toBe(true);
  delete (globalThis as any).window;
});

test("the hidden tab keeps polling on its own slow timer", () => {
  expect(page).toContain("HIDDEN_POLL_MS = 30000");
  expect(page).toContain("document.hidden ? HIDDEN_POLL_MS : POLL_MS");
  expect(page).toContain("if (document.hidden && own !== true) return;"); // the stream nudge must not reset the slow timer
});
