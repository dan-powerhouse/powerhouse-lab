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

O schema `input` de [workflow.json](workflow.json) (JSON Schema): campos, quais são obrigatórios e o formato de cada um. A entrada é conferida antes de a execução começar.

## Como usar

`register` com `kind: app`, ou `run_workflow` com `workflow: onboard-app`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `app` — cria ou atualiza a entidade (`entity.upsert`).
2. `mantenedor` — cria a relação (`relation.create`) (só se `owner_id` vier preenchido).
3. `avisar` — publica o evento (`emit`).
