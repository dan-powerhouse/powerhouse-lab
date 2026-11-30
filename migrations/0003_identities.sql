-- =====================================================================
-- POWERHOUSE LAB · IDENTIDADES (quem já entrou no Lab pelo mini-ID)
-- Centrado no usuário: uma linha por pessoa do mini-ID, sem tenant.
-- O tenant é decisão do Lab: a pessoa aparece em cada tenant que usar,
-- sempre com o MESMO id (UUID do mini-ID).
-- =====================================================================

CREATE TABLE IF NOT EXISTS identities (
  user_id       TEXT PRIMARY KEY,
  email         TEXT,
  name          TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Em quais tenants a pessoa já foi criada (e com quais dados), para não repetir.
CREATE TABLE IF NOT EXISTS identity_tenants (
  user_id   TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  email     TEXT,
  name      TEXT,
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, tenant_id)
);

-- Visão de administração: cada pessoa com papel, tenants e último acesso.
CREATE VIEW IF NOT EXISTS v_identities AS
SELECT i.email, i.name, i.user_id,
       COALESCE(o.role, '—') AS papel,
       CASE WHEN o.supabase_user_id IS NULL THEN 'sem acesso'
            WHEN o.revoked_at IS NOT NULL THEN 'revogado'
            ELSE o.tenants END AS tenants_permitidos,
       (SELECT group_concat(t.slug, ', ') FROM identity_tenants it JOIN tenants t ON t.id = it.tenant_id
         WHERE it.user_id = i.user_id) AS presente_em,
       i.first_seen_at AS primeiro_acesso, i.last_seen_at AS ultimo_acesso
FROM identities i
LEFT JOIN operators o ON o.supabase_user_id = i.user_id;
