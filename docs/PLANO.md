# Plano e tarefas

A lista única de tarefas do Powerhouse Lab. Inclui todo o backend de que o frontend da Queue precisa e as ferramentas da Queue no MCP. Essas ferramentas ficam no mesmo servidor `/mcp` do Lab.

- Cada fase termina com código em produção, testes e docs atualizadas.
- Fase nova só começa com aprovação.
- **(proposta)** marca um item tirado da tela Queue v2 que ainda não está no contrato aprovado ([CONTRATOS.md](CONTRATOS.md)). Ele precisa de aprovação antes de virar contrato.
- O Lab usa produtos nativos da Cloudflare: provisiona, configura e qualifica. Não reimplementa plataforma.

## Feito

**Fase 1 — Lab organizado**

- [x] Código separado por módulo, cada tabela com um dono
- [x] Testes no runtime Workers
- [x] CI: typecheck, tela e SKILLs geradas, testes, audit, dry-run, gitleaks
- [x] Docs: README, arquitetura, contratos, integração, deploy, desenvolvimento, operação, plano
- [x] Deploy automático pela `main` (Workers Builds), sem builds de preview
- [x] D1 órfão `registry-control` apagado

**Convite pelo Lab**

- [x] mini-ID só por convite: cadastro fechado; convite e bloqueio em `/admin` (repo do mini-ID)
- [x] Ferramenta `invite` no MCP: convite pelo mini-ID, pessoa no tenant, papel opcional

**Fase 2a — Workflows como SKILLs**

- [x] Todo workflow é uma SKILL no padrão Agent Skills (`SKILL.md` + `workflow.json`), conferida pelo parser oficial do Agents SDK
- [x] Fonte única: cada SKILL existe uma vez no R2 `powerhouse-lab-skills` (`system/`, `catalog/`, `tenants/<tenant>/`) e é lida na fonte na hora de rodar
- [x] Tipo pela marca `lab-visibility` (`lab`, `admins`, `members`, `private`); dono pessoa ou agente
- [x] O tenant aponta para sistema e catálogo sem copiar; editar uma capacidade cria a versão própria do tenant
- [x] Promoção de workflow privado para o tenant (`setVisibility`)
- [x] Execução registra a versão da SKILL; SKILL quebrada não roda
- [x] Catálogo fora do D1; produção migrada e limpa (tabelas `capabilities` e `system_workflows` apagadas)
- [x] MCP `read_skill` e `save_workflow` com `visibility`; `GET /workflows/<ref>/skill`

**Fase 2a·2 — Papéis no tenant e visibilidade**

- [x] `memberships` no D1: fonte única de quem está em qual tenant e com qual papel (`admin`, `member`); `lab_admins` para o admin do Lab
- [x] Filtro no MCP: sistema só para o admin do Lab; admin do tenant vê os modelos `private`, não as execuções; membro vê `members` e os próprios
- [x] Workflow `private` só roda pelo dono
- [x] `set_workflow_visibility` para promover; `invite` com papel no tenant

## Lab autodescritivo

Qualquer frontend se monta lendo o Lab, sem rota fixa no código.

- [x] Descoberta pública: `/.well-known/api-catalog` (RFC 9727), `/openapi.json` e `/docs` (OpenAPI 3.1 pelo chanfana), cartão MCP, índice de SKILLs com a SKILL pública do Lab, `/health`, cabeçalho `Link` na raiz
- [x] API HTTP em Hono + chanfana (sem roteador nem gerador de OpenAPI próprios); esquemas compartilhados com o MCP
- [x] Erros HTTP em Problem Details (RFC 9457) com o mesmo vocabulário de códigos do MCP
- [x] CORS por lista de origens; limite de uso nativo (Workers Rate Limiting)
- [x] `GET /me` (HTTP) e a ferramenta `me` (MCP), com o mesmo resultado: quem sou, tenants, papel, permissões, o que posso cadastrar e rodar, com os schemas dos formulários
- [x] `input` (JSON Schema) no `workflow.json`: o Lab confere a entrada antes de rodar e frontends desenham o formulário; `onboard-*`, `offboard-entity` e `aprovacao-de-cadastro` com schema
- [x] HTTP aceita token do mini-ID com as regras de `papeis.ts`; token de app vale como admin do tenant
- [x] Lista de clientes OAuth e audiências aceitos (`AUTH_CLIENT_ID`, `AUTH_AUDIENCE`)

## CI de proteção

- [x] Actions fixadas por SHA, permissões mínimas, `concurrency`
- [x] oxlint; tipos do ambiente gerados pelo `wrangler types` e conferidos; cobertura mínima nos testes
- [x] Contrato versionado (`docs/openapi.json`) e mudança que quebra a API barrada (oasdiff)
- [x] Testes de segurança sobre a lista de rotas
- [x] CodeQL, dependency review, Dependabot, `npm audit signatures`
- [x] Conferência da produção depois de cada merge
- [x] Proteção da `main` (ruleset), Dependabot alerts e security updates, branches apagadas depois do merge

## Antes do frontend da Queue

Ordem aprovada. Regra: produto pronto da Cloudflare ou do Supabase primeiro; código próprio só para o domínio.

- [x] A1. `/mcp` atrás do `OAuthResourceServer` (Workers OAuth Provider); o mini-ID continua emitindo os tokens
- [x] A2. Migrações do D1 aplicadas no deploy (`wrangler d1 migrations apply`); catálogo de SKILLs no bundle do Worker; saem o `ensureControlPlane`/`ensureCatalog`
- [x] A3. Cloudflare Queues no lugar de `admin_commands` + cron (comandos pelo painel → Queues → Send message)
- [x] A4. Lado simpático: eventos do mini-ID (Supabase) acordam o Lab por uma Queue, sem polling (`POST /hooks/mini-id` → `powerhouse-lab-sinais` → evento em cada tenant)
- [ ] A5. Cofre no Supabase: backup diário no Storage (S3), contatos no mini-ID, chave com menor privilégio
- [ ] B6. Code Mode no MCP: `search` + `execute` sobre a API do Lab num Dynamic Worker, com a capacidade de quem chama
- [ ] B7. SKILLs com código + Dynamic Workflows no lugar do interpretador de passos em JSON
- [ ] C8. Fase 2b nativa (abaixo): `waitForEvent`, índice da fila no SQLite do DO, Queues para avisos
- [ ] C9. Ferramentas da Queue no MCP (Code Mode) e o card da tarefa
- [ ] C10. Identidade de agente autônomo (conta do mini-ID ↔ agente; capacidade por tarefa)
- [ ] D11. Pedidos da Queue contra a API existente
- [ ] D12. Cliente OAuth "Queue" no mini-ID, em `AUTH_CLIENT_ID`

## Fase 2b — Despachante e fila

O motor da Queue. Contrato aprovado: [CONTRATOS.md §7](CONTRATOS.md#7-despachante-e-fila--a-construir-fase-2b).

- [ ] Passo `ask` sobre o padrão nativo de espera (`waitForEvent` / `waitForApproval`)
- [ ] Módulo `despachante/`, tabela `tasks`. Cada tarefa guarda:
  - tipo, título, pergunta, ações e prioridade;
  - prazo e contexto;
  - origem (entidade, execução ou conversa);
  - destinatário;
  - estado, cadeia de delegação e versão
- [ ] Ações: aprovar, recusar, escolher, assinar, preencher (texto ou formulário), delegar, adiar e pedir esclarecimento. Cada resposta é idempotente pela chave enviada
- [ ] Transições de estado conferidas no servidor (nova, vista, em andamento, esperando, delegada, adiada, concluída, recusada, expirada, cancelada) **(proposta, da tela v2)**
- [ ] Prazo com `on_timeout`: `fail`, `default` ou `escalate`
- [ ] Cadeiras: `object` com `data.tipo = "cadeira"` e relação `ocupa`. Cadeira vazia manda a tarefa para os donos do tenant
- [ ] Mais de um destinatário: a primeira resposta fecha a tarefa
- [ ] Módulo `fila/`: fila geral; fila pessoal (pessoa ou agente, com as cadeiras que ocupa); visão de admin da fila, conforme o papel
- [ ] Pedido sem workflow (pessoa ou agente pede algo a alguém): SKILL de sistema `pedido`
- [ ] Eventos `task.*` no log encadeado
- [ ] `aprovacao-de-cadastro` passa a usar `ask`
- [ ] Fechar o vocabulário da tarefa com a tela v2 (tipos, ações, prioridades, estados) **(proposta)**

## Ferramentas da Queue no MCP do Lab

A frente do LLM: a pessoa num chat de IA e os agentes autônomos usam a fila por aqui. Mesmo servidor `/mcp`, mesmo login e mesmo filtro por papel. Equivalência com a Queue v2:

- [ ] `my_queue`: minha fila (`queue.list_my_cards`)
- [ ] `answer_task`: responder com qualquer ação, inclusive delegar, adiar e pedir esclarecimento (`queue.respond_to_card`, `queue.request_clarification`)
- [ ] `request`: pedir algo a uma entidade ou cadeira (`queue.create_card`)
- [ ] `pulse`: o que mudou desde a última olhada
- [ ] `get_task`: uma tarefa com contexto e histórico (`queue.get_card`) **(proposta)**
- [ ] `accept_task`: assumir uma tarefa (`queue.accept_card`) **(proposta)**
- [x] `get_entity` já cobre o perfil de entidade (`queue.get_entity_profile`)
- [ ] Card de tarefa no Claude (MCP Apps), respondível dentro do card
- [ ] Agente autônomo: identidade durável, permissão temporária
  - [ ] Identidade: conta própria no mini-ID ligada à entidade `agent` do tenant, com o mesmo UUID (hoje toda conta vira `person`). O dono faz o primeiro login uma vez; o agente segue com refresh token (o OAuth 2.1 do mini-ID só tem código de autorização e refresh)
  - [ ] Permissão de base: o papel do agente em `memberships`, que o Lab corta na hora (o mini-ID não tem revogação por admin)
  - [ ] Permissão por tarefa: o trabalho de um cartão roda num Dynamic Worker com uma capacidade presa a agente + tenant + tarefa, que deixa de valer quando a tarefa fecha; rede bloqueada ou por gateway que injeta credenciais
  - [x] `/mcp` e a API HTTP aceitam uma lista de clientes OAuth (`AUTH_CLIENT_ID`)
  - [ ] O hook de access token do mini-ID marca o token do agente
- [ ] Testes e docs

## Fase 3 — API da Queue e membros

O backend que o frontend da Queue chama; nada de servidor próprio na Queue. Boa parte já existe na API HTTP genérica (`/me`, `/t/{tenant}/...`), que qualquer frontend usa.

- [ ] Decidir os pedidos da Queue (`docs/PEDIDOS-AO-LAB.md` no repo da Queue) contra a API que já existe. Proposta: não criar um `/q` separado; a Queue usa `/me`, `/t/{tenant}/...` e as rotas de tarefas da Fase 2b **(proposta)**

- [ ] Cliente OAuth "Queue" no mini-ID, com `audience` própria. Passkey, link mágico e sessões ficam no mini-ID
- [x] Na Queue, cada pessoa entra com o papel que tem em `memberships` (o mesmo do MCP): a API HTTP já aceita o token do mini-ID
- [x] Quem sou: pessoa, tenants em que está e papel em cada um (`GET /me`)
- [ ] Fila pessoal e, para admin, fila do tenant
- [ ] Tarefa: ver (marca como vista), assumir, criar e responder
- [x] Contatos: entidades do tenant e perfil (`/t/{tenant}/entities`)
- [ ] Cadastrar e mudar o ciclo de vida de uma entidade pelos workflows de sistema (`onboard-*`, `offboard-entity`)
- [x] Workflows visíveis pelo papel: executar e acompanhar a execução (`/t/{tenant}/workflows`, `/runs`)
- [ ] Cancelar uma execução (encerra a instância do Workflows) **(proposta)**
- [x] Auditoria: log do tenant e verificação da cadeia (`/t/{tenant}/log`, para admin)
- [ ] Configurações: mostrar a conexão MCP do Lab e as ferramentas disponíveis **(proposta)**
- [ ] Tela ao vivo: `TenantDO` como `Agent` do Agents SDK, com WebSocket **(proposta)**
- [ ] Aviso de tarefa nova fora da tela, por e-mail com Cloudflare Email Service **(proposta)**
- [x] CORS só para o domínio da Queue (`CORS_ORIGINS`)
- [ ] Restaurar um tenant a partir de um snapshot **(proposta)**
- [ ] Testes e docs

## Fase 4 — Comunicador e Queue

**Backend (este repo)**

- [ ] Módulo `comunicador/` com conversas: direta, grupo, com agente, terminal de workflow, com máquina e com app
- [ ] Mensagens: texto, arquivo (R2 `powerhouse-lab-blobs`), comando, evento e sistema; editar; arquivar a conversa
- [ ] Ligar agente, workflow, máquina ou app a uma conversa: a mensagem vira evento ou execução
- [ ] API `/q/...` das conversas
- [ ] Transformar texto livre em pedido ou tarefa (Workers AI / Clef) **(proposta)**
- [ ] Fluxo de eventos durável com K2 **(proposta)**

**Frontend (repo próprio da Queue)**

- [ ] Criar o repo a partir da tela Queue v2 mobile, só com o frontend. Saem o servidor próprio da v2 (login, banco, executor, MCP) e o modo demo; tudo passa a chamar `/q/...`
- [ ] Deploy na Cloudflare com domínio próprio

## Produtos Cloudflare candidatos

Propostas. Nenhuma entra sem aprovação.

| Produto | Uso no Lab | Fase |
|---|---|---|
| Dynamic Workers (Worker Loader) | passo `code` e trabalho de agentes: código isolado, capacidade presa a agente + tenant + tarefa, segredos injetados sem o código vê-los | depois da Fase 2b |
| Limite de concorrência por Workflow | proteger APIs externas chamadas por `http` | quando houver volume |
| K2 (fluxos de eventos duráveis) | log de eventos e comunicador | Fase 4 |
| Artifacts (armazenamento estilo Git, beta aberto) | histórico de versões das SKILLs do tenant | a decidir |
| Dynamic Workflows com SKILL que traz `scripts/` | workflow do tenant em código, carregado na hora, com os passos duráveis do Workflows | depois da Fase 2b |
| `TenantDO` como `Agent` do Agents SDK | estado ao vivo na tela da Queue (WebSocket), agenda e ferramentas de skills prontas | Fase 3 |
| Clef (modelos de decisão no Workers AI) | escolher destinatário e responder tarefas simples com confiança medida | depois da Fase 2b |
| Code Mode | uma ferramenta de código no MCP; script bem-sucedido vira SKILL de usuário | a decidir |
| Flagship (feature flags) | ligar recursos por tenant | a decidir |
| Email Service | aviso de tarefa nova por e-mail | Fase 3 |
