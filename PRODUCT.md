# Product

<!-- impeccable:product-schema 1 -->

Written by `/impeccable init` as a delegated run: no one was asked questions. The facts come from
`AGENTS.md`, `README.md`, `docs/USAGE.md` and the Settings redesign plan's brief ("one operator running many
squads; an operate-mode tool; dark, dense, calm; used on desktop and phone; no marketing gloss"). Lines marked
*(inferred)* come from that brief, not from the operator's own words.

## Platform

web

## Users

One operator per host. They run many topics of work ("squads") in parallel, each a team of AI agents in its
own worktree, and stay in control of all of them. They open the board to see every squad's true state at a
glance, answer the questions that reach them, and change how the system behaves. They use it at a desk and on
a phone away from the desk *(inferred)*.

## Product Purpose

dev-studio is a personal work-orchestration system: instruction sets, conventions and a thin state schema over
a terminal backend. The board (`web/board.html`, served by `bin/board/board.sh --serve`) is its one screen: the
squads and their units, the questions waiting on the operator, the accounts and machine, a chat with the
Studio, and Settings. Success is that nothing is buried: the operator sees what needs them, decides, and moves
on.

## Positioning

The operator is present by design. The board shows the loop's ground truth (`state/loop.db` and each squad's
state file), not a summary an agent wrote, and every change it offers goes through the same commands a
terminal would use.

## Operating Context

- A loop on the host runs the squads; the board reads its state and files requests back to it.
- Settings edits the project's `limits.conf` overrides, its roles and skills, pins, accounts, side hosts,
  the Doctor's host checks and MCP clients. A host key (`[host]` in `conventions/limits.conf`) applies to
  every project on that host; every other key applies to one project.
- The operator moves between the terminal (`ds …` commands) and the board; both say the same thing.

## Capabilities and Constraints

- One HTML file with Preact-style `html` templates and inline CSS; no build step, no external fonts or
  assets at run time.
- Every board page must work at phone width (375px) and at 1280px; `tests/browser/board-phone.ts` checks both.
- The repo is public: screenshots, fixtures and docs use made-up names, never a real login, host or project.

## Brand Commitments

- Plain words. A label says what a thing is or does; no marketing gloss *(inferred)*.
- Dark, dense and calm: the board is open for hours next to terminals *(inferred)*.

## Evidence on Hand

- Fixture boards for screenshots: `tests/browser/board-phone.ts` and `tests/fixtures/`.
- No testimonials, metrics or user research exist; do not invent any.

## Product Principles

1. Ground truth first: show what the loop knows, and say where a value comes from.
2. Nothing buried: what needs the operator is visible without hunting.
3. One way to do a thing, the same on the board and in the terminal.
4. Scope is always named: a change says whether it reaches one project or every project on a host.

## Accessibility & Inclusion

Touch targets of at least 44px and 16px inputs on phone; keyboard use throughout (`/` to search, Esc to
close, arrow keys in tab lists); visible focus rings.
