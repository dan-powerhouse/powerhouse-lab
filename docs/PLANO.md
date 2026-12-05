# Plano

Cada fase termina com código em produção, testes e docs atualizadas. Fase nova só começa com aprovação.

## Fase 1 — Lab organizado

| Item | Estado |
|---|---|
| Código separado por módulo, cada tabela com um dono, mesmo comportamento | Já construído |
| Testes no runtime Workers (registro, espaços, motor, HTTP, MCP) | Já construído |
| CI: typecheck, tela gerada, testes, audit, dry-run, gitleaks | Já construído |
| Docs sem história: README, arquitetura, contratos, integração, deploy, desenvolvimento, operação, plano | Já construído |
| Deploy e conferência em produção | Já construído |
| Apagar o D1 órfão `registry-control` | Já construído |

## Convite pelo Lab

| Item | Estado |
|---|---|
| mini-ID só por convite (cadastro fechado, convite e bloqueio em `/admin`) | Já construído (repo do mini-ID) |
| Ferramenta `invite` no MCP: convite pelo mini-ID, pessoa no tenant, acesso de operador opcional | Já construído |

## Fase 2 — Despachante e fila

| Item | Estado |
|---|---|
| Passo `ask` no executor: cria tarefa e espera resposta com `waitForEvent` | A construir |
| Módulo `despachante/`: tabela `tasks`, tipos approve/choose/sign/text/form/work, prazo e `on_timeout` | A construir |
| Cadeiras: `object` com `data.tipo = "cadeira"` + relação `ocupa`; cadeira vazia → donos do tenant | A construir |
| Primeira resposta fecha a tarefa | A construir |
| Módulo `fila/`: fila geral e fila pessoal (pessoa ou agente, incluindo cadeiras ocupadas) | A construir |
| Espaço de workflows de entidade (dono = agente ou pessoa) | A construir |
| MCP: `my_queue`, `answer_task`, `pulse`, `request`; card de tarefa no Claude | A construir |
| `aprovacao-de-cadastro` passa a usar `ask` | A construir |

## Fase 3 — API da Queue e membros

| Item | Estado |
|---|---|
| API `/q/...` para o frontend | A construir |
| Membro do tenant (usa a Queue sem ser operador do MCP) | A construir |
| Cliente OAuth "Queue" no mini-ID | A construir |

## Fase 4 — Queue (frontend) e comunicador

| Item | Estado |
|---|---|
| Repo da Queue: só frontend, fila pessoal em cartões | A construir |
| Comunicador: conversas entre pessoas, agentes, máquinas, workflows e apps | A construir |

## Produtos Cloudflare candidatos

Propostas. Nenhuma entra sem aprovação.

| Produto | Uso no Lab | Fase |
|---|---|---|
| Dynamic Workers (Worker Loader) + Dynamic Workflows | passo `code`: código de cada tenant isolado, com segredos injetados sem o código vê-los | depois da Fase 2 |
| Limite de concorrência por Workflow | proteger APIs externas chamadas por `http` | quando houver volume |
| Workers OAuth Provider v1 (servidor de recurso) | substituir a verificação de token feita à mão no `/mcp` | Fase 3 |
| K2 (fluxos de eventos duráveis) | log de eventos e comunicador | Fase 4 |
| Artifacts (armazenamento estilo Git) | versionar definições de workflow e capacidades | a decidir |
| Flagship (feature flags) | ligar recursos por tenant | a decidir |
