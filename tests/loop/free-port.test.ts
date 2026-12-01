import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import { freePort, lastPort, portTries } from "../../bin/board/free-port.ts";

const saved = process.env.DS_BOARD_PORT_TRIES;
afterEach(() => {
  if (saved === undefined) delete process.env.DS_BOARD_PORT_TRIES;
  else process.env.DS_BOARD_PORT_TRIES = saved;
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

// Hold an OS-assigned port on 127.0.0.1 and return it.
const hold = (): Promise<number> =>
  new Promise((done) => {
    const s = createServer();
    servers.push(s);
    s.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => done((s.address() as { port: number }).port));
  });

// An OS-assigned port nobody holds right now.
const spare = async (): Promise<number> => {
  const p = await hold();
  await new Promise((r) => servers.pop()!.close(r));
  return p;
};

describe("portTries", () => {
  test("is 20 when unset", () => {
    delete process.env.DS_BOARD_PORT_TRIES;
    expect(portTries()).toBe(20);
  });
  test("honours a valid value, including 0", () => {
    process.env.DS_BOARD_PORT_TRIES = "5";
    expect(portTries()).toBe(5);
    process.env.DS_BOARD_PORT_TRIES = "0";
    expect(portTries()).toBe(0);
  });
  test("falls back to 20 for negative, non-integer and non-numeric values", () => {
    for (const v of ["-1", "1.5", "abc"]) {
      process.env.DS_BOARD_PORT_TRIES = v;
      expect(portTries()).toBe(20);
    }
  });
});

describe("lastPort", () => {
  test("adds the tries", () => {
    expect(lastPort(3000, 7)).toBe(3007);
  });
  test("defaults to portTries", () => {
    delete process.env.DS_BOARD_PORT_TRIES;
    expect(lastPort(3000)).toBe(3020);
  });
  test("caps at 65535", () => {
    expect(lastPort(65530, 20)).toBe(65535);
  });
});

describe("freePort", () => {
  const binds = "127.0.0.1";

  test("returns the start port when free", async () => {
    const p = await spare();
    expect(await freePort(p, binds)).toBe(p);
  });

  test("skips a port skip rules out", async () => {
    const p = await spare();
    const got = await freePort(p, binds, { skip: (x) => x === p });
    expect(got).not.toBe(p);
    expect(got).toBeGreaterThan(p);
  });

  test("moves past a held port, calling claim then release for it", async () => {
    const p = await hold();
    const calls: string[] = [];
    const got = await freePort(p, binds, {
      claim: (x) => calls.push(`claim:${x}`),
      release: (x) => calls.push(`release:${x}`),
    });
    expect(got).not.toBeNull();
    expect(got!).toBeGreaterThan(p);
    expect(calls.slice(0, 3)).toEqual([`claim:${p}`, `release:${p}`, `claim:${p + 1}`]);
    expect(calls).not.toContain(`release:${got}`);
  });

  test("returns null when every port in range is skipped", async () => {
    const p = await spare();
    expect(await freePort(p, binds, { tries: 3, skip: () => true })).toBeNull();
  });

  test("returns null for tries 0 on a held port", async () => {
    const p = await hold();
    expect(await freePort(p, binds, { tries: 0 })).toBeNull();
  });
});
