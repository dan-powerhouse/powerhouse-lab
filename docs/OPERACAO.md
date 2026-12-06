# Operação

O painel da Cloudflare é o painel admin. Tudo abaixo roda em **Workers & Pages → D1 → powerhouse-lab-control → Console**.

## Comandos (fila `admin_commands`)

Cada comando é uma linha. O cron roda em até 1 minuto e grava `status` e `result` na mesma linha. Formato dos `args`: [CONTRATOS.md §6](CONTRATOS.md#6-comandos-admin--já-construído).

```sql
-- criar tenant (o dono vira pessoa pelo onboard-person)
INSERT INTO admin_commands (command, args) VALUES
('provision_tenant', '{"slug":"acme","name":"Acme Ltda","owner_email":"dono@acme.com","owner_name":"Dono"}');

-- resultado
SELECT id, command, status, result FROM admin_commands ORDER BY id DESC LIMIT 20;

-- cadastrar (kind: person | agent | machine | object | app)
INSERT INTO admin_commands (command, args) VALUES
('onboard', '{"tenant":"acme","kind":"agent","input":{"name":"Assistente","model":"m1","owner_id":"per_..."}}');

-- capacidades
INSERT INTO admin_commands (command, args) VALUES ('grant_capability',  '{"tenant":"acme","capability":"inventario-de-maquinas"}');
INSERT INTO admin_commands (command, args) VALUES ('revoke_capability', '{"tenant":"acme","capability":"inventario-de-maquinas"}');

-- executar, emitir, copiar, suspender
INSERT INTO admin_commands (command, args) VALUES ('run_workflow',    '{"tenant":"acme","workflow":"aprovacao-de-cadastro","input":{"entity_id":"agt_..."}}');
INSERT INTO admin_commands (command, args) VALUES ('emit_event',      '{"tenant":"acme","type":"approval.granted.agt_...","payload":{"by":"per_..."}}');
INSERT INTO admin_commands (command, args) VALUES ('snapshot_tenant', '{"tenant":"acme"}');
INSERT INTO admin_commands (command, args) VALUES ('suspend_tenant',  '{"tenant":"acme"}');
INSERT INTO admin_commands (command, args) VALUES ('resume_tenant',   '{"tenant":"acme"}');
```

## Workflows (SKILLs)

Todo workflow é uma SKILL no R2 `powerhouse-lab-skills` (formato em [CONTRATOS.md §2](CONTRATOS.md#2-workflows-passos-e-skill--já-construído)).

| O quê | Onde mudar | Vale quando |
|---|---|---|
| Workflow de sistema (todo tenant) | `skills/system/<nome>/` no repositório | depois do merge e do deploy |
| Capacidade do catálogo | `skills/catalog/<nome>/` no repositório; `lab-default: "true"` entra em todo tenant novo | depois do deploy; tenants que já têm a capacidade recebem a versão nova com `grant_capability` de novo |
| Workflow de um tenant | MCP `save_workflow`, `POST /t/<slug>/workflows`, comando `upsert_workflow`, ou editando os arquivos em R2 → `powerhouse-lab-skills` → `tenants/<tenant>/<nome>/` | na próxima execução |
| Workflow de usuário | `save_workflow` com `scope: personal` e `owner_id`, ou em R2 → `users/<tenant>/<dono>/<nome>/` | na próxima execução |

Depois de mudar `skills/` no repositório, rode `npm run build:skills` e faça commit junto. `system/` e `catalog/` no R2 ficam sempre iguais ao repositório: o que for posto ali à mão é apagado. Uma SKILL de tenant editada à mão e quebrada não roda: a execução responde o erro e nada é criado. Para ver a SKILL de um workflow: MCP `read_skill` ou `GET /t/<slug>/workflows/<nome>/skill`.

## Acessos

O jeito normal de dar acesso é convidar pelo Claude: peça ao conector do Lab para convidar `pessoa@exemplo.pt` no tenant `X` com papel `editor` (ferramenta `invite`, só para `owner`). A pessoa recebe o e-mail do mini-ID, aceita, cria a passkey e entra já com o papel, limitado àquele tenant. Quem já é operador não tem o acesso alterado por um convite.

Pelo console do D1:

```sql
-- quem já entrou pelo mini-ID, papel e onde está
SELECT * FROM v_identities;

-- dar acesso ao MCP (role: owner | editor | viewer; tenants: * ou slugs separados por vírgula)
INSERT INTO operators (supabase_user_id, label, role, tenants) VALUES ('<uuid do mini-ID>', 'Nome', 'editor', '*');

-- tirar acesso
UPDATE operators SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE supabase_user_id = '<uuid>';

-- token de app para um tenant: copie do result e depois apague o result
INSERT INTO admin_commands (command, args) VALUES ('issue_token', '{"tenant":"acme","label":"meu-app"}');
UPDATE admin_commands SET result = NULL WHERE id = <id>;

-- revogar token
UPDATE api_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE label = 'meu-app';
```

## Onde ver cada coisa

| O quê | Onde |
|---|---|
| Tenants com contagem por tipo | `SELECT * FROM v_tenant_overview;` |
| Qualquer entidade de qualquer tenant | `SELECT * FROM directory WHERE name LIKE '%...%';` |
| Execução passo a passo, tentativas e erro | Workers & Pages → Workflows → `powerhouse-lab-automation` (id da instância = `run_id`) |
| Criação de tenant | Workers & Pages → Workflows → `powerhouse-lab-provision-tenant` |
| Arquivos, snapshots, manifesto | R2 → `powerhouse-lab-blobs` → `tenants/<id>/` |
| Logs do Worker | Worker `powerhouse-lab` → Observability |

## Backup

A capacidade padrão `backup-diario` roda `snapshot` a cada 24 h em cada tenant e grava em `tenants/<id>/snapshots/`. Cópia na hora: comando `snapshot_tenant`.

## Verificar o log de um tenant

`GET /t/<slug>/log/verify` (token do tenant ou admin) recalcula a cadeia de hashes. `{"ok": true}` = nada foi alterado. `{"ok": false, "broken_at_seq": N}` = a linha N ou anterior foi mexida fora do Lab.

## Problemas comuns

| Sintoma | Causa provável | O que fazer |
|---|---|---|
| Comando parado em `pending` | cron não rodou | Worker → Triggers: cron `* * * * *` ativo; Observability para erro |
| Comando com `status = error` | `result.error` diz o motivo | corrigir os `args` e inserir de novo |
| MCP responde `NOT_AN_OPERATOR` | pessoa sem linha em `operators` | inserir em `operators` |
| MCP responde 401 | token de outro app ou expirado | reconectar o conector no Claude |
| Execução em `waiting` | esperando um evento | `waitsOf` no card ou `emit_event` com o tipo esperado |
| `/t/...` responde 423 | tenant suspenso ou provisionando | `resume_tenant` ou ver o workflow de provisionamento |
