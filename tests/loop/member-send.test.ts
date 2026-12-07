// member-send.test.ts — off Orca, a send goes to the terminal of the member's generation, the one the observer
// reads, and not to a newer one another generation left in its folder.
import { describe, expect, test } from "bun:test";
import type { Terminal } from "../../bin/backend/contract.ts";
import { contract } from "../../bin/loop/drivers/contract.ts";
import type { Member, Seat } from "../../bin/loop/drivers/types.ts";
import { memberKeys, memberScreen, memberType } from "../../bin/loop/squad/member-send.ts";

const term = (id: string, gen: string, created_at: number): Terminal =>
  ({ id, cwd: "/w/a", label: "builder", group: null, parent: null, gen, created_at });

function rig() {
  const sent: string[] = [];
  const ask = async (op: string, req: { id?: string }) => {
    if (op === "terminal.list") return { ok: true, terminals: [term("mine", "g1", 1), term("newer", "g2", 2)] };
    sent.push(`${op} ${req.id}`);
    return op === "terminal.read" ? { ok: true, text: "" } : { ok: true, delivery: "accepted" };
  };
  const seat = { squad: {}, contract: { backend: "fake", caps: { keys: "native" }, ask } } as unknown as Seat;
  const member = { id: 1, wt: "local::/w/a", gen: "g1" } as Member;
  return { sent, seat, member };
}

describe("the terminal a member send goes to", () => {
  test("member-send's read, keys and text go to the generation's terminal", async () => {
    const { sent, seat, member } = rig();
    await memberScreen(seat, member.wt!, member.gen);
    await memberKeys(seat, member.wt!, member.gen, ["1"]);
    await memberType(seat, member.wt!, member.gen, "hello", true);
    expect(sent).toEqual(["terminal.read mine", "terminal.send mine", "terminal.send mine"]);
  });

  test("the driver's poke and keys do too", async () => {
    const { sent, seat, member } = rig();
    const d = contract.make(seat);
    expect(await d.poke(member, "hello")).toBe("accepted");
    expect(await d.keys(member, ["1"])).toEqual({ ok: true });
    expect(sent).toEqual(["terminal.send mine", "terminal.send mine"]);
  });

  test("a generation with no terminal, or none recorded, gets the newest", async () => {
    for (const gen of ["g9", null]) {
      const { sent, seat, member } = rig();
      await memberType(seat, member.wt!, gen, "hello", true);
      expect(sent).toEqual(["terminal.send newer"]);
    }
  });
});
