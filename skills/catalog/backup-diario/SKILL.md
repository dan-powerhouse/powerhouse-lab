---
name: backup-diario
description: "Grava uma cópia completa do tenant no R2 uma vez por dia. Roda sozinho pela agenda."
metadata:
  lab-title: "Backup diário"
  lab-visibility: "admins"
  lab-trigger: "schedule"
  lab-schedule-seconds: "86400"
  lab-default: "true"
---

# Backup diário

Grava uma cópia completa do tenant no R2 todo dia.

## Como usar

Roda sozinho a cada 24 horas. Para uma cópia na hora: `run_workflow` com `workflow: backup-diario`.

## Passos

Definidos em [workflow.json](workflow.json):

1. `copia` — grava a cópia no R2 (`snapshot`).
