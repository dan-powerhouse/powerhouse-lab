---
name: onboard-person
description: "Cadastra uma pessoa no tenant e avisa as capacidades com person.onboarded. Use para registrar alguém novo (nome, e-mail, papel)."
metadata:
  lab-title: "Onboarding de pessoa"
  lab-visibility: "lab"
  lab-trigger: "manual"
---

# Onboarding de pessoa

Cadastra uma pessoa no tenant.

## Entradas

| Campo | Uso |
|---|---|
| `name` | Nome (obrigatório) |
| `email` | E-mail |
| `role` | Papel no tenant, por exemplo owner |
| `slug` | Identificador curto, opcional |

## Como usar

`register` com `kind: person`, ou `run_workflow` com `workflow: onboard-person`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `pessoa` — cria ou atualiza a entidade (`entity.upsert`).
2. `avisar` — publica o evento (`emit`).
