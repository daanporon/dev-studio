# review-unit.sh: the detail

A Builder opens this when `review-unit.sh` exits non-zero, or to see which review ran and why.
The everyday steps are in `roles/builder.md`, step 5. The script prints most of this on stderr
as it happens; trust stderr over this page.

## Waiting for it

Run it in the background. Wait on the command's own exit, or on the pid it prints
(`review running, pid <n>` on stderr; also field 4 of the `ds-review-start` file in your git
dir) with `kill -0 <n>`. Do not wait on the `$!` of a `setsid` launch: it exits at once. Never
wait with `pgrep -f "<text>"` from a shell whose own command line holds that text: it matches
itself and never ends.

A reviewer that runs 30 minutes is ended with everything it started. That is a failed review
(exit 4): run it again. Stopping the script (TERM, INT or HUP, not KILL) ends the reviewer too.

## Which review runs

Run it in your unit's worktree. From the dev-studio host checkout (`~/.dev-studio`) or on the default
branch (what `origin/HEAD` names, else `main` or `master`) it exits 2 before any engine starts,
names the folder and writes no review record.

The script leaves a receipt for HEAD, so commit first. `finish-unit.sh` checks the receipt.
With uncommitted or untracked files it stops at once ("commit first", exit 2) and starts no
reviewer. `--uncommitted` reviews such a tree on purpose; that run leaves no receipt.

| Kind | When |
|---|---|
| `full` | The first review of a PR; a change touching `review_risk_paths`; `--full "<reason>"`. |
| `delta` | After a fix commit: only what changed since the last receipt. |
| delta, run wide | A delta over `review_delta_wide_lines`: the full reviewer set on the delta's scope. |
| `carried` | Only the base was brought in and your code did not change. A rebase that changed the unit's code is `full` again; a base merge that changed it stays `delta`. |
| `budget` | Past `review_unit_max` reviews, a narrow delta off the risk paths is **not reviewed**. The receipt still lets you finish. |

Bring in a moved base with a merge, unless the project's `base_update` is `rebase`. Stderr
says which kind ran, and `.git/ds-review-log` keeps one line per run with the reason.
`--full` needs a reason and is for a named risk only, never a way around the budget.

The review runs on the review model whatever you build on: Opus for a hard unit, Sonnet for a
standard one, then the roster's fallbacks in order when one is limited. It dispatches
independent reviewer agents and a cross-model pass, so no separate Reviewer is needed.

## Which findings block

The project sets `review_block_severity` (default P1, so P0 and P1 block). Files matching
`review_risk_paths` use `review_block_severity_risky` (default P2). A missing or unknown
severity blocks. The script prints the counts and the paths of `blocking-findings.json` and
`noted-findings.json`, beside the review report. You may fix a noted finding with a one-line
change in a file you already touched; a note alone never triggers another review.

## A non-zero exit means no receipt

| Exit | Meaning | What you do |
|---|---|---|
| 2 | Wrong folder or arguments, or uncommitted changes. Nothing ran. | Commit, then run it again. |
| 3 | The review skill is missing for your config dir. | Send the printed repair to your Lead. Do not retry. |
| 4 | It ran but left no receipt: failed artifact proof, a dirty tree, a moved HEAD, a reviewer ended after 30 minutes, or no report. | A dirty tree or a moved HEAD (a pull or commit while it ran) is yours: fix it and run again. For a proof failure or an ended reviewer, run again only while stderr says failures are left before reviews stop. A failed proof can never be re-stamped. `stage(s) left open in stages.jsonl (started, never ended): <names>` means the run never logged the end of those stages (often a refused shell call that held a stage-log command). |
| 5 | No usable review account (every candidate disabled or limited), so nothing ran. | Tell your Lead. |
| 6 | Reviews stopped for this unit: 2 tooling failures in a row, or 3 where the reviewer left the skill. | Stop and tell your Lead. Never retry. |

**Lead:** allow one more run with `review-unit.sh <project> <base> --retry "<reason>"` only
after the cause is fixed or the operator says so.
