-- =====================================================================
-- POWERHOUSE LAB · ADMINS DO LAB
-- Quem administra o Lab inteiro: vê e faz tudo em todos os tenants,
-- inclusive os workflows de sistema. A identidade vem do mini-ID.
-- O acesso de cada pessoa a um tenant fica em `memberships` (0003).
-- =====================================================================

CREATE TABLE IF NOT EXISTS lab_admins (
  user_id    TEXT PRIMARY KEY,
  label      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);
