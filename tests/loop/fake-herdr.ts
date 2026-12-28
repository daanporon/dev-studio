// fake-herdr.ts — a herdr server for a test: a unix socket that answers the calls the herdr backend
// (bin/backend/herdr.ts) reads terminals with, from panes the test holds, and records every call. The herdr
// binary is not needed. It is closed after the current test (temp-roots.ts).
import { createServer } from "node:net";
import { join } from "node:path";
import { HERDR_PROTOCOL, metaTokens } from "../../bin/backend/herdr.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

export type FakePane = {
  id: string; cwd: string; label?: string; group?: string; gen?: string | null; at?: number;
  agent?: string | null;      // null: herdr detects no agent, so the foreground says whether it is at a shell
  status?: string;            // herdr's agent_status
  screen?: string;
  unreadable?: boolean;       // its pane.read fails
  tokens?: Record<string, string>;
};
type Call = { method: string; params: Record<string, unknown> };

export async function fakeHerdr(sock = join(tempRoot("zzherdr-"), "h.sock")) {
  const panes = new Map<string, FakePane & { tokens: Record<string, string> }>(), calls: Call[] = [], down = new Set<string>();
  const hooks: { before?: (c: Call) => void } = {};
  const answer = ({ method, params }: Call): Record<string, unknown> => {
    if (down.has(method)) return { error: { code: "internal", message: `${method} is down` } };
    if (method === "ping") return { result: { protocol: HERDR_PROTOCOL, version: "0.9.5" } };
    if (method === "pane.list")
      return { result: { panes: [...panes.values()].map((p) => ({ pane_id: p.id, tab_id: `t-${p.id}`, workspace_id: "w1", agent: p.agent === undefined ? "claude" : p.agent, agent_status: p.status ?? "idle", tokens: p.tokens })) } };
    if (method === "server.stop") { server.close(); return { result: {} }; }
    const p = panes.get(String(params.pane_id));
    if (!p) return { error: { code: "pane_not_found", message: "no such pane" } };
    if (method === "pane.read") return p.unreadable ? { error: { code: "internal", message: "no screen" } } : { result: { read: { text: p.screen ?? "❯ " } } };
    if (method === "pane.report_metadata") { Object.assign(p.tokens, params.tokens); return { result: {} }; }
    if (method === "pane.process_info") return { result: { process_info: { foreground_processes: [{ name: "bash" }], shell_pid: 1 } } };
    return { error: { code: "bad_method", message: method } };
  };
  const server = createServer((c) => {
    let buf = "";
    c.setEncoding("utf8");
    c.on("error", () => { /* the client hung up */ });
    c.on("data", (d: string) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const m = JSON.parse(buf.slice(0, i)) as Call & { id: string }; buf = buf.slice(i + 1);
        const call = { method: m.method, params: m.params ?? {} };
        calls.push(call);
        hooks.before?.(call);
        c.write(`${JSON.stringify({ id: m.id, ...answer(call) })}\n`);
      }
    });
  });
  await new Promise<void>((r) => server.listen(sock, r));
  onTestEnd(() => { server.close(); });
  return {
    sock, panes, calls, down, hooks,
    add(p: FakePane) {
      const facts = metaTokens({ id: p.id, cwd: p.cwd, label: p.label ?? "builder", group: p.group ?? null, gen: p.gen === undefined ? `g-${p.id}` : p.gen, at: p.at ?? 1 })!;
      panes.set(p.id, { ...p, tokens: { ...facts, ...p.tokens } });
    },
    of: (method: string) => calls.filter((c) => c.method === method).map((c) => c.params),
  };
}
