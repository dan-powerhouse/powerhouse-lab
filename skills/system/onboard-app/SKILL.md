---
name: onboard-app
description: "Cadastra um app, liga ao mantenedor com mantido_por e avisa com app.onboarded. Use para registrar um sistema ou site usado pelo tenant."
metadata:
  lab-title: "Onboarding de app"
  lab-visibility: "lab"
  lab-trigger: "manual"
---

# Onboarding de app

Cadastra um app e liga ao mantenedor.

## Entradas

| Campo | Uso |
|---|---|
| `name` | Nome (obrigatório) |
| `owner_id` | Pessoa que mantém |
| `url` | Endereço |
| `slug` | Identificador curto, opcional |

## Como usar

`register` com `kind: app`, ou `run_workflow` com `workflow: onboard-app`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `app` — cria ou atualiza a entidade (`entity.upsert`).
2. `mantenedor` — cria a relação (`relation.create`) (só se `owner_id` vier preenchido).
3. `avisar` — publica o evento (`emit`).
