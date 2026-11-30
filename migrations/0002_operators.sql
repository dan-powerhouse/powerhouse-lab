-- =====================================================================
-- POWERHOUSE LAB · OPERADORES DO MCP
-- Quem pode usar o MCP do Lab. A identidade vem do Supabase (login OAuth);
-- o que cada um pode fazer fica aqui, editável no console do D1.
-- =====================================================================

CREATE TABLE IF NOT EXISTS operators (
  supabase_user_id TEXT PRIMARY KEY,
  label            TEXT,
  role             TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner','editor','viewer')),
  tenants          TEXT NOT NULL DEFAULT '*',
  default_tenant   TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at       TEXT
);
