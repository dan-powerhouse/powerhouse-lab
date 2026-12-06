// =====================================================================
// POWERHOUSE LAB · ESQUEMAS DA API
// Os formatos de entrada que o HTTP valida, o MCP usa e o /openapi.json
// publica. Uma fonte só: mudou aqui, muda nos três.
// =====================================================================
import { z } from "zod";
import { VISIBILITIES } from "../espacos/tipos";
import { ACTIONS } from "../executor/passos";
import { KINDS, PREDICATE_RE, STATUSES } from "../registro/tipos";

export const Id = z.string().trim().min(3).max(80).describe("id de uma entidade (vem de uma busca ou de um resultado anterior)");
export const Slug = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).describe("identificador curto: minúsculas, números e hífen");
export const Predicate = z.string().regex(PREDICATE_RE).describe("verbo da relação em snake_case, ex.: responde_a, opera, pertence_a, usa");
export const Data = z.record(z.string(), z.unknown()).describe("dados livres; ao editar, são mesclados e um campo com null é apagado");
const REGISTERABLE = KINDS.filter((k) => k !== "workflow") as Exclude<(typeof KINDS)[number], "workflow">[];
export const RegisterableKind = z.enum(REGISTERABLE as [string, ...string[]]);
const EditableStatus = z.enum(STATUSES.filter((s) => s !== "archived") as [string, ...string[]]);

export const EntityCreate = z.object({
  kind: RegisterableKind,
  name: z.string().trim().min(1).max(200),
  slug: Slug.optional(),
  status: EditableStatus.optional(),
  owner_id: Id.optional().describe("id da pessoa responsável"),
  data: Data.optional(),
}).strict().meta({ id: "EntityCreate" });

export const EntityPatch = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  slug: Slug.optional(),
  status: EditableStatus.optional(),
  owner_id: Id.optional(),
  data: Data.optional(),
}).strict().meta({ id: "EntityPatch" });

export const RelationCreate = z.object({
  from: Id,
  predicate: Predicate,
  to: Id,
  data: Data.optional(),
}).strict().meta({ id: "RelationCreate" });

const Step = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  do: z.enum(ACTIONS),
  with: z.unknown().optional(),
  if: z.string().optional(),
  retries: z.number().int().min(0).max(10).optional(),
}).strict().meta({ id: "Step" });

/** Campos de um workflow, iguais no MCP (`steps`) e no HTTP (`definition.steps`). */
const workflowFields = {
  slug: Slug,
  name: z.string().trim().min(1).max(200),
  visibility: z.enum(VISIBILITIES.filter((v) => v !== "lab") as [string, ...string[]]).optional()
    .describe("private (só o dono), members (todos do tenant) ou admins (só admins). Padrão: private com owner_id, senão admins"),
  description: z.string().max(1000).optional().describe("o que faz e quando usar"),
  instructions: z.string().max(20000).optional().describe("Markdown para pessoas e agentes"),
  owner_id: Id.optional().describe("pessoa ou agente dono"),
  trigger_type: z.enum(["manual", "schedule", "event"]).optional(),
  event_type: z.string().max(100).optional(),
  schedule_every_seconds: z.number().int().min(60).optional(),
};
export const Steps = z.array(Step).min(1).max(50);
export const InputSchema = z.record(z.string(), z.unknown())
  .describe("JSON Schema (type: object) da entrada: o Lab confere a entrada antes de rodar, e frontends desenham o formulário com ele");

export const WorkflowSave = z.object({
  ...workflowFields,
  definition: z.object({ steps: Steps, input: InputSchema.optional() }).strict(),
}).strict().meta({ id: "WorkflowSave" });

export const Payload = z.record(z.string(), z.unknown()).meta({ id: "Payload" });

// Consultas (query string) -------------------------------------------------

const Limit = z.coerce.number().int().min(1).max(500).optional();
export const EntitiesQuery = z.object({
  q: z.string().max(200).optional(),
  kind: z.enum(KINDS).optional(),
  status: z.enum(STATUSES).optional(),
  limit: Limit,
  after: z.string().max(80).optional().describe("cursor: o `next` da página anterior"),
});
export const WorkflowsQuery = z.object({
  visibility: z.enum(VISIBILITIES).optional(),
  owner: Id.optional(),
});
export const LimitQuery = z.object({ limit: Limit });
export const LogQuery = z.object({ limit: Limit, entity: Id.optional() });
export const SkillQuery = z.object({ format: z.enum(["md", "json"]).optional() });
export const MeQuery = z.object({ tenant: z.string().trim().min(2).max(48).optional().describe("slug do tenant para o detalhe (padrão: o único ativo)") });
export const DirectoryQuery = z.object({ kind: z.enum(KINDS).optional(), q: z.string().max(200).optional() });
