import { expect, test } from "bun:test";
import { compressed, reuse, takesGzip } from "../../bin/board/http-reply.ts";

test("a build slower than the reuse time is still reused, counted from its end", () => {
  let clock = 10_000, builds = 0;
  const { cache, render } = reuse(2000, () => { builds++; clock += 3000; return { status: 200, body: `b${builds}` }; }, () => clock);
  expect(render().body).toBe("b1");
  expect(render().body).toBe("b1"); // the request that queued behind the build
  clock += 1999;
  expect(render().body).toBe("b1");
  clock += 1;
  expect(render().body).toBe("b2");
  cache.at = 0; // a write asks for a new build
  expect(render().body).toBe("b3");
});

test("gzip goes to a client that takes it, and unpacks to the same bytes", async () => {
  const body = JSON.stringify({ text: "é — 漢 🙂 ".repeat(500) });
  const ask = (accept?: string) => compressed(new Request("http://x/", accept === undefined ? {} : { headers: { "Accept-Encoding": accept } }), "t", body, 200, { "Content-Type": "application/json" });
  const plain = ask(), gz = ask("br, gzip");
  expect(plain.headers.get("Content-Encoding")).toBe(null);
  expect(gz.headers.get("Content-Encoding")).toBe("gzip");
  expect([plain.headers.get("Vary"), gz.headers.get("Vary")]).toEqual(["Accept-Encoding", "Accept-Encoding"]);
  const want = new Uint8Array(await plain.arrayBuffer()), packed = new Uint8Array(await gz.arrayBuffer());
  expect(packed.length).toBeLessThan(want.length / 4);
  expect(Buffer.compare(Bun.gunzipSync(packed), want)).toBe(0);
});

test("a changed body is compressed again", async () => {
  const ask = async (body: string) => new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await compressed(new Request("http://x/", { headers: { "Accept-Encoding": "gzip" } }), "c", body, 200, {}).arrayBuffer())));
  expect(await ask("one")).toBe("one");
  expect(await ask("two")).toBe("two");
});

test("Accept-Encoding", () => {
  const yes = ["gzip", "GZIP;q=0.5", "br, gzip;q=1", "*", "x-gzip"].filter(takesGzip);
  const no = [null, "", "br", "identity", "gzip;q=0", "gzip;q=0, *", "*;q=0"].filter(takesGzip);
  expect(yes.length).toBe(5);
  expect(no.length).toBe(0);
});
