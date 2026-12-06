-- =====================================================================
-- POWERHOUSE LAB · IDENTIDADES E PAPÉIS NOS TENANTS
-- Centrado no usuário: uma linha por pessoa do mini-ID, sem tenant.
-- A pessoa aparece em cada tenant que usar, sempre com o MESMO id
-- (UUID do mini-ID). `memberships` é a fonte única de quem está em qual
-- tenant e com qual papel.
-- =====================================================================

CREATE TABLE IF NOT EXISTS identities (
  user_id       TEXT PRIMARY KEY,
  email         TEXT,
  name          TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Uma linha por pessoa e tenant. `role`: admin ou member; vazio = a pessoa
-- existe no tenant mas não entra nele. `email` e `name`: o que foi enviado
-- ao tenant da última vez, para não repetir.
CREATE TABLE IF NOT EXISTS memberships (
  user_id    TEXT NOT NULL,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  entity_id  TEXT NOT NULL,
  role       TEXT CHECK (role IN ('admin','member')),
  email      TEXT,
  name       TEXT,
  synced_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT,
  PRIMARY KEY (user_id, tenant_id)
);

-- Visão de administração: cada pessoa, se é admin do Lab, papel em cada tenant e último acesso.
CREATE VIEW IF NOT EXISTS v_identities AS
SELECT i.email, i.name, i.user_id,
       CASE WHEN a.user_id IS NOT NULL AND a.revoked_at IS NULL THEN 'sim' ELSE '—' END AS admin_do_lab,
       (SELECT group_concat(t.slug || ': ' || COALESCE(CASE WHEN m.revoked_at IS NULL THEN m.role END, 'sem acesso'), ', ')
          FROM memberships m JOIN tenants t ON t.id = m.tenant_id
         WHERE m.user_id = i.user_id) AS tenants,
       i.first_seen_at AS primeiro_acesso, i.last_seen_at AS ultimo_acesso
FROM identities i
LEFT JOIN lab_admins a ON a.user_id = i.user_id;
