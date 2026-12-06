# Arquitetura

## Visão geral

```
Claude / apps / Queue ──► Worker powerhouse-lab ──► TenantDO (1 por tenant, SQLite)
                              │                         │
                              │                         ├─► Workflows: powerhouse-lab-automation
                              │                         ├─► R2: powerhouse-lab-blobs
                              │                         ├─► R2: powerhouse-lab-skills (SKILLs)
                              │                         └─► D1: directory (projeção)
                              └─► D1: powerhouse-lab-control
mini-ID (Supabase Auth) ──► tokens verificados no Worker pelas chaves públicas
```

O `TenantDO` de cada tenant é a fonte da verdade daquele tenant. O D1 guarda o que é global: tenants, capacidades concedidas, operadores, tokens, fila de comandos e uma projeção das entidades para busca. Os workflows, de todos os espaços, são SKILLs no R2 `powerhouse-lab-skills`.

## Separação de responsabilidades

| Responsabilidade | Onde | Estado |
|---|---|---|
| Registro de entidades | `src/registro/` | Já construído |
| Executor de workflows (Cloudflare Workflows) | `src/executor/` | Já construído |
| Workflows como SKILLs (padrão Agent Skills), lidos pelo motor, pelo MCP e por agentes | `src/espacos/skills.ts` | Já construído |
| Espaços de workflows: sistema, tenant (funcionamento e capacidades) e usuário (dono pessoa ou agente) | `src/espacos/` | Já construído |
| MCP com leitura e escrita no registro e no executor | `src/acesso/mcp.ts` | Já construído |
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
| `acesso/` | `api_tokens`, `admin_commands` | `migrations/0001_control_plane.sql` |
| `acesso/` | `operators` | `migrations/0002_operators.sql` |
| `acesso/` | `identities`, `identity_tenants`, `v_identities` | `migrations/0003_identities.sql` |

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
| Agentes do Agents SDK | o bucket como fonte de skills (`r2(env.SKILLS, { prefix })`), com `activate_skill` |

Espaços no R2 `powerhouse-lab-skills`:

| Espaço | Caminho | Quem escreve |
|---|---|---|
| Sistema | `system/<nome>/` | Só o Lab: vem de `skills/system/` no repositório |
| Catálogo de capacidades | `catalog/<nome>/` | Só o Lab: vem de `skills/catalog/` no repositório |
| Tenant | `tenants/<tenant>/<nome>/` | O tenant: funcionamento (`operation`) e cópias das capacidades concedidas, que ele pode personalizar |
| Usuário | `users/<tenant>/<dono>/<nome>/` | Workflows `personal`; o dono é uma pessoa ou um agente |

- **Catálogo declarativo:** a primeira chamada de cada isolate deixa `system/` e `catalog/` iguais ao repositório (`src/espacos/catalogo.ts`).
- **Instalação no tenant:** a tabela `workflows` guarda qual SKILL, a versão (hash dos dois arquivos), o gatilho e se está ligada. Sistema fica referenciado; capacidade vira cópia no espaço do tenant.
- **Conferência:** todo `SKILL.md` passa pelo parser oficial (`agents/skills`); aviso do padrão é erro. Os passos passam pela mesma validação de sempre.

## Execução de workflows

1. `startRun` lê a SKILL no R2. Se a versão mudou desde a instalação, a instalação acompanha (passos e gatilho). SKILL quebrada ou ausente: a execução não começa.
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

## Log encadeado

Toda escrita gera uma linha em `events` com `hash = sha256(prev|at|actor|type|entity_id|payload)`. `verifyLog` recalcula a cadeia. O `actor` diz quem fez: `api`, `admin`, `system`, `mini-id`, `mcp:<id>`, `run:<id>`, `event:<tipo>`, `schedule`.

## Identidade e autoridade

- **Identidade:** token do mini-ID, verificado no Worker com as chaves públicas (JWKS). Só passa token com `aud` = endereço do `/mcp` e `client_id` do cliente do Lab.
- **Autoridade:** tabela `operators` no D1 (`owner`, `editor`, `viewer`, lista de tenants).
- **Presença:** no primeiro uso de um tenant, a pessoa é criada nele com o mesmo id do mini-ID.
- **Membro do tenant sem ser operador:** A construir (Fase 3).
