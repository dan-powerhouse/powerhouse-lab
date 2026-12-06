-- =====================================================================
-- POWERHOUSE LAB · ESPAÇOS DE WORKFLOWS (instalação das SKILLs)
-- Banco de cada tenant: SQLite dentro do Durable Object TenantDO.
-- =====================================================================

-- Instalação de cada workflow neste tenant. A SKILL no R2 é a única fonte
-- (nome, descrição, passos, marcas); aqui fica onde ela está, o estado
-- (ligado, próxima execução) e um índice das marcas para listar e disparar
-- gatilhos sem abrir o R2. O índice é refeito toda vez que a SKILL é lida.
CREATE TABLE IF NOT EXISTS workflows (
  entity_id              TEXT PRIMARY KEY REFERENCES entities(id),
  skill_key              TEXT NOT NULL,
  skill_version          TEXT,
  visibility             TEXT NOT NULL CHECK (visibility IN ('lab','admins','members','private')),
  owner_id               TEXT,
  trigger_type           TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual','schedule','event')),
  event_type             TEXT,
  schedule_every_seconds INTEGER CHECK (schedule_every_seconds IS NULL OR schedule_every_seconds >= 60),
  next_run_at            INTEGER,
  enabled                INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  CHECK (trigger_type <> 'event' OR event_type IS NOT NULL),
  CHECK (trigger_type <> 'schedule' OR schedule_every_seconds IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS workflows_event ON workflows(event_type) WHERE trigger_type = 'event';
CREATE INDEX IF NOT EXISTS workflows_due ON workflows(next_run_at) WHERE trigger_type = 'schedule';
