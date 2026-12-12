// ticket-links U3: which ticket ids a project's chat replies, plans and unit titles link, and where they point.
// One small table of trackers, no special cases: each row says when it is on for a project, which ids it
// recognises, and the address template of an id. A project with none gets null (nothing new links).
// The rule goes to the page as plain JSON; the page's markdown engine (`board_ticket_links` in web/board.html)
// links ids in plain text only, never inside a link, a URL or code.
import { parseWatch } from "../loop/squad/ticket-watch-config.ts";

export type TicketRule = {
  kind: "linear" | "github" | "other";
  keys: string[];     // team keys (`PRD`); empty for github
  url: string;        // address with `{id}`: the id as written (`PRD-1`, or the digits of `#12`)
  repo?: string;      // github: `owner/repo`
};

const GITHUB = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/\{id\}\/?$/i;
const LINEAR_SEEN = /^(https:\/\/linear\.app\/[^/\s]+)\/issue\//i;
const TAG = /^\s*\[([A-Za-z][A-Za-z0-9_]*)-[0-9]+\]|\[([A-Za-z][A-Za-z0-9_]*)-[0-9]+\]\s*$/;

export type RuleInput = {
  tracker: string | null;       // the project's `tracker` setting
  watch: string | null;         // its `ticket_watch` setting
  ticketUrl: string | null;     // its `ticket_url` setting
  seenUrls: string[];           // urls of tickets the loop has seen (observed_tickets), newest first
  unitTitles: string[];         // the project's own unit titles, for their `[ID]` tags
};

const set = (v: string | null): string => (v && v !== "-" ? v : "");

export function ticketRule(i: RuleInput): TicketRule | null {
  const url = set(i.ticketUrl);
  const gh = GITHUB.exec(url);
  if (gh) return { kind: "github", keys: [], url, repo: `${gh[1]}/${gh[2]}` };
  const watched = parseWatch(set(i.watch) || null).get("linear") ?? [];
  const tagKeys = [...new Set(i.unitTitles.flatMap((t) => { const m = TAG.exec(t); const k = m?.[1] ?? m?.[2]; return k ? [k.toUpperCase()] : []; }))];
  if (i.tracker === "linear" || watched.length) {
    if (url && !/^https:\/\/([^/]+\.)?linear\.app\//i.test(url)) return null; // another tracker's address: nothing new
    const keys = watched.length ? watched : tagKeys;
    const seen = i.seenUrls.map((u) => LINEAR_SEEN.exec(u)?.[1]).find(Boolean);
    const addr = url || (seen ? `${seen}/issue/{id}` : "");
    return keys.length && addr ? { kind: "linear", keys, url: addr } : null;
  }
  if (url && url.includes("{id}") && tagKeys.length) return { kind: "other", keys: tagKeys, url };
  return null;
}
