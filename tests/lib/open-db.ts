// openDb(path, options?): how a test script opens a database file from inline bun code.
// A plain `new Database(path)` has no busy wait: it fails at once with SQLITE_BUSY (or
// SQLITE_BUSY_RECOVERY) while another process holds a lock, and the loop, the board and the
// test's own helpers all share one loop.db. So set the 5 s wait right after opening, as
// bin/loop/core/store.ts does. It does not switch the journal mode: SQLite skips the busy wait
// for that switch, and a test must see the database as its writer left it.
// Inline code runs from any folder, so a script exports OPEN_DB as this file's absolute path
// and requires it: const { openDb } = require(process.env.OPEN_DB);
// tests/open-db.sh refuses a plain open of a file in tests/**/*.sh.
import { Database } from "bun:sqlite";

export function openDb(path: string, options?: ConstructorParameters<typeof Database>[1]): Database {
  const db = new Database(path, options);
  db.run("PRAGMA busy_timeout = 5000");
  return db;
}
