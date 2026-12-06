// =====================================================================
// POWERHOUSE LAB · TENANTDO
// Um Durable Object (SQLite) por tenant: a fonte da verdade daquele tenant.
// Esta classe só hospeda os módulos e expõe os métodos RPC; a lógica mora
// em cada módulo, e cada módulo é dono das suas tabelas:
//   tenant/   meta, events (log encadeado)      → core.ts
//   registro/ entities, relations              → registro.ts
//   espacos/  workflows (SKILLs no R2)          → espacos.ts, skills.ts
//   executor/ runs, waits + gatilhos e agenda  → execucoes.ts, gatilhos.ts
// =====================================================================
import { DurableObject } from "cloudflare:workers";
import schema from "./schema.sql";
import { TenantCore, out } from "./core";
import { REGISTRO_SCHEMA, Registro } from "../registro/registro";
import type { EntityInput, IdentityEvent } from "../registro/tipos";
import { ESPACOS_SCHEMA, Espacos } from "../espacos/espacos";
import type { WorkflowInput } from "../espacos/tipos";
import { EXECUTOR_SCHEMA, Execucoes } from "../executor/execucoes";
import { Gatilhos } from "../executor/gatilhos";
import { type Env, HttpError, now, splitSql } from "../shared/util";

export type { EntityInput } from "../registro/tipos";
export type { WorkflowInput } from "../espacos/tipos";

const TENANT_SCHEMA = splitSql(schema);

export class TenantDO extends DurableObject<Env> {
  private readonly core: TenantCore;
  private readonly registro: Registro;
  private readonly espacos: Espacos;
  private readonly execucoes: Execucoes;
  private readonly gatilhos: Gatilhos;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const core = new TenantCore(ctx, env);
    core.apply([...TENANT_SCHEMA, ...REGISTRO_SCHEMA, ...ESPACOS_SCHEMA, ...EXECUTOR_SCHEMA]);
    this.core = core;
    this.registro = new Registro(core, {
      workflowArchived: (id) => this.espacos.workflowArchived(id),
      emit: (type, payload, actor) => this.gatilhos.emit(type, payload, actor),
    });
    this.espacos = new Espacos(core, this.registro, { rearm: () => this.gatilhos.rearm() });
    this.espacos.migrate();
    this.execucoes = new Execucoes(core, this.espacos);
    this.gatilhos = new Gatilhos(core, this.execucoes);
  }

  // ------------------------------------------------------------ tenant

  async init(p: { tenantId: string; slug: string; name: string }) {
    const cur = this.core.tenantId;
    if (cur && cur !== p.tenantId) throw new HttpError(409, "este Durable Object já pertence a outro tenant");
    this.core.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('tenant_id', ?), ('slug', ?), ('name', ?)",
      p.tenantId, p.slug, p.name,
    );
    if (!cur) this.core.log("tenant.initialized", null, p, "system");
    return { tenantId: p.tenantId };
  }

  async snapshot(actor = "api") {
    const c = this.core;
    const tid = c.tenantId;
    const at = now();
    const dump = {
      tenant_id: tid,
      at,
      entities: c.q("SELECT * FROM entities").map(out),
      relations: c.q("SELECT * FROM relations").map(out),
      workflows: c.q("SELECT * FROM workflows").map(out),
      runs: c.q("SELECT * FROM runs ORDER BY started_at DESC LIMIT 1000").map(out),
      events: c.q("SELECT * FROM events ORDER BY seq DESC LIMIT 5000").map(out),
    };
    const key = `tenants/${tid}/snapshots/${at.replace(/[:.]/g, "-")}.json`;
    await this.env.BLOBS.put(key, JSON.stringify(dump, null, 2), {
      httpMetadata: { contentType: "application/json" },
    });
    c.log("tenant.snapshot", null, { key }, actor);
    return { key, entities: dump.entities.length, relations: dump.relations.length };
  }

  // ------------------------------------------------------------ registro

  upsertEntity(input: EntityInput, actor = "api") { return this.registro.upsertEntity(input, actor); }
  getEntity(id: string) { return this.registro.getEntity(id); }
  listEntities(f: { kind?: string; status?: string; q?: string; limit?: string | number; after?: string } = {}) { return this.registro.listEntities(f); }
  syncIdentityPerson(p: IdentityEvent) { return this.registro.syncIdentityPerson(p); }
  archiveEntity(id: string, actor = "api") { return this.registro.archiveEntity(id, actor); }
  setBlob(entityId: string, key: string, meta: Record<string, unknown>, actor = "api") { return this.registro.setBlob(entityId, key, meta, actor); }
  relate(from: string, predicate: string, to: string, data: Record<string, unknown> = {}, actor = "api") { return this.registro.relate(from, predicate, to, data, actor); }
  unrelate(id: string, actor = "api") { return this.registro.unrelate(id, actor); }

  // ------------------------------------------------------------ espaços de workflows

  getWorkflow(ref: string) { return this.espacos.getWorkflow(ref); }
  listWorkflows(filter: { visibility?: string; owner?: string } = {}) { return this.espacos.listWorkflows(filter); }
  upsertWorkflow(w: WorkflowInput, opts: { trusted?: boolean } = {}, actor = "api") { return this.espacos.upsertWorkflow(w, opts, actor); }
  installSkill(source: string, actor = "system") { return this.espacos.installSkill(source, actor); }
  readSkill(ref: string) { return this.espacos.readSkill(ref); }
  setVisibility(ref: string, visibility: "admins" | "members" | "private", actor = "api") { return this.espacos.setVisibility(ref, visibility, actor); }
  disableWorkflow(ref: string, actor = "api") { return this.espacos.disableWorkflow(ref, actor); }

  // ------------------------------------------------------------ executor

  startRun(ref: string, input: Record<string, unknown> = {}, trigger = "api") { return this.execucoes.startRun(ref, input, trigger); }
  registerWait(runId: string, eventType: string) { return this.execucoes.registerWait(runId, eventType); }
  waitsOf(runId: string) { return this.execucoes.waitsOf(runId); }
  finishRun(runId: string, status: "done" | "error", output: unknown) { return this.execucoes.finishRun(runId, status, output); }
  getRun(runId: string) { return this.execucoes.getRun(runId); }
  listRuns(limit: string | number = 50) { return this.execucoes.listRuns(limit); }

  // ------------------------------------------------------------ eventos e log

  emit(type: string, payload: Record<string, unknown> = {}, actor = "api") { return this.gatilhos.emit(type, payload, actor); }
  async events(limit: string | number = 100, entityId?: string) { return this.core.events(limit, entityId); }
  async verifyLog() { return this.core.verifyLog(); }

  // ------------------------------------------------------------ agenda

  alarm() { return this.gatilhos.alarm(); }
}
