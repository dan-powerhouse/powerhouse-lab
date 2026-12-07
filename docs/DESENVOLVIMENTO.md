# Desenvolvimento

> **Regra de base: não escrever infraestrutura.** Antes de qualquer código que não seja do domínio (roteador, fila, agendador, validador, migração, cache, autenticação, motor de execução), procure o produto pronto: Cloudflare primeiro (Workers, Workflows, Queues, Durable Objects, D1, R2, Rate Limiting, Dynamic Workers, Agents SDK, Code Mode), depois bibliotecas padrão do ecossistema (Hono, chanfana, Zod). Código nosso é só o domínio: registro, papéis, SKILLs, log encadeado e as regras de cada tenant. Todo PR diz qual produto pronto foi considerado.

## Requisitos

Node 22. Tudo roda local: os testes e o `wrangler dev` simulam D1, R2, Durable Objects e Workflows.

## Comandos

| Comando | Faz |
|---|---|
| `npm ci` | instala exatamente o `package-lock.json` |
| `npm run check` | typecheck do Worker (`tsconfig.json`), da tela (`ui/tsconfig.json`) e dos testes (`test/tsconfig.json`) |
| `npm test` | testes com `@cloudflare/vitest-plugin`, dentro do runtime Workers |
| `npm run test:coverage` | os mesmos, com cobertura mínima (falha se cair; limites em `vitest.config.ts`) |
| `npm run lint` | oxlint, sem aceitar aviso |
| `npm run types` · `npm run check:types` | gera · confere `worker-configuration.d.ts` (tipos do ambiente, a partir do `wrangler.jsonc`) |
| `npm run openapi` · `npm run check:openapi` | gera · confere `docs/openapi.json` (sobe o Worker local com o Wrangler e lê `/openapi.json`) |
| `npm run build:ui` | gera `src/ui/view.gen.ts` a partir de `ui/` |
| `npm run check:ui` | gera e falha se `src/ui/view.gen.ts` não estiver commitado igual |
| `npm run build:skills` | gera `src/espacos/catalogo.gen.ts` a partir de `skills/` e formata cada `workflow.json` |
| `npm run check:skills` | o mesmo, e falha se algo mudou sem commit |
| `npm run dev` | Worker local |
| `npx wrangler deploy --dry-run --outdir .cf-dry-run` | monta o bundle sem publicar |

## Estrutura

```
src/
  index.ts            entrada: só roteamento
  acesso/             api.ts (app Hono + chanfana), endpoint.ts (declarar uma rota), esquemas.ts, http.ts, admin.ts, descoberta.ts,
                      mcp.ts, auth.ts, papeis.ts, convites.ts
  registro/           registro.ts, tipos.ts, schema.sql
  espacos/            espacos.ts, skills.ts, catalogo.ts, validacao.ts, tipos.ts, schema.sql
                      catalogo.gen.ts (gerado: o catálogo que entra no Worker)
  executor/           automacao.ts, provisionamento.ts, passos.ts, execucoes.ts, gatilhos.ts, schema.sql
  tenant/             tenant-do.ts, core.ts, schema.sql
  shared/             util.ts, erros.ts (vocabulário de erros do MCP e do HTTP)
  ui/view.gen.ts      gerado (não editar)
skills/               catálogo do Lab: system/ e catalog/, uma pasta por SKILL; build.mjs gera o catálogo;
                      publicas/: a SKILL pública do Lab (servida em /.well-known/agent-skills/)
ui/                   código da tela dos cards
scripts/              openapi.mjs (gera docs/openapi.json)
worker-configuration.d.ts  gerado por `wrangler types` (não editar); segredos em src/shared/segredos.d.ts
migrations/           schema do D1 (aplicado pelo Worker)
test/                 testes
docs/                 esta documentação
```

## Regras

- **Um dono por tabela.** Só o módulo dono escreve na tabela. Ver [ARQUITETURA.md](ARQUITETURA.md#módulos-e-dono-de-cada-tabela).
- **TenantDO fino.** Método RPC novo = uma linha que chama o módulo. A lógica fica no módulo.
- **Dependência entre módulos** passa pelo construtor (ganchos ligados no `TenantDO`), nunca por import circular de instância.
- **Vocabulário no módulo dono:** `KINDS`/`STATUSES` em `registro/tipos.ts`, `VISIBILITIES` e `TRIGGERS` em `espacos/tipos.ts`, `ACTIONS` em `executor/passos.ts`, `COMMANDS` em `acesso/admin.ts`.
- **Papéis:** quem vê e faz o quê fica só em `acesso/papeis.ts`.
- **Rota HTTP nova** entra numa das listas de `http.ts`, `admin.ts` ou `descoberta.ts`, com o esquema de entrada em `acesso/esquemas.ts`. O `api.ts` registra no Hono pelo chanfana, que valida e documenta.
- **Erro novo** entra em `shared/erros.ts`: o código vale no MCP e no HTTP.
- **Erros** com `HttpError(status, mensagem)`; a mensagem é para pessoas, em português.
- **Toda escrita** passa por `core.log(...)` com o `actor` certo.
- **Schema** só com `CREATE ... IF NOT EXISTS`. Mudança em tabela existente = migração explícita + teste.
- **Sem segredos** no código ou nos testes.

## Testes

| Arquivo | Cobre |
|---|---|
| `test/unit.test.ts` | variáveis dos passos, utilitários, vocabulários, registro de passos, superfície RPC |
| `test/registro.test.ts` | registro, identidades do mini-ID, log, snapshot, workflows, motor (passos, espera, eventos, falha) |
| `test/http.test.ts` | rotas, tokens, validação, Problem Details, provisionamento completo, comandos admin, fila do admin (Queues) |
| `test/eu.test.ts` | `GET /me` e a ferramenta `me` (o mesmo resultado), HTTP com token do mini-ID por papel, schema da entrada dos workflows |
| `test/seguranca.test.ts` | lê a lista de rotas: toda rota fechada recusa sem login; toda escrita no tenant pede admin (ou está liberada de propósito); membro recebe 403 antes de qualquer efeito |
| `test/descoberta.test.ts` | raiz e `Link`, health, catálogo de APIs, OpenAPI cobrindo toda rota, cartão MCP, índice de SKILLs com digest, CORS, limite de uso, 405 |
| `test/mcp.test.ts` | metadados, autenticação, papéis (admin do Lab, admin e membro do tenant), todas as ferramentas |
| `test/skills.test.ts` | padrão Agent Skills, catálogo no bundle lido pelo Agents SDK, fonte única, marcas, versão por execução, SKILL quebrada, capacidades (referência e versão própria), promoção |

`test/src.ts` é o único lugar onde os testes importam código interno. `test/helpers.ts` cria tenants, assina tokens de teste e fala MCP 2026-07-28.

Os testes usam um JWKS falso (`AUTH_JWKS_URL` em `vitest.config.ts`) e um `ADMIN_TOKEN` de teste. Nenhum teste fala com a internet.

## Tela dos cards

1. Edite `ui/app.ts` ou `ui/style.css`.
2. `npm run build:ui`.
3. Commite `src/ui/view.gen.ts` junto. A versão no endereço da tela muda sozinha.

## Fluxo de trabalho

1. Branch a partir da `main`.
2. `npm run check && npm test`.
3. PR. O CI roda tudo de novo.
4. Merge na `main` = deploy ([DEPLOY.md](DEPLOY.md)).
