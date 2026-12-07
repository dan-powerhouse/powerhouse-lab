# Arquitetura

## Visão geral

```
LLMs (MCP) / Queue / apps ──► Worker powerhouse-lab ──► TenantDO (1 por tenant, SQLite)
                              │                         │
                              │                         ├─► Workflows: powerhouse-lab-automation
                              │                         ├─► R2: powerhouse-lab-blobs
                              │                         ├─► R2: powerhouse-lab-skills (SKILLs)
                              │                         └─► D1: directory (projeção)
                              └─► D1: powerhouse-lab-control
mini-ID (Supabase Auth) ──► tokens verificados no Worker pelas chaves públicas
```

O `TenantDO` de cada tenant é a fonte da verdade daquele tenant. O D1 guarda o que é global: tenants, capacidades concedidas, admins do Lab, papéis nos tenants, tokens, fila de comandos e uma projeção das entidades para busca. Os workflows (de sistema, do tenant e de usuário) são SKILLs no R2 `powerhouse-lab-skills`.

## Separação de responsabilidades

| Responsabilidade | Onde | Estado |
|---|---|---|
| Registro de entidades | `src/registro/` | Já construído |
| Executor de workflows (Cloudflare Workflows) | `src/executor/` | Já construído |
| Workflows como SKILLs (padrão Agent Skills), lidos pelo motor, pelo MCP e por agentes | `src/espacos/skills.ts` | Já construído |
| Workflows de sistema, do tenant e de usuário: uma SKILL em um lugar só, com marcas de visibilidade | `src/espacos/` | Já construído |
| MCP com leitura e escrita no registro e no executor | `src/acesso/mcp.ts` | Já construído |
| API HTTP: **Hono** (rotas, CORS, erros) + **chanfana** (validação e OpenAPI) + **Workers Rate Limiting**, com as regras do Lab | `src/acesso/api.ts`, `endpoint.ts`, `http.ts`, `esquemas.ts` | Já construído |
| Descoberta pública: catálogo de APIs (RFC 9727), OpenAPI 3.1 e tela `/docs` (chanfana), cartão MCP, índice de SKILLs | `src/acesso/descoberta.ts` | Já construído |
| Despachante: envia uma tarefa a uma entidade (passo `ask`) | `src/despachante/` | A construir (Fase 2b) |
| Fila geral, vista pela fila pessoal de cada pessoa ou agente | `src/fila/` | A construir (Fase 2b) |
| API da Queue (`/q`) e frontend humano | `src/acesso/`, repo Queue | A construir (Fases 3 e 4) |
| Comunicador entre pessoas, agentes, máquinas, workflows e apps | `src/comunicador/` | A construir (Fase 4) |

## Módulos e dono de cada tabela

Regra: cada tabela tem um único módulo dono. Só o dono escreve nela. Outro módulo que precisa de algo chama o dono.

| Módulo | Tabelas (SQLite do tenant) | Arquivo de schema |
|---|---|---|
| `tenant/` | `meta`, `events` | `src/tenant/schema.sql` |
| `registro/` | `entities`, `relations` | `src/registro/schema.sql` |
| `espacos/` | `workflows` (instalação: SKILL, versão, gatilho, ligado) | `src/espacos/schema.sql` |
| `executor/` | `runs`, `waits` | `src/executor/schema.sql` |

| Módulo | Tabelas (D1 `powerhouse-lab-control`) | Arquivo |
|---|---|---|
| `shared/` (plano de controle) | `tenants`, `directory`, `tenant_capabilities`, `v_tenant_overview` | `migrations/0001_control_plane.sql` |
| `acesso/` | `api_tokens` (comandos do admin: Queue `powerhouse-lab-admin`) | `migrations/` |
| `acesso/` | `lab_admins` | `migrations/0002_lab_admins.sql` |
| `acesso/` | `identities`, `memberships`, `v_identities` | `migrations/0003_identities.sql` |

O `TenantDO` (`src/tenant/tenant-do.ts`) só cria os módulos, liga as dependências entre eles e expõe os métodos RPC. A lógica fica nos módulos.

Dependências entre módulos dentro do `TenantDO`:

| Módulo | Usa |
|---|---|
| `Registro` | núcleo; ao arquivar um workflow avisa `Espacos`; ao criar pessoa pelo mini-ID publica evento por `Gatilhos` |
| `Espacos` | núcleo, `Registro` (cada workflow é uma entidade), `Gatilhos.rearm` |
| `Execucoes` | núcleo, `Espacos` |
| `Gatilhos` | núcleo, `Execucoes` |

## Workflows como SKILLs

Todo workflow é uma pasta no padrão aberto [Agent Skills](https://developers.cloudflare.com/agents/skills/): `SKILL.md` (nome, descrição, instruções) e `workflow.json` (os passos). O mesmo arquivo serve a três leitores:

| Leitor | O que usa |
|---|---|
| Executor | `workflow.json`: os passos |
| MCP (Claude) | `description` no catálogo, `read_skill` para as instruções |
| Frontends | `input` (JSON Schema) de `workflow.json`, em `GET /me`, para desenhar o formulário |
| Agentes do Agents SDK | o bucket como fonte de skills (`r2(env.SKILLS, { prefix })`), com `activate_skill` |

**Regra: cada SKILL existe uma vez só e é lida na fonte na hora de usar.** Nada é copiado para "acompanhar" outra coisa.

Lugares no R2 `powerhouse-lab-skills`:

| Lugar | Caminho | Quem escreve |
|---|---|---|
| Sistema | `system/<nome>/` | Só o Lab: vem de `skills/system/` no repositório |
| Catálogo de capacidades | `catalog/<nome>/` | Só o Lab: vem de `skills/catalog/` no repositório |
| Tenant | `tenants/<tenant>/<nome>/` | O tenant: workflows do tenant e de usuários, no mesmo lugar |

O tipo vem da marca `lab-visibility` da SKILL:

| `lab-visibility` | Tipo | Quem vê o modelo |
|---|---|---|
| `lab` | sistema | só o admin do Lab |
| `admins` | do tenant | admins do tenant |
| `members` | do tenant | todos do tenant usam |
| `private` | de usuário | o dono (`lab-owner`: pessoa ou agente); o admin do tenant vê o modelo, não as execuções |

O que cada papel vê e faz: [Identidade e autoridade](#identidade-e-autoridade).

- **Catálogo no bundle:** `skills/system` e `skills/catalog` entram no bundle do Worker (`catalogo.gen.ts`): cada deploy traz o catálogo junto com o código que o usa, sem sincronizar nada. Agentes leem o mesmo catálogo como fonte `manifest` do Agents SDK (`catalogSkillSource`). O R2 guarda só as SKILLs dos tenants.
- **Instalação no tenant:** a tabela `workflows` guarda só qual SKILL (`skill_key`), a versão vista, se está ligada e a próxima hora da agenda. Visibilidade, dono e gatilho são um índice derivado da SKILL, refeito a cada leitura. Sistema e capacidades apontam para o catálogo; o tenant só ganha uma SKILL própria quando edita uma capacidade (`lab-origin: catalog/<nome>@<versão>`). Conceder a capacidade de novo volta a apontar para o catálogo e apaga a versão própria.
- **Promoção:** um workflow `private` vira do tenant trocando a marca (`setVisibility`); a SKILL fica no mesmo lugar e guarda `lab-origin: promoted:<dono>`.
- **Conferência:** todo `SKILL.md` passa pelo parser oficial (`agents/skills`); aviso do padrão é erro. Os passos passam pela mesma validação de sempre.

## Execução de workflows

1. `startRun` lê a SKILL no R2, na fonte. Se a versão mudou, o índice acompanha (gatilho, visibilidade, dono). SKILL quebrada ou ausente: a execução não começa.
2. `startRun` grava a execução em `runs` e cria uma instância de `powerhouse-lab-automation` com o **mesmo id** da execução, levando os passos daquela versão. Mudar a SKILL depois não altera execuções em andamento. O log `run.started` registra a versão.
3. `AutomationWorkflow` roda cada passo. Ações rodam em `step.do` com 3 tentativas e espera crescente. `sleep` e `wait_for_event` usam os passos nativos do Cloudflare Workflows.
4. `wait_for_event` grava a espera em `waits` e para. Um `emit` do mesmo tipo entrega o evento com `sendEvent` e a execução continua.
5. No fim, `finishRun` grava `done` ou `error` com a saída.

Os tipos de passo ficam em um registro (`src/executor/passos.ts`). Um tipo novo entra ali sem mexer no motor.

## Gatilhos

| Gatilho | Como funciona | Estado |
|---|---|---|
| `manual` | `startRun` por MCP, HTTP ou comando admin | Já construído |
| `event` | `emit` inicia todo workflow ligado com `event_type` igual, exceto o que emitiu | Já construído |
| `schedule` | Alarme do `TenantDO` roda os vencidos e reprograma | Já construído |

Dois ritmos acordam a empresa. O **simpático** são os estímulos inesperados: o mini-ID (Supabase, sempre ligado) avisa quando uma identidade muda ou troca token de sessão. O aviso passa pela Queue `powerhouse-lab-sinais` e vira evento (`identity.*`, `session.*`) em cada tenant da pessoa ([CONTRATOS.md §7](CONTRATOS.md#7-sinais-do-mini-id--já-construído)). O **parassimpático** é a agenda: os alarmes de cada `TenantDO`.

## Log encadeado

Toda escrita gera uma linha em `events` com `hash = sha256(prev|at|actor|type|entity_id|payload)`. `verifyLog` recalcula a cadeia. O `actor` diz quem fez: `api`, `admin`, `system`, `mini-id`, `mcp:<id>` (pessoa pelo MCP), `http:<id>` (pessoa pela API HTTP), `run:<id>`, `event:<tipo>`, `schedule`.

## Identidade e autoridade

- **Identidade:** token do mini-ID, verificado no Worker com as chaves públicas (JWKS), igual no `/mcp` e na API HTTP. Só passa token com `aud` e `client_id` das listas aceitas (`AUTH_AUDIENCE`, `AUTH_CLIENT_ID`).
- **Autoridade:** `lab_admins` (admin do Lab: tudo, em todos os tenants) e `memberships` (papel `admin` ou `member` em cada tenant), no D1. As regras ficam em `src/acesso/papeis.ts`.
- **Presença:** no primeiro uso de um tenant, a pessoa é criada nele com o mesmo id do mini-ID e ganha uma linha em `memberships` (sem papel, se ninguém deu).

| Papel | Workflows que vê | Execuções que vê | Escreve |
|---|---|---|---|
| Admin do Lab | todos, inclusive sistema | todas | tudo |
| Admin do tenant | `admins`, `members` e modelos `private` | todas, menos as de workflows `private` de outros | registro, eventos, workflows, visibilidade, convites; roda os de sistema pelo `register` e pelo `run_workflow` |
| Membro | `members` e os próprios `private` | as que ele iniciou | só os próprios workflows `private`; roda os que vê |

Workflow `private` só é rodado pelo dono. O token de app (`/t/<slug>`) vale como admin do tenant; o `ADMIN_TOKEN`, como admin do Lab. As mesmas regras valem no MCP e na API HTTP, e `GET /me` (ou a ferramenta `me`) diz a cada um o que o papel permite.
