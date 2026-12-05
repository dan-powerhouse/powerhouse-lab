# Arquitetura

## Visão geral

```
Claude / apps / Queue ──► Worker powerhouse-lab ──► TenantDO (1 por tenant, SQLite)
                              │                         │
                              │                         ├─► Workflows: powerhouse-lab-automation
                              │                         ├─► R2: powerhouse-lab-blobs
                              │                         └─► D1: directory (projeção)
                              └─► D1: powerhouse-lab-control
mini-ID (Supabase Auth) ──► tokens verificados no Worker pelas chaves públicas
```

O `TenantDO` de cada tenant é a fonte da verdade daquele tenant. O D1 guarda o que é global: tenants, catálogo, operadores, tokens, fila de comandos e uma projeção das entidades para busca.

## Separação de responsabilidades

| Responsabilidade | Onde | Estado |
|---|---|---|
| Registro de entidades | `src/registro/` | Já construído |
| Executor de workflows (Cloudflare Workflows) | `src/executor/` | Já construído |
| Espaços de workflows: sistema, capacidade, funcionamento do tenant, pessoal | `src/espacos/` | Já construído |
| Espaço de workflows de entidade (dono = agente ou pessoa) | `src/espacos/` | A construir (Fase 2) |
| MCP com leitura e escrita no registro e no executor | `src/acesso/mcp.ts` | Já construído |
| Despachante: envia uma tarefa a uma entidade (passo `ask`) | `src/despachante/` | A construir (Fase 2) |
| Fila geral, vista pela fila pessoal de cada pessoa ou agente | `src/fila/` | A construir (Fase 2) |
| API da Queue (`/q`) e frontend humano | `src/acesso/`, repo Queue | A construir (Fases 3 e 4) |
| Comunicador entre pessoas, agentes, máquinas, workflows e apps | `src/comunicador/` | A construir (Fase 4) |

## Módulos e dono de cada tabela

Regra: cada tabela tem um único módulo dono. Só o dono escreve nela. Outro módulo que precisa de algo chama o dono.

| Módulo | Tabelas (SQLite do tenant) | Arquivo de schema |
|---|---|---|
| `tenant/` | `meta`, `events` | `src/tenant/schema.sql` |
| `registro/` | `entities`, `relations` | `src/registro/schema.sql` |
| `espacos/` | `workflows` | `src/espacos/schema.sql` |
| `executor/` | `runs`, `waits` | `src/executor/schema.sql` |

| Módulo | Tabelas (D1 `powerhouse-lab-control`) | Arquivo |
|---|---|---|
| `shared/` (plano de controle) | `tenants`, `directory`, `system_workflows`, `capabilities`, `tenant_capabilities`, `v_tenant_overview` | `migrations/0001_control_plane.sql` |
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

## Execução de workflows

1. `startRun` grava a execução em `runs` e cria uma instância de `powerhouse-lab-automation` com o **mesmo id** da execução.
2. `AutomationWorkflow` carrega a definição e roda cada passo. Ações rodam em `step.do` com 3 tentativas e espera crescente. `sleep` e `wait_for_event` usam os passos nativos do Cloudflare Workflows.
3. `wait_for_event` grava a espera em `waits` e para. Um `emit` do mesmo tipo entrega o evento com `sendEvent` e a execução continua.
4. No fim, `finishRun` grava `done` ou `error` com a saída.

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
