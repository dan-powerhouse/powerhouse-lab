-- =====================================================================
-- POWERHOUSE LAB · REGISTRO (entidades e relações)
-- Banco de cada tenant: SQLite dentro do Durable Object TenantDO.
-- =====================================================================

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
