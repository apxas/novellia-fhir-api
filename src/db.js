const { DatabaseSync } = require('node:sqlite');

// Three layers (see docs/PLAN.md):
//   inbound_log        every record that ever arrived, applied or not
//   resources          the current version of every record, all types
//   resource_versions  every version each record has ever had
//   inbound_events     every status change of an inbound entry
// plus derived tables that can be rebuilt from `resources` at any time.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS loads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS inbound_log (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  load_id             INTEGER REFERENCES loads(id),
  line_number         INTEGER,
  raw_text            TEXT NOT NULL,          -- exactly as received; never edited
  content_hash        TEXT NOT NULL,
  resource_type       TEXT,                   -- filled in when the text can be parsed
  resource_id         TEXT,
  status              TEXT NOT NULL CHECK (status IN
                        ('applied','applied_with_warnings','unchanged','held','rejected','dismissed','superseded')),
  reason_code         TEXT,
  reason_detail       TEXT,
  patient_id          TEXT,                   -- patient the reference resolves to exactly, if any
  likely_patient_id   TEXT,                   -- set only when the id matches ignoring case
  corrects_inbound_id INTEGER REFERENCES inbound_log(id),
  submitted_by        TEXT,                   -- set for admin submissions
  note                TEXT,
  received_at         TEXT NOT NULL,
  resolved_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbound_status ON inbound_log (status, reason_code);
CREATE INDEX IF NOT EXISTS idx_inbound_hash ON inbound_log (content_hash);
CREATE INDEX IF NOT EXISTS idx_inbound_patient ON inbound_log (patient_id, likely_patient_id);

-- Append-only: one row per status change of an inbound entry, so the log
-- still shows that an entry was held (and why) after it is later applied.
-- inbound_log.status is only the current state.
CREATE TABLE IF NOT EXISTS inbound_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  inbound_id    INTEGER NOT NULL REFERENCES inbound_log(id),
  status        TEXT NOT NULL,
  reason_code   TEXT,
  reason_detail TEXT,
  actor         TEXT,                         -- who caused it; 'system' for the loader and replay
  occurred_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbound_events_inbound ON inbound_events (inbound_id);

CREATE TABLE IF NOT EXISTS resources (
  resource_type TEXT NOT NULL,
  id            TEXT NOT NULL,
  version       INTEGER NOT NULL,
  patient_id    TEXT,
  status        TEXT,
  code          TEXT,
  code_system   TEXT,
  display       TEXT,                         -- the clinic's own label
  code_display  TEXT,                         -- the code's official wording
  date          TEXT,                         -- the clinically relevant date for the type
  content       TEXT NOT NULL CHECK (json_valid(content)),   -- the full FHIR resource (JSON)
  warnings      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(warnings)),   -- JSON array of warning codes
  inbound_id    INTEGER NOT NULL REFERENCES inbound_log(id),
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (resource_type, id)
);
CREATE INDEX IF NOT EXISTS idx_resources_patient ON resources (patient_id, resource_type, date);
CREATE INDEX IF NOT EXISTS idx_resources_code ON resources (code);

CREATE TABLE IF NOT EXISTS resource_versions (
  resource_type TEXT NOT NULL,
  id            TEXT NOT NULL,
  version       INTEGER NOT NULL,
  patient_id    TEXT,                         -- owner at this version, so a re-linked record stays in the old patient's audit
  content       TEXT NOT NULL CHECK (json_valid(content)),
  change_type   TEXT NOT NULL CHECK (change_type IN ('created','updated','retracted')),
  inbound_id    INTEGER NOT NULL REFERENCES inbound_log(id),
  changed_at    TEXT NOT NULL,
  PRIMARY KEY (resource_type, id, version)
);
CREATE INDEX IF NOT EXISTS idx_versions_patient ON resource_versions (patient_id);

-- Derived: rebuilt from resources, no history of their own.
CREATE TABLE IF NOT EXISTS patients (
  id          TEXT PRIMARY KEY,
  family_name TEXT,
  given_name  TEXT,
  full_name   TEXT,
  gender      TEXT,
  birth_date  TEXT,
  active      INTEGER
);

CREATE TABLE IF NOT EXISTS observation_values (
  resource_id TEXT NOT NULL,
  position    INTEGER NOT NULL,
  code        TEXT,
  display     TEXT,
  value       REAL,
  unit        TEXT,
  value_text  TEXT,
  PRIMARY KEY (resource_id, position)
);
`;

function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

module.exports = { openDb };
