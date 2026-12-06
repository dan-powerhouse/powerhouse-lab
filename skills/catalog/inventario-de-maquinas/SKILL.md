---
name: inventario-de-maquinas
description: "Cria a ficha de inventário de cada máquina nova e liga à máquina com descreve. Roda sozinho quando chega machine.onboarded."
metadata:
  lab-title: "Inventário de máquinas"
  lab-visibility: "admins"
  lab-trigger: "event"
  lab-event-type: "machine.onboarded"
  lab-default: "false"
---

# Inventário de máquinas

Cria a ficha de cada máquina nova.

## Como usar

Roda sozinho a cada `machine.onboarded`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `ficha` — cria ou atualiza a entidade (`entity.upsert`).
2. `ligar` — cria a relação (`relation.create`).
