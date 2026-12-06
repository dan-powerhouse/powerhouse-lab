---
name: powerhouse-lab
description: "Como usar o Powerhouse Lab: registro multitenant de pessoas, agentes, máquinas, objetos, apps e workflows, com execução de workflows. Use quando precisar cadastrar, buscar ou relacionar entidades, ler as capacidades (SKILLs) de um tenant ou rodar um workflow no Lab."
---

# Powerhouse Lab

Registro multitenant e motor de workflows na Cloudflare. Cada tenant guarda **pessoas, agentes, máquinas, objetos, apps e workflows**, com um log encadeado de tudo o que muda.

## Como entrar

| Porta | Endereço | Login |
|---|---|---|
| MCP (LLMs e agentes) | `https://lab.danpowerhouse.com/mcp` | OAuth 2.1 do mini-ID (`https://id.danpowerhouse.com`), descoberto por `/.well-known/oauth-protected-resource/mcp` |
| HTTP (apps e frontends) | `https://lab.danpowerhouse.com/t/{tenant}/...` | token do tenant ou token do mini-ID |

O acesso é só por convite. Cada pessoa ou agente tem um papel em cada tenant: `admin` ou `member`.

## Descoberta

- `/.well-known/api-catalog`: as APIs do Lab (RFC 9727).
- `/openapi.json`: todas as rotas HTTP, com os formatos de entrada e os erros.
- `/.well-known/mcp/server-card.json`: o servidor MCP.
- `/me` (com login): quem você é, seus tenants, seu papel e o que pode fazer em cada um.

## No MCP

1. Comece por `lab_overview`: tenants, seu papel e os workflows que você pode ver.
2. Antes de criar, use `search`. Nunca invente ids.
3. Cadastros novos passam por `register` (workflows de sistema `onboard-*`).
4. Todo workflow é uma SKILL: leia com `read_skill` antes de rodar um que você não conhece.
5. Rode com `run_workflow`. Se ficar `waiting`, continue com `emit_event` usando um tipo de `waiting_for`.

## Erros

Todo erro tem um código estável (`NOT_FOUND`, `FORBIDDEN`, `INVALID`, `CONFLICT`...), uma frase e o próximo passo (`nextAction` no MCP, `next_action` no HTTP, que usa Problem Details, RFC 9457). Siga o próximo passo; não repita escritas às cegas.
