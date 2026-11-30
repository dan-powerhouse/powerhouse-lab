-- =====================================================================
-- POWERHOUSE LAB · PLANO DE CONTROLE (D1: powerhouse-lab-control)
-- Tenants, diretório global, catálogos de workflows e a fila de comandos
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

-- Catálogo 1: workflows de SISTEMA (instalados em todo tenant novo).
CREATE TABLE IF NOT EXISTS system_workflows (
  slug                   TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  description            TEXT,
  trigger_type           TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual','schedule','event')),
  event_type             TEXT,
  schedule_every_seconds INTEGER,
  definition             TEXT NOT NULL CHECK (json_valid(definition))
);

-- Catálogo 2: CAPACIDADES que um tenant pode receber (is_default = 1 entra
-- automaticamente no provisionamento; as outras via grant_capability).
CREATE TABLE IF NOT EXISTS capabilities (
  slug                   TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  description            TEXT,
  is_default             INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  trigger_type           TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual','schedule','event')),
  event_type             TEXT,
  schedule_every_seconds INTEGER,
  definition             TEXT NOT NULL CHECK (json_valid(definition))
);

CREATE TABLE IF NOT EXISTS tenant_capabilities (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  capability_slug TEXT NOT NULL REFERENCES capabilities(slug),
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

-- =====================================================================
-- SEMENTES (INSERT OR IGNORE: o que você editar no console é preservado)
-- =====================================================================

-- Workflows de sistema: onboarding de cada tipo + offboarding.
INSERT OR IGNORE INTO system_workflows (slug, name, description, definition) VALUES
('onboard-person', 'Onboarding de pessoa', 'Cadastra uma pessoa no tenant', '{"steps":[
  {"id":"pessoa","do":"entity.upsert","with":{"kind":"person","slug":"{{input.slug}}","name":"{{input.name}}","data":{"email":"{{input.email}}","role":"{{input.role}}"}}},
  {"id":"avisar","do":"emit","with":{"type":"person.onboarded","payload":{"entity_id":"{{steps.pessoa.id}}"}}}
]}'),
('onboard-agent', 'Onboarding de agente', 'Cadastra um agente e liga ao responsável', '{"steps":[
  {"id":"agente","do":"entity.upsert","with":{"kind":"agent","slug":"{{input.slug}}","name":"{{input.name}}","owner_id":"{{input.owner_id}}","data":{"agent_type":"{{input.agent_type}}","model":"{{input.model}}"}}},
  {"id":"responsavel","if":"{{input.owner_id}}","do":"relation.create","with":{"from":"{{steps.agente.id}}","predicate":"responde_a","to":"{{input.owner_id}}"}},
  {"id":"avisar","do":"emit","with":{"type":"agent.onboarded","payload":{"entity_id":"{{steps.agente.id}}"}}}
]}'),
('onboard-machine', 'Onboarding de máquina', 'Cadastra uma máquina e liga ao operador', '{"steps":[
  {"id":"maquina","do":"entity.upsert","with":{"kind":"machine","slug":"{{input.slug}}","name":"{{input.name}}","owner_id":"{{input.owner_id}}","data":{"hostname":"{{input.hostname}}","location":"{{input.location}}"}}},
  {"id":"operador","if":"{{input.owner_id}}","do":"relation.create","with":{"from":"{{steps.maquina.id}}","predicate":"operada_por","to":"{{input.owner_id}}"}},
  {"id":"avisar","do":"emit","with":{"type":"machine.onboarded","payload":{"entity_id":"{{steps.maquina.id}}"}}}
]}'),
('onboard-object', 'Onboarding de objeto', 'Cadastra um objeto e liga ao dono', '{"steps":[
  {"id":"objeto","do":"entity.upsert","with":{"kind":"object","slug":"{{input.slug}}","name":"{{input.name}}","owner_id":"{{input.owner_id}}","data":{"description":"{{input.description}}"}}},
  {"id":"dono","if":"{{input.owner_id}}","do":"relation.create","with":{"from":"{{steps.objeto.id}}","predicate":"pertence_a","to":"{{input.owner_id}}"}},
  {"id":"avisar","do":"emit","with":{"type":"object.onboarded","payload":{"entity_id":"{{steps.objeto.id}}"}}}
]}'),
('onboard-app', 'Onboarding de app', 'Cadastra um app e liga ao mantenedor', '{"steps":[
  {"id":"app","do":"entity.upsert","with":{"kind":"app","slug":"{{input.slug}}","name":"{{input.name}}","owner_id":"{{input.owner_id}}","data":{"url":"{{input.url}}"}}},
  {"id":"mantenedor","if":"{{input.owner_id}}","do":"relation.create","with":{"from":"{{steps.app.id}}","predicate":"mantido_por","to":"{{input.owner_id}}"}},
  {"id":"avisar","do":"emit","with":{"type":"app.onboarded","payload":{"entity_id":"{{steps.app.id}}"}}}
]}'),
('offboard-entity', 'Offboarding', 'Arquiva qualquer entidade', '{"steps":[
  {"id":"arquivar","do":"entity.archive","with":{"id":"{{input.entity_id}}"}},
  {"id":"avisar","do":"emit","with":{"type":"entity.offboarded","payload":{"entity_id":"{{input.entity_id}}"}}}
]}');

-- Capacidades do tenant.
INSERT OR IGNORE INTO capabilities (slug, name, description, is_default, trigger_type, event_type, schedule_every_seconds, definition) VALUES
('aprovacao-de-cadastro', 'Aprovação de cadastro', 'Deixa a entidade pendente até chegar o evento de aprovação', 1, 'manual', NULL, NULL, '{"steps":[
  {"id":"pendente","do":"entity.upsert","with":{"id":"{{input.entity_id}}","status":"pending"}},
  {"id":"pedir","do":"emit","with":{"type":"approval.requested","payload":{"entity_id":"{{input.entity_id}}"}}},
  {"id":"aprovacao","do":"wait_for_event","with":{"type":"approval.granted.{{input.entity_id}}","timeout":"7 days"}},
  {"id":"ativar","do":"entity.upsert","with":{"id":"{{input.entity_id}}","status":"active","data":{"approved_by":"{{steps.aprovacao.by}}"}}}
]}'),
('backup-diario', 'Backup diário', 'Grava uma cópia completa do tenant no R2 todo dia', 1, 'schedule', NULL, 86400, '{"steps":[
  {"id":"copia","do":"snapshot"}
]}'),
('inventario-de-maquinas', 'Inventário de máquinas', 'Cria a ficha de cada máquina nova', 0, 'event', 'machine.onboarded', NULL, '{"steps":[
  {"id":"ficha","do":"entity.upsert","with":{"kind":"object","slug":"ficha-{{input.event.payload.entity_id}}","name":"Ficha {{input.event.payload.entity_id}}","data":{"tipo":"ficha_de_inventario"}}},
  {"id":"ligar","do":"relation.create","with":{"from":"{{steps.ficha.id}}","predicate":"descreve","to":"{{input.event.payload.entity_id}}"}}
]}');
