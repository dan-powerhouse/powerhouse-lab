# Integração

O Lab tem duas frentes sobre o mesmo backend, com a mesma identidade (mini-ID) e os mesmos papéis (`memberships`):

- **MCP:** a frente para LLMs. Num chat de IA, a pessoa diz o que quer e o LLM traduz em ação no Lab. Agentes autônomos usam o mesmo MCP com a própria identidade e recebem tarefas da fila. As capacidades do tenant aparecem como SKILLs (`read_skill`).
- **Queue:** a frente para pessoas, no celular. Só frontend; chama a API `/q` do Lab.

Ferramentas da Queue no MCP e API `/q` são duas portas para a mesma fila e as mesmas regras.

## Descoberta — Já construído

Qualquer frontend, app ou agente se acha no Lab sem nada fixo no código:

1. `GET https://lab.danpowerhouse.com/.well-known/api-catalog` (RFC 9727) lista as APIs: HTTP e MCP.
2. `GET /openapi.json` dá todas as rotas HTTP, com os formatos de entrada e os erros. É gerado do código.
3. `GET /.well-known/mcp/server-card.json` descreve o servidor MCP e o login.
4. `GET /.well-known/agent-skills/index.json` lista a SKILL pública que ensina um agente a usar o Lab.

Detalhes e regras (erros, CORS, limite de uso): [CONTRATOS.md §4](CONTRATOS.md#4-api-http--já-construído).

## mini-ID (login) — Já construído

O Lab é um servidor de recurso do mini-ID: o mini-ID (Supabase) emite os tokens, o Lab só os confere, com as chaves públicas, sem chamar o Supabase em cada pedido. No `/mcp`, a porta é o `OAuthResourceServer` do [Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider): publica os metadados RFC 9728, responde o 401 com o desafio Bearer e confere audiência e validade; o validador dele é a conferência abaixo.

| Configuração (`wrangler.jsonc` → `vars`) | Valor |
|---|---|
| `MCP_RESOURCE_URL` | `https://lab.danpowerhouse.com/mcp` |
| `AUTH_ISSUER` | `https://yhxvckavuwghgzbqrcxm.supabase.co/auth/v1` |
| `AUTH_AUDIENCE` | `https://lab.danpowerhouse.com/mcp` (lista separada por vírgula, se houver mais de uma) |
| `AUTH_CLIENT_ID` | Client IDs aceitos, separados por vírgula. Hoje: o cliente "Powerhouse Lab · Claude" (vem do deploy do mini-ID). A Queue e os agentes entram aqui |
| `AUTH_JWKS_URL` | Só em teste. Em produção: `<AUTH_ISSUER>/.well-known/jwks.json` |

O token passa se: assinatura bate com o JWKS (ES256, RS256 ou EdDSA), `iss` e `aud` batem, `role = authenticated`, não é anônimo, `client_id` está em `AUTH_CLIENT_ID`, tem `session_id` e `sub`. A mesma conferência vale no `/mcp` e na API HTTP; no `/mcp`, a `aud` precisa ser o próprio `/mcp`.

**Convites — Já construído.** O mini-ID só aceita contas por convite. A ferramenta `invite` do MCP pede o convite em `POST <MINI_ID_URL>/api/invite` com o segredo `LAB_INVITE_TOKEN`, igual no Worker `mini-identity`. O mini-ID responde com o id da conta, que vira o id da pessoa no tenant.

O cliente e a `audience` são criados pelo repo do mini-ID (`ops/deploy/config/oauth-clients.json`). Mudou a URL do MCP: mude lá e aqui juntos.

**Sinais do mini-ID — Já construído.** O mini-ID acorda o Lab quando algo acontece com uma identidade: conta criada, mudada ou apagada; sessão aberta, renovada ou encerrada. Os gatilhos ficam no banco do mini-ID (migração `lab_eventos` no repo do mini-ID) e mandam só ids para `POST /hooks/mini-id`. O Lab põe na Queue `powerhouse-lab-sinais`, e cada tenant da pessoa recebe o evento. O secret é o mesmo nos dois lados: `MINI_ID_HOOK_SECRET` no Worker e `lab_hook_secret` no Vault do Supabase. Formato: [CONTRATOS.md §7](CONTRATOS.md#7-sinais-do-mini-id--já-construído).

## Conector no Claude — Já construído

Configurações → Conectores → Adicionar conector personalizado:

| Campo | Valor |
|---|---|
| URL | `https://lab.danpowerhouse.com/mcp` |
| OAuth Client ID (avançado) | o mesmo `AUTH_CLIENT_ID` |

Depois do primeiro login, a pessoa aparece em `v_identities`. Para usar as ferramentas, ela precisa de um papel num tenant (convite com `invite`) ou ser admin do Lab (ver [OPERACAO.md](OPERACAO.md#acessos)).

## Apps e frontends pela API HTTP — Já construído

Duas formas de entrar:

- **Pessoa (frontend):** o token do mini-ID da pessoa em `Authorization: Bearer`. Cada rota respeita o papel dela no tenant. Toda escrita vai para o log com `actor = http:<id>`. O cliente OAuth do frontend precisa estar em `AUTH_CLIENT_ID` e o domínio em `CORS_ORIGINS`.
- **App (servidor):** um token do tenant (comando `issue_token`, ver [OPERACAO.md](OPERACAO.md)). Vale só para aquele tenant, como admin do tenant. Toda escrita vai para o log com `actor = api`.

Um frontend se monta assim: `GET /me` (tenants, papel, permissões, cadastros e workflows com o schema dos formulários), depois as rotas de `/openapi.json`. Rotas e formatos: [CONTRATOS.md §4](CONTRATOS.md#4-api-http--já-construído).

## Cards no Claude e no ChatGPT (MCP Apps) — Já construído

As ferramentas `lab_overview`, `get_entity`, `register`, `update_entity`, `run_workflow` devolvem um card. A tela é única (`ui/app.ts`, `ui/style.css`), sem nada externo, servida como `ui://powerhouse-lab/card-<versão>.html`. Só usa o núcleo comum do padrão MCP Apps: não define `ui.domain` nem usa `window.openai`.

| Card | Ferramentas | Conteúdo |
|---|---|---|
| Lab | `lab_overview` | tenant, contagem por tipo, aprovações pendentes, últimas execuções |
| Entidade | `get_entity`, `register`, `update_entity` | campos por tipo, relações como atalhos |
| Execução | `run_workflow`, `register` em espera | passos ao vivo, botão Aprovar |

Assinatura do card: raio + **POWERHOUSE LAB** em vetor (`ui/brand/powerhouse-lab.svg`, gerado por `ui/brand/wordmark.py`), preto `#000000` no claro e `#F2F2F2` no escuro.

## Ferramentas da Queue no MCP — A construir (Fase 2b)

No mesmo `/mcp`, com o mesmo login e o mesmo filtro por papel: `my_queue`, `answer_task`, `request`, `pulse` ([CONTRATOS.md §7](CONTRATOS.md#7-despachante-e-fila--a-construir-fase-2b)). Um agente autônomo entra com uma conta do mini-ID e vê a fila dele como a pessoa vê na Queue. O desenho do agente autônomo (identidade durável no mini-ID, permissão de base em `memberships` e permissão por tarefa num Dynamic Worker) está no [PLANO.md](PLANO.md#ferramentas-da-queue-no-mcp-do-lab). Hoje toda conta do mini-ID vira uma pessoa no tenant, e o `/mcp` só aceita o cliente OAuth do Claude.

## Queue (frontend humano) — A construir (Fases 3 e 4)

| Item | Como vai ser |
|---|---|
| Repositório | Próprio, só frontend (pronto localmente, ainda não publicado no GitHub) |
| Lógica | Toda no Lab (despachante, fila, comunicador); a Queue só chama a API |
| API | `/q/...` no Lab ([CONTRATOS.md §8](CONTRATOS.md#8-api-da-queue-e-membros--a-construir-fase-3)) |
| Login | Cliente OAuth "Queue" no mini-ID |
| Formato | Fila pessoal em cartões: aceitar, recusar, responder; base: tela Queue v2 mobile |
| Tarefas | [PLANO.md](PLANO.md#fase-3--api-da-queue-e-membros) |
| Pedidos da tela | `docs/PEDIDOS-AO-LAB.md` no repo da Queue: caminhos e formatos propostos para `/q`, a decidir antes de construir |

## Novo tipo de passo — Já construído (mecanismo)

1. Acrescente o nome em `ACTIONS` e o handler em `ACTION_HANDLERS` (`src/executor/passos.ts`).
2. O handler recebe `{env, tenant, tenantId, actor}` e os argumentos já renderizados; o retorno vira `{{steps.<id>}}`.
3. Escreva o teste e documente em [CONTRATOS.md §2](CONTRATOS.md#2-workflows-passos-e-skill--já-construído).
