// squad/member-send.ts — read a member's screen, press keys or type text in its terminal, on any backend
// (U36 of orca-backend-alternatives); studio-send.ts is the same for the Studio's adopted handle. On Orca the
// adapter's `screen-tail` / `keys` ops reach the member by its worktree id; off Orca the seat has no Orca ops,
// so the same goes through `terminal.read` / `terminal.send` to the member's terminal (terminalFor), with
// `agent_only`: a pane back at its shell gets nothing typed (U32). Out as the Orca op's: code 0 done, else err
// says why. `final`: trying again cannot help, or text may already have landed and would be typed twice.
import type { ContractSeat, Seat } from "../drivers/types.ts";
import type { Out } from "../io/orca.ts";
import { keyBytes, type Request, type Terminal } from "../../backend/contract.ts";

export type Typed = Out & { final?: boolean };

// A member id off Orca is `local::<path>` here and `<host>::<path>` on a side host (side-loop-host U10).
export const LOCAL = "local::";
export const localPath = (wt: string | null | undefined): string | null => (wt?.startsWith(LOCAL) ? wt.slice(LOCAL.length) : null);
/** `<host>::<path>` (main's view) → `local::<path>` (the side's view). */
export const wtDown = (host: string, wt: string | null | undefined): string | null =>
  wt?.startsWith(`${host}::`) ? `${LOCAL}${wt.slice(host.length + 2)}` : null;
export const onSideHost = (c: ContractSeat): boolean => !!c.host && c.host !== "local";
/** The folder of member id `wt` on the seat's host. */
export const pathOn = (c: ContractSeat, wt: string | null | undefined): string | null =>
  onSideHost(c) ? localPath(wtDown(c.host!, wt)) : localPath(wt);

/** The terminals in a folder, newest first. */
export const inFolder = (ts: Terminal[], path: string): Terminal[] =>
  ts.filter((t) => t.cwd.replace(/\/+$/, "") === path).sort((a, b) => b.created_at - a.created_at);

/** The member's terminal: of its own generation first, else the newest in its folder. The observer reads this one
 *  and every send goes to it, so what the board shows is what gets typed into. */
export function terminalFor(ts: Terminal[], path: string, gen: unknown): Terminal | null {
  const here = inFolder(ts, path);
  return here.find((t) => gen != null && t.gen === String(gen)) ?? here[0] ?? null;
}

export async function terminalOf(c: ContractSeat, path: string, gen: unknown): Promise<string | null> {
  const l = await c.ask("terminal.list", {});
  return l.ok ? terminalFor(l.terminals, path, gen)?.id ?? null : null;
}

// The pause between a picker's typed text and its Enter, so the Enter is not taken in as part of the paste.
const FIELD_ENTER_MS = 300;

const ok = (out = ""): Typed => ({ code: 0, out, err: "" });
const no = (err: string, final = false): Typed => ({ code: 1, out: "", err, ...(final ? { final } : {}) });

async function terminal(c: ContractSeat, wt: string, gen: unknown): Promise<string | null> {
  const path = pathOn(c, wt);
  return path ? terminalOf(c, path, gen) : null;
}

type Send = Omit<Request<"terminal.send">, "id" | "agent_only">;
async function send(c: ContractSeat, id: string, req: Send): Promise<Typed> {
  const r = await c.ask("terminal.send", { id, ...req, agent_only: true });
  return r.ok ? ok() : no(r.error.message, true);
}

// The member's terminal to type into, or why nothing can be typed.
async function typable(c: ContractSeat, wt: string, gen: unknown): Promise<{ id: string } | Typed> {
  if (c.caps.keys === "none") return no(`backend ${c.backend} cannot press keys`, true);
  const id = await terminal(c, wt, gen);
  return id ? { id } : no(`no terminal for ${wt}`);
}

/** The member's visible screen. `gen` (members.gen), here and below, picks its terminal off Orca. */
export async function memberScreen(seat: Seat, wt: string, gen: unknown): Promise<Typed> {
  const c = seat.contract;
  if (!c) return seat.send("screen-tail", [wt]);
  const id = await terminal(c, wt, gen);
  if (!id) return no(`no terminal for ${wt}`);
  const r = await c.ask("terminal.read", { id, screen: true });
  return r.ok ? ok(r.text) : no(r.error.message);
}

/** Named keys (chat/keys.ts) or digits pressed with no Enter added. */
export async function memberKeys(seat: Seat, wt: string, gen: unknown, keys: string[]): Promise<Typed> {
  const c = seat.contract;
  if (!c) return seat.send("keys", [wt, keys.map(keyBytes).join("")]);
  const t = await typable(c, wt, gen);
  return "id" in t ? send(c, t.id, { keys }) : t;
}

/** `text` typed into the member's terminal, submitted when `enter`. `field`: it goes into a picker's open text
 *  field, so off Orca the Enter is a key press of its own: a submit that looks for the text in the agent's input
 *  box first (tmux, U45b) would find a short answer among the picker's options and press Enter without typing it. */
export async function memberType(seat: Seat, wt: string, gen: unknown, text: string, enter: boolean, o: { field?: boolean } = {}): Promise<Typed> {
  const c = seat.contract;
  if (!c) return seat.send("keys", [wt, text, ...(enter ? ["enter"] : [])]);
  const t = await typable(c, wt, gen);
  if (!("id" in t)) return t;
  if (!(enter && o.field)) return send(c, t.id, { text, submit: enter });
  const typed = await send(c, t.id, { text });
  if (typed.code !== 0) return typed;
  await Bun.sleep(FIELD_ENTER_MS);
  const pressed = await send(c, t.id, { keys: ["Enter"] });
  return pressed.code === 0 ? pressed : no(`Enter failed: ${pressed.err}`, true);
}
