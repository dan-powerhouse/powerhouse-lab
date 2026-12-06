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

## Fase 2a — Workflows como SKILLs

| Item | Estado |
|---|---|
| Todo workflow é uma SKILL no padrão Agent Skills (`SKILL.md` + `workflow.json`), conferida pelo parser oficial do Agents SDK | Já construído |
| Bucket R2 `powerhouse-lab-skills`: `system/`, `catalog/` e um lugar por tenant | Já construído |
| Catálogo no repositório (`skills/`), sincronizado no R2; o catálogo saiu do D1 | Já construído |
| Execução usa a versão atual da SKILL e registra a versão; SKILL quebrada não roda | Já construído |
| Workflows antigos adotados como SKILL na primeira execução | Já construído |
| Fonte única: o tenant aponta para sistema e catálogo sem copiar; tipo pela marca `lab-visibility`; workflow de usuário com dono pessoa ou agente | Já construído |
| Promoção de workflow privado para o tenant (`setVisibility`) | Já construído |
| Papéis no tenant (admin, membro) e filtro de visibilidade no MCP e no HTTP; promoção pelo MCP; convite escolhe o papel | A construir (próximo PR) |
| MCP `read_skill`, `save_workflow` com instruções; `GET /workflows/<ref>/skill` | Já construído |

## Fase 2b — Despachante e fila

| Item | Estado |
|---|---|
| Passo `ask` no executor sobre o padrão nativo de aprovação (`waitForEvent`/`waitForApproval`) | A construir |
| Módulo `despachante/`: tabela `tasks`, com as ações da tela da Queue: aprovar, recusar, escolher, assinar, preencher, delegar, adiar, pedir esclarecimento; prazo e `on_timeout` | A construir |
| Cadeiras: `object` com `data.tipo = "cadeira"` + relação `ocupa`; cadeira vazia → donos do tenant | A construir |
| Primeira resposta fecha a tarefa | A construir |
| Módulo `fila/`: fila geral e fila pessoal (pessoa ou agente, incluindo cadeiras ocupadas) | A construir |
| MCP: `my_queue`, `answer_task`, `pulse`, `request` (SKILL de sistema `pedido`); card de tarefa no Claude | A construir |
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
| Dynamic Workers (Worker Loader) | passo `code`: código de cada tenant isolado, com segredos injetados sem o código vê-los | depois da Fase 2b |
| Limite de concorrência por Workflow | proteger APIs externas chamadas por `http` | quando houver volume |
| Workers OAuth Provider v1 (servidor de recurso) | substituir a verificação de token feita à mão no `/mcp` | Fase 3 |
| K2 (fluxos de eventos duráveis) | log de eventos e comunicador | Fase 4 |
| Artifacts (armazenamento estilo Git, beta aberto) | histórico de versões das SKILLs e personalização de capacidades por tenant | a decidir |
| Dynamic Workflows com SKILL que traz `scripts/` | workflow do tenant em código, carregado na hora, com os passos duráveis do Workflows | depois da Fase 2b |
| `TenantDO` como `Agent` do Agents SDK | estado ao vivo na tela da Queue (WebSocket), agenda e ferramentas de skills prontas | Fase 3 |
| Clef (modelos de decisão no Workers AI) | escolher destinatário e responder tarefas simples com confiança medida | depois da Fase 2b |
| Code Mode | uma ferramenta de código no MCP; script bem-sucedido vira SKILL de usuário | a decidir |
| Flagship (feature flags) | ligar recursos por tenant | a decidir |
