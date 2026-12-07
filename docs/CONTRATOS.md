# Contratos

Tudo o que outro código pode chamar. **Já construído** = em produção e coberto por teste. **A construir** = desenho aprovado; os detalhes fecham na fase indicada.

## 1. RPC do TenantDO — Já construído

Chamado pelo próprio Worker com `tenantStub(env, tenantId)`. Nomes e assinaturas são fixos (o teste `superfície RPC do TenantDO não muda` falha se mudarem). Erros chegam como `Error("[status] mensagem")`.

| Método | Módulo | Retorno |
|---|---|---|
| `init({tenantId, slug, name})` | tenant | `{tenantId}`; 409 se o objeto é de outro tenant |
| `snapshot(actor)` | tenant | `{key, entities, relations}`; grava JSON em R2 `tenants/<id>/snapshots/` |
| `upsertEntity(input, actor)` | registro | entidade; cria (precisa `kind` e `name`) ou atualiza por `id` ou por `kind`+`slug`; `data` é mesclado (`null` apaga campo) |
| `getEntity(id)` | registro | entidade + `relations.out` e `relations.in` |
| `listEntities({kind,status,q,limit,after})` | registro | `{items, next}`; arquivados ficam de fora sem `status` |
| `syncIdentityPerson({id,email,name,event})` | registro | `{action: created/linked/updated/archived/noop, entity}` |
| `archiveEntity(id, actor)` | registro | entidade arquivada (workflow arquivado deixa de rodar) |
| `setBlob(entityId, key, meta, actor)` | registro | entidade com `data.blob` |
| `relate(from, predicate, to, data, actor)` | registro | relação (única por from+predicate+to; repetir atualiza `data`) |
| `unrelate(id, actor)` | registro | relação removida |
| `getWorkflow(ref)` | espacos | instalação por id ou slug: `type`, `visibility`, `owner_id`, `skill_key`, `skill_version`, gatilho (sem passos: estão na SKILL) |
| `listWorkflows({visibility, owner})` | espacos | lista, com filtro opcional |
| `upsertWorkflow(w, opts, actor)` | espacos | grava a SKILL em `tenants/<tenant>/<nome>/` e instala; `visibility` `admins`, `members` ou `private` (padrão `private` com `owner_id`, senão `admins`); sistema nunca; editar capacidade cria a versão própria |
| `installSkill(source, actor)` | espacos | aponta para `system/<nome>` ou `catalog/<nome>`, sem copiar; apaga a versão própria se houver |
| `setVisibility(ref, visibility, actor)` | espacos | troca a marca da SKILL do tenant (promoção: `private` → `members`/`admins`) |
| `readSkill(ref)` | espacos | SKILL do workflow, lida na fonte: tipo, visibilidade, dono, origem, gatilho, instruções, passos, `skill_md`, versão |
| `disableWorkflow(ref, actor)` | espacos | `{workflow, enabled:false}` |
| `startRun(ref, input, trigger)` | executor | `{run_id, workflow}`; usa a versão atual da SKILL; 409 se desligado ou sem SKILL; 400 se a SKILL estiver quebrada |
| `registerWait(runId, eventType)` | executor | `true` (usado pelo motor) |
| `waitsOf(runId)` | executor | tipos de evento esperados |
| `finishRun(runId, status, output)` | executor | `true` (usado pelo motor) |
| `getRun(runId)` / `listRuns(limit)` | executor | execução(ões) com `workflow_slug` |
| `emit(type, payload, actor)` | executor | `{type, started, delivered}` |
| `events(limit, entityId?)` / `verifyLog()` | tenant | log / `{ok, events, head}` |

## 2. Workflows: passos e SKILL — Já construído

```json
{ "steps": [
  { "id": "pessoa", "do": "entity.upsert", "with": { "kind": "person", "name": "{{input.name}}" } },
  { "id": "ligar", "if": "{{input.owner_id}}", "do": "relation.create",
    "with": { "from": "{{steps.pessoa.id}}", "predicate": "responde_a", "to": "{{input.owner_id}}" } },
  { "id": "espera", "do": "wait_for_event", "with": { "type": "aprovado.{{steps.pessoa.id}}", "timeout": "3 days" } }
]}
```

| Campo do passo | Regra |
|---|---|
| `id` | `[A-Za-z0-9_-]{1,64}`, único no workflow |
| `do` | um tipo da tabela abaixo |
| `with` | argumentos; aceita variáveis |
| `if` | o passo roda se o valor renderizado não for vazio, `false`, `0` ou `"false"` |
| `retries` | tentativas da ação (padrão 3) |

Variáveis: `{{input.x}}`, `{{steps.<id>.campo}}`, `{{tenant.id}}`, `{{run.id}}`. Um valor que é só a variável mantém o tipo; dentro de texto vira texto. Workflow com gatilho `event` recebe `{{input.event.type}}` e `{{input.event.payload.x}}`.

| Tipo (`do`) | `with` | Estado |
|---|---|---|
| `entity.upsert` | campos de entidade | Já construído |
| `entity.archive` | `id` | Já construído |
| `relation.create` | `from`, `predicate`, `to`, `data` | Já construído |
| `emit` | `type`, `payload` | Já construído |
| `workflow.run` | `workflow`, `input` | Já construído |
| `snapshot` | — | Já construído |
| `blob.put` | `key`, `content`, `content_type` | Já construído |
| `http` | `url`, `method`, `headers`, `body`, `fail_on_error` | Já construído |
| `sleep` | `duration` | Já construído |
| `wait_for_event` | `type`, `timeout` | Já construído |
| `ask` | tarefa para uma entidade ou cadeira; ver §7 | A construir (Fase 2b) |
| `code` | código do tenant em Dynamic Worker | Proposta, precisa aprovação |

| Tipo | `lab-visibility` | Lugar no R2 | Quem cria | Dono |
|---|---|---|---|---|
| sistema | `lab` | `system/<nome>/` | repositório (`skills/system/`) | — |
| do tenant (capacidade) | `admins` | `catalog/<nome>/`, referenciado; `tenants/<tenant>/<nome>/` só se o tenant editar | repositório (`skills/catalog/`), concedida por `grant_capability` | — |
| do tenant | `admins` ou `members` | `tenants/<tenant>/<nome>/` | tenant (MCP, HTTP, admin) | opcional |
| de usuário | `private` | `tenants/<tenant>/<nome>/` | tenant | obrigatório: uma pessoa ou um agente |

### Pacote SKILL — Já construído

Cada workflow é uma pasta no padrão [Agent Skills](https://developers.cloudflare.com/agents/skills/):

```
<nome>/
  SKILL.md        cabeçalho + instruções em Markdown
  workflow.json   { "input": {JSON Schema}, "steps": [...] }  (os passos no formato acima)
```

```markdown
---
name: backup-diario
description: Grava uma cópia completa do tenant no R2 uma vez por dia. Roda sozinho pela agenda.
metadata:
  lab-title: Backup diário
  lab-visibility: admins
  lab-trigger: schedule
  lab-schedule-seconds: "86400"
---

# Backup diário
...
```

| Campo | Regra |
|---|---|
| `name` | igual ao nome da pasta e ao `slug` do workflow; minúsculas, números e hífen |
| `description` | o que faz e quando usar; é o que o catálogo mostra a modelos e agentes |
| `metadata.lab-title` | nome exibido |
| `metadata.lab-visibility` | `lab` (só sistema), `admins`, `members` ou `private` |
| `metadata.lab-trigger` | `manual`, `schedule` ou `event` |
| `metadata.lab-schedule-seconds` | com `schedule`: intervalo, ≥ 60 (texto) |
| `metadata.lab-event-type` | com `event`: tipo do evento |
| `metadata.lab-owner` | id da pessoa ou do agente dono; obrigatório com `private` |
| `metadata.lab-default` | só no catálogo: `"true"` entra em todo tenant novo |
| `metadata.lab-origin` | versão própria de uma capacidade: `catalog/<nome>@<versão>`; promovido: `promoted:<dono>` |

**Entrada (`input`).** JSON Schema (draft 2020-12, `type: object`) opcional em `workflow.json`. O Lab confere a entrada antes de a execução começar (400 `INVALID`, nada é criado) e devolve o schema em `read_skill`, em `GET /me` e em `GET /t/{tenant}`, para frontends desenharem o formulário. Os `onboard-*`, `offboard-entity` e `aprovacao-de-cadastro` têm schema.

Versão = os 16 primeiros caracteres do sha256 de `SKILL.md` + `workflow.json`. Qualquer aviso do parser oficial (`parseSkill` de `agents/skills`) recusa a SKILL.

## 3. Eventos — Já construído

- `type`: texto livre até 100 caracteres. Para `wait_for_event` o tipo é normalizado (`eventKey`: tudo que não é letra, número, `_` ou `-` vira `_`).
- `payload.entity_id` (se houver) liga o evento à entidade no log.
- Eventos que o Lab emite: `<kind>.created`, `<kind>.updated`, `<kind>.archived`, `<kind>.onboarded`, `relation.created`, `relation.deleted`, `blob.stored`, `workflow.disabled`, `run.started`, `run.done`, `run.error`, `entity.offboarded`, `tenant.initialized`, `tenant.snapshot`, `tenant.provisioned`, `person.identity_created`, `person.identity_updated`, `person.identity_linked`, `person.invited`, `approval.requested`, `workflow.installed`, `workflow.visibility_changed`.

## 4. API HTTP — Já construído

**O contrato é o `/openapi.json`** (OpenAPI 3.1), com a tela navegável em `/docs` e uma cópia versionada em [`docs/openapi.json`](openapi.json) (o CI confere que bate com o código e barra mudança que quebra a API). Quem gera e valida é o **chanfana** (biblioteca da Cloudflare sobre o Hono), a partir das rotas declaradas em `src/acesso/` e dos esquemas Zod de `src/acesso/esquemas.ts`: rota nova aparece documentada sozinha. Os mesmos esquemas valem no MCP.

| Grupo | Rotas | Quem chama |
|---|---|---|
| Descoberta | `/`, `/health`, `/openapi.json`, `/docs`, `/.well-known/api-catalog`, `/.well-known/mcp/server-card.json`, `/.well-known/agent-skills/index.json`, `/.well-known/oauth-protected-resource[/mcp]` | qualquer um, sem login |
| Admin | `/admin/tenants`, `/admin/directory`, `/admin/commands` (§6) | `ADMIN_TOKEN` |
| Eu | `/me` | token do mini-ID |
| Sinais | `POST /hooks/mini-id` (§7) | só o mini-ID (`MINI_ID_HOOK_SECRET`) |
| Tenant | `/t/{tenant}/...`: o tenant e o que posso nele, entidades, arquivo, relações, cadastro (`onboard`), workflows, SKILL, execuções, eventos, log | token do mini-ID (vale o papel da pessoa), token de app do tenant (vale como admin do tenant) ou `ADMIN_TOKEN` (admin do Lab); tenant `active` (senão 423) |

Regras de toda rota:

- **Papel.** Com token do mini-ID, cada rota respeita o papel no tenant ([ARQUITETURA.md](ARQUITETURA.md#identidade-e-autoridade)): escrita no registro, eventos e log pedem admin (403 `FORBIDDEN`); o que o papel não vê responde 404.
- **Entrada validada.** Campo a mais ou com formato errado: 400 `INVALID`, com o que falhou no `detail`.
- **Erros em Problem Details (RFC 9457).** `application/problem+json` com `type`, `title`, `status`, `detail`, `next_action` e o `code` estável, o mesmo vocabulário do MCP (`src/shared/erros.ts`). Erro interno não mostra detalhe.
- **Método errado:** 405 com `Allow`.
- **Limite de uso:** 300 chamadas por minuto por token (ou por IP sem token), pelo rate limiting nativo. Passou: 429 `RATE_LIMITED` com `Retry-After`.
- **CORS:** rotas públicas aceitam qualquer origem; rotas com login só as origens de `CORS_ORIGINS`; `/admin` e `/mcp` nenhuma.

**`GET /me`** (e a ferramenta `me` do MCP): quem sou, meus tenants e o papel em cada um; para um tenant (`?tenant=`, ou o único ativo), o que o papel permite (`can`), os tipos que posso cadastrar (`register`) e os workflows que posso ver e rodar (`workflows`, com `can_run`), cada um com o schema `input`. `GET /t/{tenant}` devolve o mesmo bloco do tenant. É o que um frontend lê para se montar.

Descoberta, para quem chega sem saber nada:

| Endereço | Formato |
|---|---|
| `/` | JSON com os endereços abaixo e cabeçalho `Link` (`api-catalog`, `service-desc`, `mcp-server-card`, `agent-skills`, `service-doc`) |
| `/.well-known/api-catalog` | Linkset do RFC 9727 (`application/linkset+json`): API HTTP e MCP, cada um com descrição, docs e situação |
| `/openapi.json` | OpenAPI 3.1 |
| `/.well-known/mcp/server-card.json` | nome, versão, transporte `streamable-http` em `/mcp` e login |
| `/.well-known/agent-skills/index.json` | Agent Skills Discovery 0.2.0: a SKILL pública "como usar o Lab", com `sha256` |
| `/health` | `{status, version, d1_ms}` |

As SKILLs de sistema e dos tenants não são públicas: têm visibilidade e pedem login.

## 5. MCP — Já construído

`POST /mcp`, MCP 2026-07-28 sem estado; um servidor novo por requisição. Token do mini-ID obrigatório; sem token: 401 com `WWW-Authenticate: Bearer resource_metadata="…", scope="openid email profile"` (do `OAuthResourceServer` da Cloudflare). Token válido de quem não é admin do Lab nem tem papel em algum tenant: 403 `NO_ACCESS`. Cada ferramenta respeita o papel de quem chama no tenant ([ARQUITETURA.md](ARQUITETURA.md#identidade-e-autoridade)); o que o papel não deixa ver responde `NOT_FOUND`.

| Ferramenta | Escreve | Faz |
|---|---|---|
| `lab_overview` | não | tenants com o seu papel em cada um (`lab`, `admin`, `member`) e foco: workflows, execuções e esperas que você pode ver |
| `me` | não | o mesmo de `GET /me`: tenants, papel, permissões, cadastros e workflows que você pode ver e rodar, com o schema da entrada |
| `search` | não | `listEntities` |
| `get_entity` | não | entidade + 20 últimos eventos |
| `register` | sim (admin) | roda `onboard-<kind>` e espera até 10 s |
| `update_entity` | sim (admin) | `upsertEntity` por id |
| `relate` | sim (admin) | `relate` |
| `save_workflow` | sim | grava a SKILL no lugar do tenant; `visibility` `private` (padrão, dono = quem chama), `members` ou `admins` (só admin); aceita `description` e `instructions` |
| `read_skill` | não | a SKILL de um workflow: descrição, instruções, passos e schema da entrada |
| `set_workflow_visibility` | sim (admin) | troca a visibilidade de um workflow do tenant; promover = tirar de `private` |
| `run_workflow` | sim | executa o que o papel deixa rodar e espera até `wait_seconds` |
| `run_status` | não | só para o card (invisível ao modelo) |
| `invite` | sim (admin) | convite pelo mini-ID, pessoa no tenant com o id do mini-ID e, opcional, papel `member` ou `admin` neste tenant |
| `emit_event` | sim (admin) | `emit` |
| `my_queue`, `answer_task`, `pulse`, `request` | — | A construir (Fase 2b) |

Erro de ferramenta: `isError: true` e texto JSON `{code, message, nextAction, detail}`, com o mesmo vocabulário de códigos do HTTP (`src/shared/erros.ts`). A lista de códigos está no `/openapi.json` (`components.schemas.Problem`).

## 6. Comandos admin — Já construído

Por `POST /admin/commands` (resposta `{command, status, result}` na hora) ou por uma mensagem `{"command", "args"}` na Cloudflare Queue `powerhouse-lab-admin` (resultado nos Workers Logs; `issue_token` só por HTTP).

| Comando | `args` |
|---|---|
| `provision_tenant` | `slug`, `name`, `owner_email?`, `owner_name?` |
| `suspend_tenant` · `resume_tenant` | `tenant` |
| `grant_capability` · `revoke_capability` | `tenant`, `capability` |
| `onboard` | `tenant`, `kind`, `input` |
| `upsert_workflow` | `tenant` + campos do workflow |
| `run_workflow` | `tenant`, `workflow`, `input?` |
| `emit_event` | `tenant`, `type`, `payload?` |
| `snapshot_tenant` | `tenant` |
| `issue_token` | `tenant`, `label?` |

## 7. Despachante e fila — A construir (Fase 2b)

| Item | Contrato aprovado |
|---|---|
| Passo `ask` | Cria uma tarefa para uma entidade (pessoa ou agente) ou para uma cadeira e espera a resposta com `waitForEvent` |
| Tarefa (`tasks`) | Tipos: `approve`, `choose`, `sign`, `text`, `form`, `work`. Guarda pergunta, opções, destinatário, prazo, resposta e quem respondeu |
| Prazo | É o `timeout` do `waitForEvent`. `on_timeout`: `fail`, `default` (usa uma resposta padrão) ou `escalate` (repassa) |
| Cadeira | Entidade `object` com `data.tipo = "cadeira"`; quem ocupa = relação `ocupa` (pessoa ou agente → cadeira) |
| Cadeira vazia | A tarefa vai para os donos do tenant |
| Mais de um destinatário | A primeira resposta fecha a tarefa |
| Fila geral / pessoal | Todas as tarefas do tenant; a pessoal filtra pelo destinatário e pelas cadeiras que ele ocupa |
| MCP | `my_queue` (minha fila), `answer_task` (responder), `pulse` (o que mudou), `request` (pedir algo a uma entidade) |

## 8. API da Queue e membros — A construir (Fase 3)

| Item | Contrato aprovado |
|---|---|
| `/q/...` | API HTTP da Queue: fila pessoal, responder, detalhes de tarefa e de entidade |
| Login | Cliente OAuth "Queue" no mini-ID, com `audience` própria |
| Papel | O mesmo de `memberships` (`admin`, `member`) que vale no MCP |

O que a tela da Queue precisa, item por item: [PLANO.md](PLANO.md#fase-3--api-da-queue-e-membros).

## 7. Sinais do mini-ID — Já construído

O banco do mini-ID avisa o Lab por `POST /hooks/mini-id` (gatilhos com `pg_net`), com `Authorization: Bearer <MINI_ID_HOOK_SECRET>`. Corpo: `{type, user_id, session_id?, client_id?, banned?, at}`, só ids, nunca e-mail. O Lab responde 202 e põe o aviso na Queue `powerhouse-lab-sinais`. O consumidor grava o evento `type` (ator `mini-id`) em cada tenant ativo onde a pessoa tem lugar, e workflows com gatilho de evento podem responder.

| `type` | Quando |
|---|---|
| `identity.created` | conta criada (convite aceito) |
| `identity.updated` | e-mail, dados do perfil ou bloqueio mudaram (`banned`) |
| `identity.deleted` | conta apagada |
| `session.started` | login, inclusive a troca do código OAuth por tokens |
| `session.refreshed` | troca do token de sessão (refresh) |
| `session.ended` | sessão encerrada ou revogada |
