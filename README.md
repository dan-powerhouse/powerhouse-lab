# Powerhouse Lab

Registry multitenant e motor de execução de processos na Cloudflare. Guarda **Pessoas, Agentes, Máquinas, Objetos, Apps e Workflows**, executa workflows com o Cloudflare Workflows e expõe tudo por MCP e HTTP.

- Endereço: `https://lab.danpowerhouse.com` (MCP em `/mcp`)
- Login: mini-ID (`https://id.danpowerhouse.com`, repo `dan-powerhouse/mini-iD`)
- Descoberta: `https://lab.danpowerhouse.com/.well-known/api-catalog` e `/openapi.json` (o contrato HTTP, gerado do código)

O Lab tem duas frentes sobre o mesmo backend, com a mesma identidade do mini-ID e os mesmos papéis:

| Frente | Para quem | O que faz |
|---|---|---|
| **MCP** (`/mcp`) | LLMs | A pessoa fala num chat de IA e o LLM traduz a intenção em ação no Lab. Agentes autônomos agem com a própria identidade e recebem tarefas da fila. As capacidades da empresa chegam como SKILLs |
| **Queue** | pessoas | Fila em cartões, conversas e contatos no celular (repo próprio, só frontend). Usa a API `/q` do Lab (a construir) |

As ferramentas da Queue no MCP e a API `/q` mostram a mesma fila, com as mesmas regras: o que a pessoa faz na Queue, o LLM faz pelo MCP.

## Peças

| Peça | Produto Cloudflare | Estado |
|---|---|---|
| Worker `powerhouse-lab` | Workers (domínio `lab.danpowerhouse.com`) | Já construído |
| `TenantDO`: um banco por tenant | Durable Object com SQLite | Já construído |
| `powerhouse-lab-control`: tenants, diretório, capacidades concedidas, admins do Lab, papéis nos tenants | D1 | Já construído |
| `powerhouse-lab-blobs`: arquivos, snapshots, saídas | R2 | Já construído |
| `powerhouse-lab-skills`: todos os workflows como SKILLs (padrão Agent Skills) | R2 | Já construído |
| `powerhouse-lab-automation`: motor de workflows | Workflows | Já construído |
| `powerhouse-lab-provision-tenant`: cria tenant | Workflows | Já construído |
| Comandos do admin pela fila (painel → Queues → Send message) | Cloudflare Queues (com DLQ) | Já construído |
| Limite de uso por token ou IP | Workers Rate Limiting | Já construído |

## Módulos do código

| Pasta | Responsabilidade | Tabelas que possui | Estado |
|---|---|---|---|
| `src/index.ts` | Entrada do Worker: só roteamento | — | Já construído |
| `src/acesso/` | MCP, autenticação mini-ID, papéis, admin, API HTTP | D1: `lab_admins`, `identities`, `memberships`, `api_tokens`; Queue `powerhouse-lab-admin` | Já construído |
| `src/registro/` | Entidades e relações | `entities`, `relations` | Já construído |
| `src/espacos/` | Workflows como SKILLs, cada uma num lugar só (sistema, catálogo, tenant), com marcas de visibilidade | `workflows` (instalação); R2 `powerhouse-lab-skills` | Já construído |
| `src/executor/` | Motor, tipos de passo, execuções, gatilhos e agenda | `runs`, `waits` | Já construído |
| `src/tenant/` | `TenantDO`: hospeda os módulos, log encadeado | `meta`, `events` | Já construído |
| `src/shared/` | Ambiente, erros, ids, plano de controle | D1: `tenants`, `directory`, `tenant_capabilities` | Já construído |
| `skills/` | Catálogo do Lab: SKILLs de sistema (`system/`) e capacidades (`catalog/`) | — | Já construído |
| `src/despachante/` | Entrega tarefas a entidades (passo `ask`) | `tasks` | A construir (Fase 2b) |
| `src/fila/` | Fila geral e fila pessoal | `tasks` (leitura), respostas | A construir (Fase 2b) |
| `src/comunicador/` | Conversas entre pessoas, agentes, máquinas, workflows e apps | a definir | A construir (Fase 4) |

## Documentação

| Documento | Conteúdo |
|---|---|
| [docs/ARQUITETURA.md](docs/ARQUITETURA.md) | Componentes, módulos, fluxos, separação de responsabilidades |
| [docs/CONTRATOS.md](docs/CONTRATOS.md) | RPC do TenantDO, formato de workflow, eventos, HTTP, MCP, comandos admin |
| [docs/INTEGRACAO.md](docs/INTEGRACAO.md) | mini-ID, conector no Claude, apps pela API, Queue |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Deploy, recursos, segredos, rollback |
| [docs/DESENVOLVIMENTO.md](docs/DESENVOLVIMENTO.md) | Rodar, testar, regras de código, tela dos cards |
| [docs/OPERACAO.md](docs/OPERACAO.md) | Administrar pelo console do D1, acessos, backup, verificação |
| [docs/PLANO.md](docs/PLANO.md) | Lista de tarefas do Lab: o que está pronto e o que falta, incluindo o backend e as ferramentas MCP da Queue |

## Comandos

```bash
npm ci            # instala
npm run check     # typecheck (Worker, tela, testes)
npm test          # testes no runtime Workers
npm run build:ui  # regenera a tela dos cards
npm run dev       # roda local
```

O deploy é automático a cada push na `main` (Workers Builds). Ver [docs/DEPLOY.md](docs/DEPLOY.md).
