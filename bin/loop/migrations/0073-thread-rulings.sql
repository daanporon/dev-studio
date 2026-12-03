-- 0073-thread-rulings.sql — review-thread-gate-routing U2: the rulings a squad's Thinker gives on review
-- threads its Builder answered (`ds thread rule`, bin/loop/squad/thread-rulings.ts). One row is one round: one
-- routing of one thread for one answer. The binding (answer_url, last_url, head) says what the round is about:
-- a round whose binding no longer matches the stored thread is void and the thread is routed again as a new round.
CREATE TABLE thread_rulings (
  id          INTEGER PRIMARY KEY,
  project     TEXT NOT NULL,
  repo        TEXT NOT NULL,            -- owner/name
  pr          INTEGER NOT NULL,
  thread      TEXT NOT NULL,            -- the GraphQL node id
  round       INTEGER NOT NULL,         -- 1, then one more each time the thread is routed again
  squad       TEXT NOT NULL,
  unit        TEXT,
  answer_url  TEXT,                     -- binding: the Builder reply the round is about
  last_url    TEXT,                     -- binding: the thread's `last` when routed
  head        TEXT,                     -- binding: the PR head when ruled
  state       TEXT NOT NULL DEFAULT 'routed' CHECK (state IN ('routed', 'ruled', 'resolving', 'resolved', 'returned', 'void', 'failed')),
  routed_at   INTEGER NOT NULL,
  ruling      TEXT CHECK (ruling IN ('agree', 'reject', 'operator')),    -- NULL while routed
  recommend   TEXT CHECK (recommend IN ('agree', 'reject')),             -- an operator ruling's advice
  why         TEXT,
  member      TEXT,                     -- <project>/<squad>/<role[-suffix]> that ruled
  handle      TEXT,                     -- and its terminal handle, when known
  tries       INTEGER NOT NULL DEFAULT 0,
  reply_url   TEXT,
  error       TEXT,                     -- 'human': a person wrote in the thread, which is never settled again
  ruled_at    INTEGER,
  done_at     INTEGER,
  UNIQUE (project, repo, pr, thread, round)
);
CREATE INDEX thread_rulings_state ON thread_rulings (state, id);
