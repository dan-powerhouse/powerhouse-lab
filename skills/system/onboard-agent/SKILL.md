---
name: onboard-agent
description: "Cadastra um agente, liga ao responsável com responde_a e avisa com agent.onboarded. Use para registrar um agente de IA ou automação."
metadata:
  lab-title: "Onboarding de agente"
  lab-visibility: "lab"
  lab-trigger: "manual"
---

# Onboarding de agente

Cadastra um agente e liga ao responsável.

## Entradas

| Campo | Uso |
|---|---|
| `name` | Nome (obrigatório) |
| `owner_id` | Pessoa responsável |
| `agent_type` | Tipo, por exemplo llm |
| `model` | Modelo |
| `slug` | Identificador curto, opcional |

## Como usar

`register` com `kind: agent`, ou `run_workflow` com `workflow: onboard-agent`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `agente` — cria ou atualiza a entidade (`entity.upsert`).
2. `responsavel` — cria a relação (`relation.create`) (só se `owner_id` vier preenchido).
3. `avisar` — publica o evento (`emit`).
