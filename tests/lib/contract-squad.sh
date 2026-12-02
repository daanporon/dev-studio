# shellcheck shell=bash
# contract-squad.sh — contract_squad <state-root> <project> <topic>...: put those squads on tmux in that root's
# loop.db, so scripts read them as live squads off Orca (bin/lib/contract-here.ts squadContract). Sourced; needs $ROOT.
contract_squad() {
  DS_STATE_ROOT="$1" bun -e '
    const { open } = await import(process.argv[1]!);
    const s = open(process.env.DS_STATE_ROOT!);
    for (const topic of process.argv.slice(3))
      s.upsert("squads", { project: process.argv[2]!, topic }, { backend: "tmux", worktree_provider: "git", observed_at: 1, updated_at: 1 });
    s.close();' "$ROOT/bin/loop/core/store.ts" "${@:2}"
}
