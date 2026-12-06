---
name: onboard-object
description: "Cadastra um objeto, liga ao dono com pertence_a e avisa com object.onboarded. Use para registrar qualquer coisa física ou documento."
metadata:
  lab-title: "Onboarding de objeto"
  lab-visibility: "lab"
  lab-trigger: "manual"
---

# Onboarding de objeto

Cadastra um objeto e liga ao dono.

## Entradas

O schema `input` de [workflow.json](workflow.json) (JSON Schema): campos, quais são obrigatórios e o formato de cada um. A entrada é conferida antes de a execução começar.

## Como usar

`register` com `kind: object`, ou `run_workflow` com `workflow: onboard-object`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `objeto` — cria ou atualiza a entidade (`entity.upsert`).
2. `dono` — cria a relação (`relation.create`) (só se `owner_id` vier preenchido).
3. `avisar` — publica o evento (`emit`).
