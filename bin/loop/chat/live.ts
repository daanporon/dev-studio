// chat/live.ts — which member a live chat (Add to turn, the board's Send now) reaches: a Claude member on this host,
// whatever its squad's backend (each one types into a busy terminal as into an idle one). The loop (fulfil/chat.ts)
// and the board's `live_ok` (board/board-data.ts) both ask here, so the button and the loop cannot disagree.
import { onSide } from "../squad/backend.ts";

/** Why a live chat cannot go into this member's running turn, or null when it can. */
export function liveRefusal(squad: string | null, agent: unknown, host: unknown): string | null {
  if (squad === "_studio") return "add to turn does not reach the Studio";
  const a = String(agent || "claude");
  if (a !== "claude") return `add to turn reaches only a Claude member, not ${a}`;
  return onSide(host) ? "add to turn does not reach a member on a side host" : null;
}
