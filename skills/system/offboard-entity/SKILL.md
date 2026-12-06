---
name: offboard-entity
description: "Arquiva qualquer entidade e avisa com entity.offboarded. Use quando alguém ou algo deixa de fazer parte do tenant."
metadata:
  lab-title: "Offboarding"
  lab-visibility: "lab"
  lab-trigger: "manual"
---

# Offboarding

Arquiva qualquer entidade.

## Entradas

| Campo | Uso |
|---|---|
| `entity_id` | Entidade a arquivar (obrigatório) |

## Como usar

`run_workflow` com `workflow: offboard-entity`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `arquivar` — arquiva a entidade (`entity.archive`).
2. `avisar` — publica o evento (`emit`).
