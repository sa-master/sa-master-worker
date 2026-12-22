CREATE TABLE IF NOT EXISTS sequences (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO sequences (name, value) VALUES ('request_2026', 0);

CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_phone ON clients(phone);
CREATE INDEX IF NOT EXISTS idx_requests_client_id ON requests(client_id);
CREATE INDEX IF NOT EXISTS idx_requests_object_id ON requests(object_id);
CREATE INDEX IF NOT EXISTS idx_events_object_id   ON events(object_id);
CREATE INDEX IF NOT EXISTS idx_events_request_id  ON events(request_id);
CREATE INDEX IF NOT EXISTS idx_files_object_id    ON files(object_id);

-- Чат із клієнтом у боті та нагадування (створюється й самим Worker: src/handlers/client-chat.js)
CREATE TABLE IF NOT EXISTS request_chats (
  request_id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  client_tg_id TEXT,
  linked_at TEXT,
  waiting_since TEXT,
  reminders INTEGER NOT NULL DEFAULT 0,
  reminded_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  transfer_due_at TEXT,
  card_message_id INTEGER,
  prompt_message_id INTEGER
);
