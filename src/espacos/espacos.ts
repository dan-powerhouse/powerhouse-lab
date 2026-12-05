// =====================================================================
// POWERHOUSE LAB · ESPAÇOS DE WORKFLOWS
// Definições de workflow por escopo: system e capability (vêm do catálogo
// do D1), operation (funcionamento do tenant) e personal (dono = pessoa).
// Cada workflow também é uma entidade do registro. Dono da tabela: workflows.
// =====================================================================
import schema from "./schema.sql";
import { type Row, type TenantCore, blank, out } from "../tenant/core";
import type { Registro } from "../registro/registro";
import { ACTIONS } from "../executor/passos";
import { type CatalogRow, HttpError, now, splitSql } from "../shared/util";
import { SCOPES, TRIGGERS, type WorkflowInput, isProtectedScope } from "./tipos";

export const ESPACOS_SCHEMA = splitSql(schema);

/** O que os espaços precisam dos outros módulos (ligado pelo TenantDO). */
export type EspacosHooks = {
  /** Reprograma o alarme das execuções agendadas. */
  rearm(): Promise<void>;
};

export function validateDefinition(def: WorkflowInput["definition"]) {
  if (!def || !Array.isArray(def.steps) || def.steps.length === 0)
    throw new HttpError(400, "definition.steps precisa ser uma lista com pelo menos 1 passo");
  const seen = new Set<string>();
  for (const s of def.steps) {
    if (!s?.id || !/^[A-Za-z0-9_-]{1,64}$/.test(s.id)) throw new HttpError(400, `passo com id inválido: ${s?.id}`);
    if (seen.has(s.id)) throw new HttpError(400, `id de passo repetido: ${s.id}`);
    if (!(ACTIONS as readonly string[]).includes(s.do))
      throw new HttpError(400, `ação desconhecida no passo ${s.id}: ${s.do} (use ${ACTIONS.join(", ")})`);
    seen.add(s.id);
  }
}

export class Espacos {
  constructor(
    private readonly c: TenantCore,
    private readonly registro: Registro,
    private readonly hooks: EspacosHooks,
  ) {}

  workflowRow(ref: string): Row {
    const r = this.c.one(
      `SELECT e.*, w.scope, w.trigger_type, w.event_type, w.schedule_every_seconds, w.next_run_at, w.definition, w.enabled
       FROM entities e JOIN workflows w ON w.entity_id = e.id
       WHERE e.id = ? OR (e.kind = 'workflow' AND e.slug = ?)`,
      ref, ref,
    );
    if (!r) throw new HttpError(404, `workflow não encontrado: ${ref}`);
    return r;
  }

  async getWorkflow(ref: string) {
    return out(this.workflowRow(ref))!;
  }

  async listWorkflows(scope?: string) {
    return this.c.q(
      `SELECT e.id, e.slug, e.name, e.status, e.owner_id, w.scope, w.trigger_type, w.event_type,
              w.schedule_every_seconds, w.next_run_at, w.enabled
       FROM entities e JOIN workflows w ON w.entity_id = e.id
       WHERE (? IS NULL OR w.scope = ?) ORDER BY w.scope, e.slug`,
      scope ?? null, scope ?? null,
    );
  }

  async upsertWorkflow(w: WorkflowInput, opts: { trusted?: boolean } = {}, actor = "api") {
    if (!(SCOPES as readonly string[]).includes(w?.scope)) throw new HttpError(400, `scope inválido (use ${SCOPES.join(", ")})`);
    if (blank(w.slug) || blank(w.name)) throw new HttpError(400, "slug e name são obrigatórios");
    const existing = this.c.one(
      "SELECT w.scope FROM workflows w JOIN entities e ON e.id = w.entity_id WHERE e.kind = 'workflow' AND e.slug = ?",
      w.slug,
    );
    if (!opts.trusted && (isProtectedScope(w.scope) || isProtectedScope(existing?.scope)))
      throw new HttpError(403, "workflows de sistema e capacidades vêm do catálogo no D1 (system_workflows / capabilities)");
    if (w.scope === "personal") {
      const o = blank(w.owner_id) ? null : this.c.one("SELECT kind FROM entities WHERE id = ?", w.owner_id);
      if (o?.kind !== "person") throw new HttpError(400, "workflow pessoal precisa de owner_id de uma pessoa");
    }
    const trigger = w.trigger_type ?? "manual";
    if (!(TRIGGERS as readonly string[]).includes(trigger)) throw new HttpError(400, "trigger_type: manual, schedule ou event");
    if (trigger === "schedule" && !(Number(w.schedule_every_seconds) >= 60))
      throw new HttpError(400, "trigger schedule precisa de schedule_every_seconds >= 60");
    if (trigger === "event" && blank(w.event_type)) throw new HttpError(400, "trigger event precisa de event_type");
    validateDefinition(w.definition);

    const e = await this.registro.upsertEntity(
      {
        kind: "workflow", slug: w.slug, name: w.name, status: "active", owner_id: w.owner_id,
        data: { scope: w.scope, description: w.description },
      },
      actor,
    );
    const every = trigger === "schedule" ? Number(w.schedule_every_seconds) : null;
    this.c.sql.exec(
      `INSERT INTO workflows (entity_id, scope, trigger_type, event_type, schedule_every_seconds, next_run_at, definition, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT (entity_id) DO UPDATE SET
         scope = excluded.scope, trigger_type = excluded.trigger_type, event_type = excluded.event_type,
         schedule_every_seconds = excluded.schedule_every_seconds, next_run_at = excluded.next_run_at,
         definition = excluded.definition, enabled = 1`,
      e.id, w.scope, trigger, trigger === "event" ? w.event_type : null, every,
      every ? Date.now() + every * 1000 : null, JSON.stringify(w.definition),
    );
    await this.hooks.rearm();
    return this.getWorkflow(e.id);
  }

  async installFromCatalog(row: CatalogRow, scope: "system" | "capability") {
    return this.upsertWorkflow(
      {
        slug: row.slug, name: row.name, description: row.description ?? undefined, scope,
        trigger_type: row.trigger_type, event_type: row.event_type,
        schedule_every_seconds: row.schedule_every_seconds, definition: JSON.parse(row.definition),
      },
      { trusted: true },
      "system",
    );
  }

  async disableWorkflow(ref: string, actor = "api") {
    const w = this.workflowRow(ref);
    this.c.sql.exec("UPDATE workflows SET enabled = 0 WHERE entity_id = ?", w.id);
    this.c.sql.exec("UPDATE entities SET status = 'suspended', version = version + 1, updated_at = ? WHERE id = ?", now(), w.id);
    this.c.log("workflow.disabled", w.id, {}, actor);
    await this.c.project(this.registro.mustEntity(w.id));
    await this.hooks.rearm();
    return { workflow: w.slug ?? w.id, enabled: false };
  }

  /** A entidade do workflow foi arquivada no registro: a definição deixa de rodar. */
  async workflowArchived(id: string) {
    this.c.sql.exec("UPDATE workflows SET enabled = 0 WHERE entity_id = ?", id);
    await this.hooks.rearm();
  }
}
