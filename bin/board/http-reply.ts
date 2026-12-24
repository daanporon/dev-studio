// http-reply.ts — reuse and gzip for the two large answers of board-server.ts: the page and /board.json.
// A build is reused for a short while, and the bytes go out gzipped to a client that takes them.

// One build shared for `ms`, counted from the end of the build: a build slower than `ms` is still
// reused by the requests that queued behind it. `cache.at = 0` asks for a new one.
export function reuse(ms: number, build: () => { status: number; body: string }, now = Date.now) {
  const cache = { at: 0, status: 0, body: "" };
  const render = () => {
    if (now() - cache.at < ms) return cache;
    const built = build();
    return Object.assign(cache, built, { at: now() });
  };
  return { cache, render };
}

// Accept-Encoding names gzip (or `*`) without q=0; a named gzip wins over `*`.
export function takesGzip(header: string | null): boolean {
  const q = new Map((header ?? "").toLowerCase().split(",").map((part) => {
    const [name, ...params] = part.split(";").map((s) => s.trim());
    const weight = params.find((p) => p.startsWith("q="));
    return [name, weight ? Number(weight.slice(2)) : 1] as const;
  }));
  return (q.get("gzip") ?? q.get("x-gzip") ?? q.get("*") ?? 0) > 0;
}

// The last gzip per answer: tabs asking for the same build share one compression.
const packed = new Map<string, { body: string; gz: ReturnType<typeof Bun.gzipSync> }>();

export function compressed(req: Request, name: string, body: string, status: number, headers: Record<string, string>): Response {
  const h: Record<string, string> = { ...headers, Vary: "Accept-Encoding" };
  if (!takesGzip(req.headers.get("Accept-Encoding"))) return new Response(body, { status, headers: h });
  let hit = packed.get(name);
  if (hit?.body !== body) packed.set(name, hit = { body, gz: Bun.gzipSync(body) });
  return new Response(hit.gz, { status, headers: { ...h, "Content-Encoding": "gzip" } });
}
