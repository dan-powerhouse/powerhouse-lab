// Vocabulário dos workflows (SKILLs).

/**
 * Quem enxerga um workflow. O tipo sai daqui:
 *   lab      → sistema: só o admin do Lab (ex.: onboarding)
 *   admins   → do tenant: admins do tenant
 *   members  → do tenant: admins e membros
 *   private  → de usuário: só o dono (pessoa ou agente); o admin do tenant vê o modelo
 */
export const VISIBILITIES = ["lab", "admins", "members", "private"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export type WorkflowType = "system" | "tenant" | "user";
export const typeOf = (v: Visibility): WorkflowType => (v === "lab" ? "system" : v === "private" ? "user" : "tenant");

export const TRIGGERS = ["manual", "schedule", "event"] as const;

export type StepDefinition = { id: string; do: string; with?: unknown; if?: string; retries?: number };
/** JSON Schema (draft 2020-12) da entrada de um workflow: confere a entrada e desenha o formulário. */
export type InputSchema = Record<string, unknown>;
export type Definition = { steps: StepDefinition[]; input?: InputSchema };

export type WorkflowInput = {
  slug: string;
  name: string;
  description?: string;
  /** Instruções em Markdown para pessoas e agentes (corpo do SKILL.md). */
  instructions?: string;
  /** admins, members ou private (padrão: private se houver owner_id, senão admins). */
  visibility?: Exclude<Visibility, "lab">;
  owner_id?: string;
  trigger_type?: "manual" | "schedule" | "event";
  event_type?: string | null;
  schedule_every_seconds?: number | null;
  definition: Definition;
};
