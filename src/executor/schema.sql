-- =====================================================================
-- POWERHOUSE LAB · EXECUTOR (execuções e esperas)
-- Banco de cada tenant: SQLite dentro do Durable Object TenantDO.
-- =====================================================================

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
