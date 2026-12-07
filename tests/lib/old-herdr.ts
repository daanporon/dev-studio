// old-herdr.ts <socket> — a herdr server of another release: `ping` answers an older protocol, `server.stop` ends it
// (tests/up-backend.sh). It ends by itself after 60 s.
import { createServer } from "node:net";

createServer((c) => {
  c.on("error", () => {});
  c.on("data", (d) => {
    for (const line of String(d).split("\n").filter(Boolean)) {
      const m = JSON.parse(line) as { id: string; method: string };
      c.write(`${JSON.stringify({ id: m.id, result: m.method === "ping" ? { protocol: 21, version: "0.8.0" } : { type: "ok" } })}\n`);
      if (m.method === "server.stop") setTimeout(() => process.exit(0), 20);
    }
  });
}).listen(process.argv[2]!);
setTimeout(() => process.exit(0), 60_000);
