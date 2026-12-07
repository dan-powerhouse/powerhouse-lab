-- Os comandos do admin passam a chegar pela Cloudflare Queue powerhouse-lab-admin
-- (ou por POST /admin/commands). A tabela que o cron lia sai.
DROP INDEX IF EXISTS admin_commands_pending;
DROP TABLE IF EXISTS admin_commands;
