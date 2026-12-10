-- 0080-afk-decisions.sql — afk-decide: a question a Thinker decided itself while the operator was away
-- (`ask-operator.sh … --afk-risk low|medium`). The question row is answered at once via `afk` with the
-- recommended option; this row links it to its unit or plan and holds the operator's verdict when they are
-- back: `keep`, or `change` with their text, which the Thinker settles (settled_at) once it reworked it.
-- `question` is the question id, `seq` the answered asking (questions.seq), `spell` the afk_spells row.
-- Written and read through bin/loop/squad/afk.ts.
CREATE TABLE afk_decisions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project      TEXT NOT NULL,
  squad        TEXT NOT NULL,
  question     TEXT NOT NULL,
  seq          INTEGER,
  spell        INTEGER,
  asker        TEXT,
  risk         TEXT NOT NULL,
  why          TEXT NOT NULL,
  unit         TEXT,
  plan         TEXT,
  decided_at   INTEGER NOT NULL,
  verdict      TEXT,
  verdict_text TEXT,
  verdict_at   INTEGER,
  verdict_by   TEXT,
  settled_at   INTEGER
);
CREATE INDEX afk_decisions_squad ON afk_decisions (project, squad, question);
