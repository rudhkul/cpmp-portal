-- D1 schema for the ME CP/MP project portal
CREATE TABLE IF NOT EXISTS students (
  roll         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  email        TEXT,
  division     TEXT,
  pw_hash      TEXT,
  pw_salt      TEXT,
  pw_set_at    TEXT,
  last_login   TEXT,
  phone        TEXT,
  track        TEXT CHECK (track IN ('CP','MP')),
  cpi          REAL,
  cpi_official REAL,
  choice1      TEXT,
  choice2      TEXT,
  choice3      TEXT,
  choices_at   TEXT,
  updated_at   TEXT,
  is_test      INTEGER DEFAULT 0,  -- test accounts: never allotted or counted
  fail_count   INTEGER DEFAULT 0,
  fail_until   TEXT
);

CREATE TABLE IF NOT EXISTS cp_submissions (
  roll            TEXT PRIMARY KEY,
  company         TEXT,
  location        TEXT,
  ind_sup_name    TEXT,
  ind_sup_desig   TEXT,
  ind_sup_email   TEXT,
  ind_sup_phone   TEXT,
  start_date      TEXT,
  end_date        TEXT,
  stipend         TEXT,
  evidence_type   TEXT,
  confirmed_on    TEXT,
  project_area    TEXT,
  design_task     TEXT,
  file_key        TEXT,
  file_name       TEXT,
  file_size       INTEGER,
  submitted_at    TEXT,
  status          TEXT DEFAULT 'submitted',
  remark          TEXT,
  reviewed_at     TEXT,
  noc_issued      INTEGER DEFAULT 0,
  uploads         INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS faculty (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  email  TEXT,
  active INTEGER DEFAULT 1,
  sort   INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS allotment (
  roll        TEXT PRIMARY KEY,
  faculty_id  TEXT,
  track       TEXT,
  basis       TEXT,
  rank        INTEGER,
  fixed       INTEGER DEFAULT 0,
  created_at  TEXT,
  project     TEXT   -- project title, when known (e.g. in-house MP list)
);
-- existing databases: ALTER TABLE allotment ADD COLUMN project TEXT;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT,
  actor  TEXT,
  action TEXT,
  detail TEXT
);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('cp_deadline',       '2027-01-03T23:59:59+05:30'),
  ('choices_deadline',  '2027-01-03T23:59:59+05:30'),
  ('allotment_target',  'First week of January 2027'),
  ('published',         '0'),
  ('notice',            '');
