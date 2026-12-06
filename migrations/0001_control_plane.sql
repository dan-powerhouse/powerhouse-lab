-- =====================================================================
-- POWERHOUSE LAB · PLANO DE CONTROLE (D1: powerhouse-lab-control)
-- Tenants, diretório global, capacidades de cada tenant e a fila de comandos
-- do admin. O Worker aplica este arquivo sozinho (é idempotente).
-- Também pode ser colado inteiro no console do D1.
-- =====================================================================

CREATE TABLE IF NOT EXISTS tenants (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE
              CHECK (length(slug) BETWEEN 2 AND 48 AND slug NOT GLOB '*[^a-z0-9-]*'),
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'provisioning'
              CHECK (status IN ('provisioning','active','suspended','deleted')),
  owner_email TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Projeção de todas as entidades de todos os tenants (a fonte da verdade
-- é o Durable Object de cada tenant; isto aqui é para busca e painel).
CREATE TABLE IF NOT EXISTS directory (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  entity_id  TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('person','agent','machine','object','app','workflow')),
  slug       TEXT,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, entity_id)
);
CREATE INDEX IF NOT EXISTS directory_kind ON directory(kind, tenant_id);
CREATE INDEX IF NOT EXISTS directory_name ON directory(name);

-- O catálogo (workflows de sistema e capacidades) são SKILLs no repositório
-- (skills/system, skills/catalog), sincronizadas no R2 SKILLS pelo Worker.
-- Aqui fica só o registro de quais capacidades cada tenant recebeu.
CREATE TABLE IF NOT EXISTS tenant_capabilities (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  capability_slug TEXT NOT NULL,
  granted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at      TEXT,
  PRIMARY KEY (tenant_id, capability_slug)
);

-- Tokens de API por tenant (só o hash fica guardado).
CREATE TABLE IF NOT EXISTS api_tokens (
  token_hash TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  label      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);

-- FILA DE COMANDOS DO ADMIN: você insere uma linha pelo console do D1 e o
-- Worker executa em até 1 minuto (cron). O resultado volta na mesma linha.
CREATE TABLE IF NOT EXISTS admin_commands (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  command      TEXT NOT NULL CHECK (command IN (
                 'provision_tenant','suspend_tenant','resume_tenant',
                 'grant_capability','revoke_capability',
                 'onboard','upsert_workflow','run_workflow','emit_event',
                 'snapshot_tenant','issue_token')),
  args         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(args)),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','error')),
  result       TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  processed_at TEXT
);
CREATE INDEX IF NOT EXISTS admin_commands_pending ON admin_commands(status, id);

-- Visão geral para o painel: um tenant por linha com a contagem por tipo.
CREATE VIEW IF NOT EXISTS v_tenant_overview AS
SELECT t.slug, t.name, t.status,
       COUNT(CASE WHEN d.kind = 'person'   THEN 1 END) AS pessoas,
       COUNT(CASE WHEN d.kind = 'agent'    THEN 1 END) AS agentes,
       COUNT(CASE WHEN d.kind = 'machine'  THEN 1 END) AS maquinas,
       COUNT(CASE WHEN d.kind = 'object'   THEN 1 END) AS objetos,
       COUNT(CASE WHEN d.kind = 'app'      THEN 1 END) AS apps,
       COUNT(CASE WHEN d.kind = 'workflow' THEN 1 END) AS workflows,
       t.created_at, t.id
FROM tenants t
LEFT JOIN directory d ON d.tenant_id = t.id AND d.status <> 'archived'
GROUP BY t.id;
