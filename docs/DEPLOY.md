# Deploy

## Como funciona

| Item | Valor |
|---|---|
| Gatilho | push na `main` (merge de PR) |
| Quem faz | Workers Builds, ligado ao repo `dan-powerhouse/powerhouse-lab`, pasta raiz `/` |
| Comando | `npx wrangler deploy` |
| Configuração | `wrangler.jsonc` (a única fonte; nada é configurado à mão no painel além do segredo) |
| Antes do merge | CI no PR (abaixo); a `main` só aceita PR com os checks verdes |

## Recursos

| Recurso | Nome | Criado por |
|---|---|---|
| Worker | `powerhouse-lab` | deploy |
| Domínio | `lab.danpowerhouse.com` (custom domain) | deploy (a zona `danpowerhouse.com` está na mesma conta) |
| D1 | `powerhouse-lab-control` | já existe; id em `wrangler.jsonc` |
| R2 | `powerhouse-lab-blobs` (arquivos, snapshots) e `powerhouse-lab-skills` (SKILLs) | já existem |
| Durable Object | `TenantDO` (SQLite, migração `v1`) | deploy |
| Workflows | `powerhouse-lab-provision-tenant`, `powerhouse-lab-automation` | deploy |
| Queues | `powerhouse-lab-admin` (comandos do admin), `powerhouse-lab-sinais` (avisos do mini-ID) e uma DLQ de cada | já existem; o deploy liga produtor e consumidores |

O deploy (`npm run deploy`, o comando do Workers Builds) aplica as migrações do D1 (`migrations/`, com `wrangler d1 migrations apply`) antes de publicar o Worker. O catálogo de SKILLs (`skills/system`, `skills/catalog`) vai dentro do bundle do Worker; o R2 `powerhouse-lab-skills` guarda só as SKILLs dos tenants. As tabelas de cada `TenantDO` são criadas pelo próprio objeto na primeira chamada.

Mudou o schema do D1: um arquivo novo em `migrations/` (nunca editar um que já foi aplicado). Os testes aplicam as mesmas migrações.

## Segredos

| Nome | Onde | Para quê |
|---|---|---|
| `ADMIN_TOKEN` | Worker → Settings → Variables and Secrets (tipo Secret) | API `/admin` e acesso admin a `/t/...`. Sem ele, `/admin` responde 503 e o console do D1 continua funcionando |
| `LAB_INVITE_TOKEN` | Worker → Settings → Variables and Secrets (tipo Secret), **mesmo valor** no Worker `mini-identity` | Ferramenta `invite` do MCP. Sem ele, `invite` responde `INVITES_UNAVAILABLE` |

| `MINI_ID_HOOK_SECRET` | Worker → Settings → Variables and Secrets (tipo Secret), **mesmo valor** no Vault do mini-ID (`lab_hook_secret`) | `POST /hooks/mini-id`: só o mini-ID avisa. Sem ele, a rota recusa tudo (401) e o mini-ID não envia nada |

Nada secreto vai no repositório. O `AUTH_CLIENT_ID` é público.

## O que acontece num deploy

- **Worker:** troca de versão na hora.
- **Durable Objects:** cada objeto ativo pode terminar o trabalho com o código antigo por até 5 minutos antes de trocar (padrão da Cloudflare).
- **Execuções em andamento (Workflows):** continuam do último passo salvo com o código novo. Por isso, mudar o significado de um tipo de passo existente exige cuidado: crie um tipo novo em vez de alterar o antigo.
- **Schemas:** só `CREATE ... IF NOT EXISTS`. Coluna nova ou mudança de tabela existente precisa de passo de migração explícito no código e de teste.

## CI: o que barra uma mudança ruim

| Check | Pega |
|---|---|
| `npm audit signatures` · `npm audit --audit-level=high` | dependência sem assinatura do registro ou com falha conhecida alta |
| Dependency review | PR que traz dependência com falha alta ou licença copyleft forte |
| `npm run lint` | erro comum de código (oxlint, sem aviso) |
| `npm run check` · `check:types` | erro de tipo; tipos do ambiente fora do `wrangler.jsonc` |
| `check:ui` · `check:skills` · `check:openapi` | arquivo gerado diferente da fonte (tela, catálogo de SKILLs, contrato) |
| `npm run test:coverage` | teste quebrado, cobertura abaixo do mínimo, rota sem proteção (`test/seguranca.test.ts`) |
| Contrato da API | mudança que quebra quem usa a API (oasdiff contra a `main`); só passa com o rótulo `quebra-a-api` |
| `wrangler deploy --dry-run` | Worker que não monta |
| gitleaks e secret scanning do GitHub (com bloqueio no push) | segredo no código |
| CodeQL | falha de segurança no TypeScript e nos workflows do GitHub |
| Produção (depois do merge) | deploy que não sobe, `/health` fora ou contrato no ar diferente do da `main` |

Toda action fica fixada por SHA, com permissões mínimas; o Dependabot abre PR quando há versão nova (npm e actions).

## Proteção do repositório (GitHub)

Configurado em 07/12/2026:

- **Ruleset "main protegida":** a `main` só muda por PR com estes checks verdes e a branch atualizada:
  - `Lab (Worker, testes, tela)`
  - `Contrato da API (sem quebra)`
  - `gitleaks`
  - `CodeQL (javascript-typescript)`
  - `CodeQL (actions)`
  - `review`

  Também não aceita force push nem exclusão.
- **Dependabot:** alerts, com o Dependency graph, e security updates ligados.
- **Branches:** apagadas automaticamente depois do merge.
- **Segredos:** secret scanning e push protection ligados.

Para mudar essas configurações: GitHub → Settings (Rules, Advanced Security, General).

## Regras de mudança

| Mudança | Cuidado |
|---|---|
| Nova classe de Durable Object | Nova entrada em `migrations` no `wrangler.jsonc` (`new_sqlite_classes`) |
| Renomear `TenantDO`, `AutomationWorkflow` ou `ProvisionTenantWorkflow` | Não renomear: quebra objetos e instâncias existentes |
| Nome dos Workflows (`name`) | Não mudar: as execuções em andamento são desse nome |
| Métodos RPC do `TenantDO` | Só acrescentar; o teste de superfície RPC precisa ser atualizado junto |

## Conferir depois do deploy

1. `GET https://lab.danpowerhouse.com/` responde `{"service":"Powerhouse Lab", ...}`.
2. No Claude, o conector do Lab: `lab_overview`, `search`, `get_entity` funcionam.
3. Painel → Workers & Pages → Workflows → `powerhouse-lab-automation`: execuções novas concluem.
4. `https://lab.danpowerhouse.com/health` responde `ok`, e `/.well-known/api-catalog` e `/openapi.json` abrem.
5. R2 → `powerhouse-lab-blobs` → `tenants/<id>/snapshots/`: o backup diário continua aparecendo.
6. R2 → `powerhouse-lab-skills`: `system/` e `catalog/` iguais a `skills/` do repositório.

## Voltar uma versão

Painel → Workers & Pages → `powerhouse-lab` → Deployments → escolha a versão anterior → Rollback. Depois, reverta o commit na `main` para o repositório e o Worker ficarem iguais.
