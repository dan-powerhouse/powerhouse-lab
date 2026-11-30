-- =====================================================================
-- POWERHOUSE LAB · BANCO DE CADA TENANT (SQLite dentro do Durable Object)
-- Um Durable Object por tenant = isolamento total + transações locais.
-- =====================================================================

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Pessoas, Agentes, Máquinas, Objetos, Apps e Workflows: uma tabela só.
CREATE TABLE IF NOT EXISTS entities (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('person','agent','machine','object','app','workflow')),
  slug       TEXT,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active'
             CHECK (status IN ('draft','pending','active','suspended','archived')),
  owner_id   TEXT REFERENCES entities(id),
  data       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  blob_key   TEXT,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entities_kind_slug ON entities(kind, slug) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS entities_kind_status ON entities(kind, status);
CREATE INDEX IF NOT EXISTS entities_owner ON entities(owner_id);

CREATE TABLE IF NOT EXISTS relations (
  id         TEXT PRIMARY KEY,
  from_id    TEXT NOT NULL REFERENCES entities(id),
  predicate  TEXT NOT NULL,
  to_id      TEXT NOT NULL REFERENCES entities(id),
  data       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  created_at TEXT NOT NULL,
  UNIQUE (from_id, predicate, to_id)
);
CREATE INDEX IF NOT EXISTS relations_to ON relations(to_id, predicate);

-- Workflows: system | capability | operation (funcionamento) | personal
CREATE TABLE IF NOT EXISTS workflows (
  entity_id              TEXT PRIMARY KEY REFERENCES entities(id),
  scope                  TEXT NOT NULL CHECK (scope IN ('system','capability','operation','personal')),
  trigger_type           TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual','schedule','event')),
  event_type             TEXT,
  schedule_every_seconds INTEGER CHECK (schedule_every_seconds IS NULL OR schedule_every_seconds >= 60),
  next_run_at            INTEGER,
  definition             TEXT NOT NULL CHECK (json_valid(definition)),
  enabled                INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  CHECK (trigger_type <> 'event' OR event_type IS NOT NULL),
  CHECK (trigger_type <> 'schedule' OR schedule_every_seconds IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS workflows_event ON workflows(event_type) WHERE trigger_type = 'event';
CREATE INDEX IF NOT EXISTS workflows_due ON workflows(next_run_at) WHERE trigger_type = 'schedule';

-- Cada execução = uma instância de Cloudflare Workflows com o mesmo id.
CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES entities(id),
  trigger     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running','waiting','done','error')),
  input       TEXT NOT NULL DEFAULT '{}',
  output      TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS runs_workflow ON runs(workflow_id, started_at);

-- Execuções paradas esperando um evento.
CREATE TABLE IF NOT EXISTS waits (
  run_id     TEXT NOT NULL,
  event_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, event_type)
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
