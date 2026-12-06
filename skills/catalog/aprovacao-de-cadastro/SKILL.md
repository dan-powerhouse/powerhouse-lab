---
name: aprovacao-de-cadastro
description: "Deixa a entidade pendente, pede aprovação com approval.requested e espera approval.granted.<entity_id> por até 7 dias. Use quando um cadastro precisa de aprovação humana."
metadata:
  lab-title: "Aprovação de cadastro"
  lab-visibility: "admins"
  lab-trigger: "manual"
  lab-default: "true"
---

# Aprovação de cadastro

Deixa a entidade pendente até chegar o evento de aprovação.

## Entradas

O schema `input` de [workflow.json](workflow.json) (JSON Schema): campos, quais são obrigatórios e o formato de cada um. A entrada é conferida antes de a execução começar.

## Como usar

`run_workflow` com `workflow: aprovacao-de-cadastro`. Para aprovar: `emit_event` com `type: approval.granted.<entity_id>` e `payload: {by: <id de quem aprovou>}`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `pendente` — cria ou atualiza a entidade (`entity.upsert`).
2. `pedir` — publica o evento (`emit`).
3. `aprovacao` — espera o evento (`wait_for_event`).
4. `ativar` — cria ou atualiza a entidade (`entity.upsert`).
