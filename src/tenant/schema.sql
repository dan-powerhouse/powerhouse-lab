-- =====================================================================
-- POWERHOUSE LAB · TENANT (meta e log encadeado)
-- Banco de cada tenant: SQLite dentro do Durable Object TenantDO.
-- =====================================================================

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Log append-only encadeado por hash (cada linha assina a anterior).
CREATE TABLE IF NOT EXISTS events (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  actor     TEXT NOT NULL,
  type      TEXT NOT NULL,
  entity_id TEXT,
  payload   TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_entity ON events(entity_id, seq);
