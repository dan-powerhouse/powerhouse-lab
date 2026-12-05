// Vocabulário dos espaços de workflows.

/** system = workflows de sistema · capability = capacidades do tenant ·
 *  operation = funcionamento do tenant · personal = workflows pessoais */
export const SCOPES = ["system", "capability", "operation", "personal"] as const;
export type Scope = (typeof SCOPES)[number];

/** Escopos que só o catálogo do D1 escreve (system_workflows / capabilities). */
export const isProtectedScope = (s?: string) => s === "system" || s === "capability";

export const TRIGGERS = ["manual", "schedule", "event"] as const;

export type StepDefinition = { id: string; do: string; with?: unknown; if?: string; retries?: number };

export type WorkflowInput = {
  slug: string;
  name: string;
  scope: Scope;
  description?: string;
  owner_id?: string;
  trigger_type?: "manual" | "schedule" | "event";
  event_type?: string | null;
  schedule_every_seconds?: number | null;
  definition: { steps: StepDefinition[] };
};
