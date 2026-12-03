// show-account-usage-limits U2: accounts.tsv's 14th column (limits) reaches observed_accounts; an older file reads NULL.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { accountRows } from "../../bin/loop/db/import-json";
import { open } from "../../bin/loop/core/store.ts";
import { tempRoot } from "./temp-roots.ts";

const H13 = "agent\taccount\tsession_pct\tsession_reset\tweekly_pct\tweekly_reset\tlimited_until\tupdated\tlabel\tnote\tskills\tplan\tresets";
const JSON1 = '{"state":"reported","limits":[{"id":"weekly_all","label":"7-day · all models","window":"weekly","used_pct":55,"resets_at":1796940000}],"at":1796930000}';
const row = (a: string, ...more: string[]) => `claude\t${a}\t10\t-\t5\t-\t-\t1\tL\t-\tok\tMax\t-${more.map((m) => "\t" + m).join("")}`;
const rows = (text: string) => {
  const root = tempRoot("ds-limits-");
  writeFileSync(join(root, "accounts.tsv"), text);
  return accountRows(root).filter((r) => r.table === "observed_accounts");
};

test("a 14-column row stores the limits JSON; `-` is NULL", () => {
  expect(rows(`${H13}\tlimits\n${row("a", JSON1)}\n${row("b", "-")}\n`).map((r) => r.set.limits)).toEqual([JSON1, null]);
});

test("a 13-column file (from before the column) reads NULL, not an error", () => {
  expect(rows(`${H13}\n${row("a")}\n`).map((r) => r.set.limits)).toEqual([null]);
});

test("the migration gives observed_accounts a limits column that takes the row", () => {
  const root = tempRoot("ds-limits-db-");
  const st = open(join(root, "loop.db"));
  try {
    const cols = (st.db.query("PRAGMA table_info(observed_accounts)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("limits");
  } finally { st.close(); }
});
