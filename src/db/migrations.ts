export const MIGRATIONS: string[] = [
  `
CREATE TABLE regions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, radius_m INTEGER NOT NULL
);
INSERT INTO regions (id, name, lat, lng, radius_m) VALUES ('sg', 'Singapore', 1.3521, 103.8198, 40000);

CREATE TABLE stores (
  id TEXT PRIMARY KEY, region_id TEXT NOT NULL, name TEXT NOT NULL,
  address TEXT, city TEXT, lat REAL, lng REAL
);
CREATE INDEX idx_stores_region ON stores(region_id);

CREATE TABLE events (
  id TEXT PRIMARY KEY, region_id TEXT NOT NULL, store_id TEXT NOT NULL, store_name TEXT NOT NULL, name TEXT NOT NULL,
  starts_at TEXT NOT NULL, type TEXT NOT NULL, format TEXT NOT NULL, player_format TEXT NOT NULL,
  capacity INTEGER NOT NULL, waitlist_capacity INTEGER NOT NULL, registered INTEGER NOT NULL, waitlisted INTEGER NOT NULL,
  fee_minor INTEGER, currency TEXT, pricing TEXT,
  address TEXT, city TEXT, lat REAL, lng REAL,
  country TEXT, reg_policy TEXT, detail_fetched_at TEXT,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, missing_since TEXT, raw_json TEXT NOT NULL
);
CREATE INDEX idx_events_region_start ON events(region_id, starts_at);

CREATE TABLE event_details (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  description TEXT, reg_policy TEXT NOT NULL, country_code TEXT,
  registration_start_at TEXT, registration_end_at TEXT, match_format TEXT, structure TEXT,
  round_count INTEGER, deck_submission_policy TEXT, status TEXT, ends_at TEXT,
  registered INTEGER NOT NULL, waitlisted INTEGER NOT NULL, capacity INTEGER NOT NULL, waitlist_capacity INTEGER NOT NULL
);

CREATE TABLE players (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, tag_line TEXT);
CREATE INDEX idx_players_name ON players(lower(display_name));

CREATE TABLE event_registrants (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id),
  status TEXT NOT NULL, waitlist_position INTEGER, fetched_at TEXT NOT NULL,
  PRIMARY KEY (event_id, player_id)
);
CREATE INDEX idx_registrants_player ON event_registrants(player_id);

CREATE TABLE users (tg_id INTEGER PRIMARY KEY, name TEXT NOT NULL, added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));

CREATE TABLE invites (
  code TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, redeemed_by INTEGER, redeemed_at TEXT
);

CREATE TABLE favourites (user_id INTEGER NOT NULL, store_id TEXT NOT NULL, PRIMARY KEY (user_id, store_id));

CREATE TABLE watches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT,
  filters_json TEXT, event_id TEXT, paused INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_fired_at TEXT
);
CREATE INDEX idx_watches_user ON watches(user_id);

CREATE TABLE watch_baseline (
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE, event_id TEXT NOT NULL,
  PRIMARY KEY (watch_id, event_id)
);

CREATE TABLE registrations (
  user_id INTEGER NOT NULL, event_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX idx_registrations_event ON registrations(event_id);

CREATE TABLE alerts_sent (key TEXT PRIMARY KEY, sent_at TEXT NOT NULL);
CREATE TABLE held_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_held_user ON held_alerts(user_id);
CREATE TABLE admin_alerts (key TEXT PRIMARY KEY, last_sent_at TEXT NOT NULL);

CREATE TABLE ai_usage (user_id INTEGER NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));
CREATE TABLE settings (user_id INTEGER PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE ui_state (user_id INTEGER PRIMARY KEY, json TEXT NOT NULL);
`,
  // 2: Ask a Judge. Documents are split into sections; FTS5 (BM25) indexes sections and admin rulings.
  `
CREATE TABLE judge_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL UNIQUE,
  added_at TEXT NOT NULL, chars INTEGER NOT NULL
);
CREATE TABLE judge_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL REFERENCES judge_docs(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL, number TEXT, heading TEXT NOT NULL, body TEXT NOT NULL, depth INTEGER NOT NULL
);
CREATE INDEX idx_judge_sections_doc ON judge_sections(doc_id, ord);
CREATE INDEX idx_judge_sections_number ON judge_sections(number);
CREATE VIRTUAL TABLE judge_sections_fts USING fts5(
  heading, body, content='judge_sections', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER judge_sections_ai AFTER INSERT ON judge_sections BEGIN
  INSERT INTO judge_sections_fts (rowid, heading, body) VALUES (new.id, new.heading, new.body);
END;
CREATE TRIGGER judge_sections_ad AFTER DELETE ON judge_sections BEGIN
  INSERT INTO judge_sections_fts (judge_sections_fts, rowid, heading, body) VALUES ('delete', old.id, old.heading, old.body);
END;

CREATE TABLE judge_rulings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  source_log_id INTEGER
);
CREATE VIRTUAL TABLE judge_rulings_fts USING fts5(text, content='judge_rulings', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER judge_rulings_ai AFTER INSERT ON judge_rulings BEGIN
  INSERT INTO judge_rulings_fts (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER judge_rulings_ad AFTER DELETE ON judge_rulings BEGIN
  INSERT INTO judge_rulings_fts (judge_rulings_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER judge_rulings_au AFTER UPDATE OF text ON judge_rulings BEGIN
  INSERT INTO judge_rulings_fts (judge_rulings_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO judge_rulings_fts (rowid, text) VALUES (new.id, new.text);
END;

CREATE TABLE judge_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, asked_at TEXT NOT NULL, question TEXT NOT NULL,
  answer TEXT NOT NULL, status TEXT NOT NULL, model TEXT NOT NULL,
  searches_json TEXT NOT NULL DEFAULT '[]', sources_json TEXT NOT NULL DEFAULT '[]',
  feedback TEXT, feedback_at TEXT, reviewed_at TEXT
);
CREATE INDEX idx_judge_log_review ON judge_log(reviewed_at, feedback);
`,
  // 3: per-user daily limit overrides for the assistant and Ask a Judge. daily_limit NULL = unlimited.
  `
CREATE TABLE user_limits (
  user_id INTEGER NOT NULL, kind TEXT NOT NULL, daily_limit INTEGER, expires_at TEXT, set_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind)
);
`,
];
