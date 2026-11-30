# Powerhouse Lab — Registry multitenant na Cloudflare

Registry de **Pessoas, Agentes, Máquinas, Objetos, Apps e Workflows**, um tenant isolado por Durable Object.
Não tem painel próprio: **o painel da Cloudflare é o painel admin.**

| Peça | Produto Cloudflare | Para quê |
|---|---|---|
| `powerhouse-lab-control` | **D1** | tenants, diretório global, catálogos, **fila de comandos do admin** |
| `TenantDO` | **Durable Object com SQLite** | um banco isolado por tenant: entidades, relações, workflows, execuções, log assinado |
| `powerhouse-lab-blobs` | **R2** | arquivos das entidades, snapshots, saídas de workflows |
| `powerhouse-lab-provision-tenant` | **Workflows** | workflow de sistema que cria um tenant do zero |
| `powerhouse-lab-automation` | **Workflows** | motor que executa qualquer workflow declarado em JSON |
| cron `* * * * *` | **Cron Triggers** | executa o que você escreve na tabela `admin_commands` |

## Os 4 tipos de workflow (`scope`)

| scope | Nome | De onde vem |
|---|---|---|
| `system` | Workflows de sistema | tabela `system_workflows` no D1; entram em todo tenant (onboarding de cada tipo, offboarding) |
| `capability` | Capacidades do tenant | tabela `capabilities` no D1; `is_default = 1` entra sozinho, o resto via `grant_capability` |
| `operation` | Funcionamento do tenant | criado por tenant (ex.: fechamento mensal agendado) |
| `personal` | Workflows pessoais | criado por tenant, **obrigatoriamente com dono que é uma pessoa** |

Sistema e capacidade só mudam pelo catálogo no D1: o tenant não consegue sobrescrever.

---

## Deploy (só com mouse, sem terminal)

1. **GitHub** → New repository (ex.: `powerhouse-lab`) → na página do repositório vazio, clique em **uploading an existing file** → arraste **o conteúdo** desta pasta (as pastas `src`, `migrations` e os arquivos soltos) → Commit.
2. **Painel da Cloudflare** → **Workers & Pages** → **Create** → **Import a repository** → escolha o repositório → **Deploy**. Pode deixar os comandos como estão (`npx wrangler deploy`).
3. Pronto. O Lab fica em **https://lab.danpowerhouse.com** (e também no endereço workers.dev). O deploy cria o D1 `powerhouse-lab-control` e o bucket R2 `powerhouse-lab-blobs`. O Worker cria as tabelas sozinho na primeira execução.
4. (Opcional, só para a API HTTP de admin) Worker `powerhouse-lab` → **Settings → Variables and Secrets → Add** → tipo *Secret*, nome `ADMIN_TOKEN`, valor: uma senha longa.

**Se o primeiro deploy reclamar do D1 ou do R2:** crie à mão no painel um banco D1 chamado `powerhouse-lab-control` e um bucket R2 chamado `powerhouse-lab-blobs`. Depois, no GitHub, edite `wrangler.jsonc` e adicione `"database_id": "<id que aparece na página do D1>"` dentro do bloco do D1. O deploy roda de novo sozinho a cada commit.

---

## Administrar pelo painel

**Workers & Pages → D1 → powerhouse-lab-control → Console.** Cada comando é uma linha nesta tabela; o Worker executa em até 1 minuto e escreve o resultado na mesma linha.

```sql
-- Criar tenant (o dono vira uma Pessoa pelo workflow onboard-person)
INSERT INTO admin_commands (command, args) VALUES
('provision_tenant', '{"slug":"acme","name":"Acme Ltda","owner_email":"dono@acme.com","owner_name":"Dono"}');

-- Ver o resultado de tudo
SELECT id, command, status, result FROM admin_commands ORDER BY id DESC;

-- Ver os tenants com contagem por tipo
SELECT * FROM v_tenant_overview;

-- Buscar qualquer entidade de qualquer tenant
SELECT * FROM directory WHERE name LIKE '%servidor%';
```

Cadastros (rodam os workflows de sistema):

```sql
INSERT INTO admin_commands (command, args) VALUES
('onboard', '{"tenant":"acme","kind":"agent","input":{"name":"Assistente","slug":"assistente","agent_type":"llm","model":"llama","owner_id":"per_..."}}');
-- kind: person | agent | machine | object | app
-- campos do input: veja a definição em  SELECT definition FROM system_workflows;
```

Capacidades, workflows e eventos:

```sql
INSERT INTO admin_commands (command, args) VALUES ('grant_capability',  '{"tenant":"acme","capability":"inventario-de-maquinas"}');
INSERT INTO admin_commands (command, args) VALUES ('revoke_capability', '{"tenant":"acme","capability":"inventario-de-maquinas"}');
INSERT INTO admin_commands (command, args) VALUES ('run_workflow',      '{"tenant":"acme","workflow":"aprovacao-de-cadastro","input":{"entity_id":"agt_..."}}');
INSERT INTO admin_commands (command, args) VALUES ('emit_event',        '{"tenant":"acme","type":"approval.granted.agt_...","payload":{"by":"per_..."}}');
INSERT INTO admin_commands (command, args) VALUES ('snapshot_tenant',   '{"tenant":"acme"}');
INSERT INTO admin_commands (command, args) VALUES ('suspend_tenant',     '{"tenant":"acme"}');
INSERT INTO admin_commands (command, args) VALUES ('resume_tenant',      '{"tenant":"acme"}');
INSERT INTO admin_commands (command, args) VALUES ('issue_token',        '{"tenant":"acme","label":"meu-app"}');
-- issue_token: copie o token do result e depois apague: UPDATE admin_commands SET result = NULL WHERE id = <id>;
-- revogar:  UPDATE api_tokens SET revoked_at = datetime('now') WHERE label = 'meu-app';
```

Workflow de funcionamento (agendado) e workflow pessoal:

```sql
INSERT INTO admin_commands (command, args) VALUES ('upsert_workflow', '{"tenant":"acme",
 "slug":"fechamento","name":"Fechamento mensal","scope":"operation",
 "trigger_type":"schedule","schedule_every_seconds":2592000,
 "definition":{"steps":[{"id":"copia","do":"snapshot"}]}}');

INSERT INTO admin_commands (command, args) VALUES ('upsert_workflow', '{"tenant":"acme",
 "slug":"minhas-notas","name":"Minhas notas","scope":"personal","owner_id":"per_...",
 "definition":{"steps":[{"id":"nota","do":"blob.put","with":{"key":"notas/{{run.id}}.txt","content":"{{input.texto}}"}}]}}');
```

Nova capacidade ou novo workflow de sistema para **todos**: insira em `capabilities` / `system_workflows` no mesmo console (mesmo formato das sementes no fim de `migrations/0001_control_plane.sql`).

### Onde ver cada coisa no painel

- **Execuções passo a passo, com retry e erro de cada passo:** Workers & Pages → **Workflows** → `powerhouse-lab-provision-tenant` / `powerhouse-lab-automation`.
- **Arquivos, snapshots e manifesto de cada tenant:** **R2** → `powerhouse-lab-blobs` → `tenants/<id>/`.
- **Logs do Worker:** Worker `powerhouse-lab` → **Observability**.
- **Dados completos de um tenant:** rode `snapshot_tenant` e abra o JSON no R2.

---

## Formato de um workflow

```json
{ "steps": [
  { "id": "pessoa", "do": "entity.upsert", "with": { "kind": "person", "name": "{{input.name}}" } },
  { "id": "ligar",  "if": "{{input.owner_id}}", "do": "relation.create",
    "with": { "from": "{{steps.pessoa.id}}", "predicate": "responde_a", "to": "{{input.owner_id}}" } },
  { "id": "espera", "do": "wait_for_event", "with": { "type": "aprovado.{{steps.pessoa.id}}", "timeout": "3 days" } }
]}
```

Ações: `entity.upsert` · `entity.archive` · `relation.create` · `emit` · `workflow.run` · `snapshot` · `blob.put` · `http` · `sleep` · `wait_for_event`.
Variáveis: `{{input.x}}`, `{{steps.<id>.campo}}`, `{{tenant.id}}`, `{{run.id}}`. Um workflow com `trigger_type: "event"` recebe `{{input.event.type}}` e `{{input.event.payload...}}`.
Cada passo vira um passo durável do Cloudflare Workflows (3 tentativas com espera crescente por padrão).

## API HTTP (opcional)

Admin (`Authorization: Bearer <ADMIN_TOKEN>`): `GET /admin/tenants` · `GET /admin/directory?kind=&q=` · `POST /admin/commands {"command","args"}`.

Tenant (`Authorization: Bearer <token do tenant>`), base `/t/<slug>`:
`GET|POST /entities` · `GET|PATCH|DELETE /entities/<id>` · `PUT|GET /entities/<id>/blob` · `POST /relations` · `DELETE /relations/<id>` ·
`POST /onboard/<kind>` · `GET|POST /workflows` · `POST /workflows/<slug>/run` · `GET /runs` · `POST /events/<type>` · `GET /log` · `GET /log/verify`.

`/log/verify` recalcula a cadeia de hashes do log do tenant e diz se algo foi adulterado.

---

## MCP para o Claude (`https://lab.danpowerhouse.com/mcp`)

- **Protocolo:** MCP 2026-07-28 stateless (também atende clientes 2025). Cada chamada acorda o Worker e o Durable Object do tenant; nada fica ligado.
- **Identidade:** mini-ID (`https://id.danpowerhouse.com`, Supabase Auth com OAuth 2.1). O Lab confere o token com as chaves públicas, sem chamar o Supabase, e só aceita `aud = https://lab.danpowerhouse.com/mcp` do cliente `Powerhouse Lab · Claude`.
- **Pessoas:** quem entra no Lab fica em `identities` (sem tenant). No primeiro uso de cada tenant, a pessoa é criada nele com o **mesmo id do mini-ID**; se já havia alguém com o mesmo e-mail, a identidade é ligada a essa pessoa.
- **Só entra token do cliente do Lab** (`AUTH_CLIENT_ID` e `AUTH_AUDIENCE` no `wrangler.jsonc`). Tokens de outros apps do mini-ID são recusados.
- **Autoridade:** tabela `operators` no D1. `role`: `owner` / `editor` (lê e escreve) ou `viewer` (só lê). `tenants`: `*` ou slugs separados por vírgula. `default_tenant`: opcional.

```sql
-- quem já entrou, com papel e tenants
SELECT * FROM v_identities;
-- dar acesso (o id é o "mini-ID" da pessoa: aparece em v_identities e em id.danpowerhouse.com/account)
INSERT INTO operators (supabase_user_id, label, role) VALUES ('<uuid>', 'Nome', 'editor');
-- tirar acesso
UPDATE operators SET revoked_at = datetime('now') WHERE supabase_user_id = '<uuid>';
```

**Ferramentas:** `lab_overview`, `search`, `get_entity`, `register` (onboarding pelos workflows de sistema), `update_entity`, `relate`, `save_workflow` (só `operation` e `personal`), `run_workflow`, `emit_event`. Toda escrita vai para o log assinado como `mcp:<id do usuário>`.

**Ligar no Claude:** Configurações → Conectores → Adicionar conector personalizado → URL `https://lab.danpowerhouse.com/mcp` → em configurações avançadas, *OAuth Client ID* = `16d633b2-19ac-4e27-94ea-c3f576e74be5`.

## Cards dentro do Claude e do ChatGPT (MCP Apps)

As ferramentas do MCP mostram cards interativos na conversa. É uma tela única (`ui/app.ts` + `ui/style.css`), servida como `ui://powerhouse-lab/card-<versão>.html`, que segue só o núcleo comum do padrão MCP Apps, então funciona igual no Claude e no ChatGPT:

| Card | Aparece em | O que faz |
|---|---|---|
| **Lab** | `lab_overview` | Tenant (com troca entre tenants), os seis mundos com contagem, aprovações pendentes e últimas execuções. |
| **Entidade** | `get_entity`, `register`, `update_entity` | Cada tipo com seu mundo: glifo, cor e campos próprios (pessoa: e-mail e mini-ID; agente: tipo, modelo, a quem responde; máquina: host, local, operador; objeto: descrição, dono; app: endereço, mantenedor). Relações viram atalhos. |
| **Execução** | `run_workflow`, `register` em espera | Passos do workflow ao vivo e botão **Aprovar** quando está esperando aprovação. |

O que o card **não** faz, de propósito, para servir aos dois hosts:
- **Endereço próprio:** não define `ui.domain`.
- **Recursos externos:** não carrega nada de fora (sem CDN, sem iframes).
- **Recursos só do ChatGPT:** não usa `window.openai`.
- **Dados:** todo dado passa por chamadas de ferramenta, e o host as encaminha com o login de quem está usando.
- **Pedidos com texto livre:** "Editar", "Ligar" e os atalhos das relações viram uma mensagem para o assistente.

**Assinatura:** todo card termina com o raio + **POWERHOUSE LAB** embaixo à esquerda, para lembrar que vem do conector do Lab e não de algo gerado na hora. Segue a linguagem do guia da mini (`dan-powerhouse/mini-brand`):
- **Vetor:** a palavra é desenhada em vetor, nunca digitada, em Inter ExtraBold.
- **Cores:** só preto `#000000` no modo claro e off-white `#F2F2F2` no escuro.

O desenho fica em `ui/brand/powerhouse-lab.svg`, gerado por `ui/brand/wordmark.py`.

Há uma única ferramenta só da tela: `run_status`, invisível para o modelo, que acompanha a execução.

**Mudar o card:**
1. Edite `ui/app.ts` ou `ui/style.css`.
2. Rode `npm run build:ui`. Isso gera `src/ui/view.gen.ts`, que vai commitado junto.
3. Faça o push.

A versão no endereço muda sozinha, então o Claude busca a tela nova.
