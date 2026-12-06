-- =====================================================================
-- POWERHOUSE LAB · ESPAÇOS DE WORKFLOWS (definições)
-- Banco de cada tenant: SQLite dentro do Durable Object TenantDO.
-- =====================================================================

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
  -- Onde a SKILL está no R2 (SKILLS) e a versão instalada (hash dos arquivos).
  skill_key              TEXT,
  skill_version          TEXT,
  CHECK (trigger_type <> 'event' OR event_type IS NOT NULL),
  CHECK (trigger_type <> 'schedule' OR schedule_every_seconds IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS workflows_event ON workflows(event_type) WHERE trigger_type = 'event';
CREATE INDEX IF NOT EXISTS workflows_due ON workflows(next_run_at) WHERE trigger_type = 'schedule';
