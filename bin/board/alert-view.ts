// alert-view.ts — a system alert's text as the board shows it: a lead line, then items and the rest under Details.
// `lead` is the one line in sight, `items` go one per line, `rest` is what else is folded. Pure; loop texts stay.
export type AlertView = { lead: string; items: string[]; rest: string };

const ADVICE = " What to do: ";
// A sentence ends at . ! ? before a new one, or at a line end. A list number ("things: 1. x") ends none.
const FIRST_SENTENCE = /^[\s\S]*?(?:(?<!(?:^|[:;] )\d{1,2})[.!?](?=\s+["'`(]?[A-Z0-9]|\s*$)|(?=\n)|$)/;
const firstSentence = (s: string) => (s.match(FIRST_SENTENCE)?.[0] ?? s).trim();

// "1. a; 2. b" → ["a", "b"]. Split only at the next number in order, so a "; " inside a name stays.
function numbered(s: string): string[] {
  const start = s.match(/(?:^|: )1\. /);
  if (!start) return [];
  let tail = s.slice(start.index! + start[0].length).replace(/\.$/, "");
  const items: string[] = [];
  for (let n = 2; ; n++) {
    const sep = `; ${n}. `, i = tail.indexOf(sep);
    if (i < 0) break;
    items.push(tail.slice(0, i));
    tail = tail.slice(i + sep.length);
  }
  return [...items, tail];
}

export function alertView(text: string, title: string): AlertView {
  const all = text.trim();
  // The card shows the title itself, so a text that opens with it starts after it.
  const body = all === title ? "" : all.startsWith(title + ". ") ? all.slice(title.length + 2).trim() : all;
  // The disk alert (bin/loop/reconcilers/disk-pressure.ts): the consumers, "What to do: …", then when the card clears.
  const at = body.lastIndexOf(ADVICE);
  if (at >= 0) {
    const before = body.slice(0, at), after = body.slice(at + 1);
    const lead = firstSentence(after), items = numbered(before);
    return { lead, items, rest: [items.length ? "" : before, after.slice(lead.length).trim()].filter(Boolean).join(" ") };
  }
  return { lead: firstSentence(body), items: [], rest: body };
}
