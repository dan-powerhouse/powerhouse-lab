---
name: onboard-machine
description: "Cadastra uma máquina, liga ao operador com operada_por e avisa com machine.onboarded. Use para registrar um computador, servidor ou equipamento."
metadata:
  lab-title: "Onboarding de máquina"
  lab-visibility: "lab"
  lab-trigger: "manual"
---

# Onboarding de máquina

Cadastra uma máquina e liga ao operador.

## Entradas

| Campo | Uso |
|---|---|
| `name` | Nome (obrigatório) |
| `owner_id` | Pessoa que opera |
| `hostname` | Endereço na rede |
| `location` | Local |
| `slug` | Identificador curto, opcional |

## Como usar

`register` com `kind: machine`, ou `run_workflow` com `workflow: onboard-machine`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `maquina` — cria ou atualiza a entidade (`entity.upsert`).
2. `operador` — cria a relação (`relation.create`) (só se `owner_id` vier preenchido).
3. `avisar` — publica o evento (`emit`).
