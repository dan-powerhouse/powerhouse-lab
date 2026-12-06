// =====================================================================
// POWERHOUSE LAB · ESPAÇOS DE WORKFLOWS
// Todo workflow é uma SKILL no R2 (./skills.ts). Três espaços:
//   sistema  system/<nome>                   catálogo do Lab, só leitura
//   tenant   tenants/<tenant>/<nome>          funcionamento (operation) e
//                                            capacidades (cópia do catálogo)
//   usuário  users/<tenant>/<dono>/<nome>    personal: dono pessoa ou agente
// A tabela workflows guarda a instalação no tenant: qual SKILL, qual versão,
// gatilho e se está ligada. Cada workflow também é uma entidade do registro.
// Dono da tabela: workflows.
// =====================================================================
import schema from "./schema.sql";
import { type Row, type TenantCore, blank, out } from "../tenant/core";
import type { Registro } from "../registro/registro";
import { HttpError, now, splitSql } from "../shared/util";
import { ensureCatalog } from "./catalogo";
import {
  type Definition, type SkillPackage, buildPackage, forkPackage, parsePackage, readPackage, skillPrefix, writePackage,
} from "./skills";
import { SCOPES, TRIGGERS, type WorkflowInput, isProtectedScope } from "./tipos";
import { validateDefinition } from "./validacao";

export const ESPACOS_SCHEMA = splitSql(schema);

/** O que os espaços precisam dos outros módulos (ligado pelo TenantDO). */
export type EspacosHooks = {
  /** Reprograma o alarme das execuções agendadas. */
  rearm(): Promise<void>;
};

/** O que uma execução recebe: os passos daquela versão da SKILL. */
export type RunnableSkill = { definition: Definition; skill: { key: string; version: string } };

export class Espacos {
  constructor(
    private readonly c: TenantCore,
    private readonly registro: Registro,
    private readonly hooks: EspacosHooks,
  ) {}

  /** Tenants criados antes das SKILLs: acrescenta as colunas da SKILL na tabela workflows. */
  migrate() {
    const cols = new Set(this.c.q("PRAGMA table_info(workflows)").map((r) => String(r.name)));
    if (!cols.has("skill_key")) this.c.sql.exec("ALTER TABLE workflows ADD COLUMN skill_key TEXT");
    if (!cols.has("skill_version")) this.c.sql.exec("ALTER TABLE workflows ADD COLUMN skill_version TEXT");
  }

  private get bucket() {
    return this.c.env.SKILLS;
  }

  private tenant(): string {
    const t = this.c.tenantId;
    if (!t) throw new HttpError(409, "tenant ainda não inicializado");
    return t;
  }

  workflowRow(ref: string): Row {
    const r = this.c.one(
      `SELECT e.*, w.scope, w.trigger_type, w.event_type, w.schedule_every_seconds, w.next_run_at, w.definition, w.enabled,
              w.skill_key, w.skill_version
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
      `SELECT e.id, e.slug, e.name, e.status, e.owner_id, json_extract(e.data, '$.description') AS description,
              w.scope, w.trigger_type, w.event_type, w.schedule_every_seconds, w.next_run_at, w.enabled, w.skill_key
       FROM entities e JOIN workflows w ON w.entity_id = e.id
       WHERE (? IS NULL OR w.scope = ?) ORDER BY w.scope, e.slug`,
      scope ?? null, scope ?? null,
    );
  }

  /** Salva um workflow do tenant ou de usuário: grava a SKILL no R2 e instala. */
  async upsertWorkflow(w: WorkflowInput, opts: { trusted?: boolean } = {}, actor = "api") {
    if (!(SCOPES as readonly string[]).includes(w?.scope)) throw new HttpError(400, `scope inválido (use ${SCOPES.join(", ")})`);
    if (blank(w.slug) || blank(w.name)) throw new HttpError(400, "slug e name são obrigatórios");
    const existing = this.c.one(
      "SELECT w.scope FROM workflows w JOIN entities e ON e.id = w.entity_id WHERE e.kind = 'workflow' AND e.slug = ?",
      w.slug,
    );
    if (!opts.trusted && (isProtectedScope(w.scope) || isProtectedScope(existing?.scope)))
      throw new HttpError(403, "workflows de sistema e capacidades vêm do catálogo do Lab (SKILLs em skills/system e skills/catalog)");
    if (w.scope === "system") throw new HttpError(400, "workflows de sistema são instalados do catálogo (installSkill)");
    if (w.scope === "personal") {
      const o = blank(w.owner_id) ? null : this.c.one("SELECT kind FROM entities WHERE id = ?", w.owner_id);
      if (o?.kind !== "person" && o?.kind !== "agent")
        throw new HttpError(400, "workflow pessoal precisa de owner_id de uma pessoa ou de um agente");
    }
    const trigger = w.trigger_type ?? "manual";
    if (!(TRIGGERS as readonly string[]).includes(trigger)) throw new HttpError(400, "trigger_type: manual, schedule ou event");
    if (trigger === "schedule" && !(Number(w.schedule_every_seconds) >= 60))
      throw new HttpError(400, "trigger schedule precisa de schedule_every_seconds >= 60");
    if (trigger === "event" && blank(w.event_type)) throw new HttpError(400, "trigger event precisa de event_type");
    validateDefinition(w.definition);

    const tid = this.tenant();
    const prefix = w.scope === "personal" ? skillPrefix.user(tid, w.owner_id!, w.slug) : skillPrefix.tenant(tid, w.slug);
    const pkg = await this.writeSkill(prefix, {
      name: w.slug, title: w.name, description: w.description ?? "", scope: w.scope, trigger,
      eventType: trigger === "event" ? w.event_type : null,
      scheduleSeconds: trigger === "schedule" ? Number(w.schedule_every_seconds) : null,
      owner: w.scope === "personal" ? w.owner_id : null,
      instructions: w.instructions,
      definition: w.definition,
    });
    return this.install(pkg, prefix, actor);
  }

  /**
   * Instala uma SKILL do catálogo no tenant. Sistema fica referenciado (só
   * leitura); capacidade vira uma cópia no espaço do tenant, que o tenant pode
   * personalizar. Instalar de novo volta a capacidade para a versão do catálogo.
   */
  async installSkill(source: string, actor = "system") {
    await ensureCatalog(this.c.env);
    const [space, name] = source.split("/");
    if ((space !== "system" && space !== "catalog") || !name || source.split("/").length !== 2)
      throw new HttpError(400, `origem de SKILL inválida: ${source} (use system/<nome> ou catalog/<nome>)`);
    const from = space === "system" ? skillPrefix.system(name) : skillPrefix.catalog(name);
    const pkg = await readPackage(this.bucket, from, validateDefinition);
    if (!pkg) throw new HttpError(404, `SKILL não existe no catálogo: ${source}`);
    if (space === "system") return this.install(pkg, from, actor);
    const to = skillPrefix.tenant(this.tenant(), name);
    return this.install(await this.writeSkill(to, forkPackage(pkg, source, "capability")), to, actor);
  }

  /** A SKILL que uma execução vai usar. Se a SKILL mudou no R2, a instalação acompanha. */
  async resolveForRun(row: Row): Promise<RunnableSkill> {
    const key = row.skill_key ?? (await this.adopt(row));
    const pkg = await readPackage(this.bucket, key, validateDefinition);
    if (!pkg) throw new HttpError(409, `a SKILL do workflow ${row.slug ?? row.id} não está no R2 (${key})`);
    if (pkg.version !== row.skill_version) {
      if (pkg.meta.scope !== row.scope)
        throw new HttpError(400, `a SKILL ${key} mudou de escopo (${row.scope} → ${pkg.meta.scope}); salve o workflow de novo`);
      await this.install(pkg, key, "skill:sync", { keepEnabled: true });
    }
    return { definition: pkg.definition, skill: { key, version: pkg.version } };
  }

  /** SKILL completa de um workflow, para pessoas e agentes lerem. */
  async readSkill(ref: string) {
    const row = this.workflowRow(ref);
    const { skill } = await this.resolveForRun(row);
    const pkg = (await readPackage(this.bucket, skill.key, validateDefinition))!;
    return {
      workflow: row.slug ?? row.id,
      key: skill.key,
      version: pkg.version,
      name: pkg.skill.name,
      title: pkg.meta.title,
      description: pkg.skill.description,
      scope: pkg.meta.scope,
      trigger: pkg.meta.trigger,
      instructions: pkg.skill.body.trim(),
      skill_md: pkg.markdown,
      steps: pkg.definition.steps,
    };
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

  // ------------------------------------------------------------ interno

  private async writeSkill(prefix: string, input: Parameters<typeof buildPackage>[0]): Promise<SkillPackage> {
    const files = buildPackage(input);
    const pkg = parsePackage(files.markdown, files.workflow, input.name, validateDefinition);
    await writePackage(this.bucket, prefix, files);
    return pkg;
  }

  /** Registra (ou atualiza) a instalação de uma SKILL neste tenant. */
  private async install(pkg: SkillPackage, key: string, actor: string, opts: { keepEnabled?: boolean } = {}) {
    const m = pkg.meta;
    const e = await this.registro.upsertEntity(
      {
        kind: "workflow", slug: pkg.skill.name, name: m.title, status: opts.keepEnabled ? undefined : "active",
        owner_id: m.owner ?? undefined,
        data: { scope: m.scope, description: pkg.skill.description, skill: key, ...(m.origin ? { origin: m.origin } : {}) },
      },
      actor,
    );
    const every = m.scheduleSeconds;
    this.c.sql.exec(
      `INSERT INTO workflows (entity_id, scope, trigger_type, event_type, schedule_every_seconds, next_run_at, definition, enabled,
                              skill_key, skill_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (entity_id) DO UPDATE SET
         scope = excluded.scope, trigger_type = excluded.trigger_type, event_type = excluded.event_type,
         schedule_every_seconds = excluded.schedule_every_seconds,
         next_run_at = CASE WHEN ? AND workflows.schedule_every_seconds IS excluded.schedule_every_seconds
                            THEN workflows.next_run_at ELSE excluded.next_run_at END,
         definition = excluded.definition, skill_key = excluded.skill_key, skill_version = excluded.skill_version,
         enabled = CASE WHEN ? THEN workflows.enabled ELSE 1 END`,
      e.id, m.scope, m.trigger, m.eventType, every, every ? Date.now() + every * 1000 : null,
      JSON.stringify(pkg.definition), key, pkg.version, opts.keepEnabled ? 1 : 0, opts.keepEnabled ? 1 : 0,
    );
    if (actor !== "skill:sync") this.c.log("workflow.skill_installed", e.id, { skill: key, version: pkg.version }, actor);
    await this.hooks.rearm();
    return this.getWorkflow(e.id);
  }

  /** Workflow instalado antes das SKILLs: grava a SKILL equivalente e passa a usá-la. */
  private async adopt(row: Row): Promise<string> {
    const tid = this.tenant();
    let key: string;
    let pkg: SkillPackage | null = null;
    if (row.scope === "system") {
      await ensureCatalog(this.c.env);
      key = skillPrefix.system(row.slug);
    } else if (row.scope === "capability" && (await this.bucket.head(`${skillPrefix.catalog(row.slug)}SKILL.md`))) {
      key = skillPrefix.tenant(tid, row.slug);
      const source = (await readPackage(this.bucket, skillPrefix.catalog(row.slug), validateDefinition))!;
      pkg = await this.writeSkill(key, forkPackage(source, `catalog/${row.slug}`, "capability"));
    } else {
      key = row.scope === "personal" && row.owner_id ? skillPrefix.user(tid, row.owner_id, row.slug) : skillPrefix.tenant(tid, row.slug);
      const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data ?? {};
      pkg = await this.writeSkill(key, {
        name: row.slug, title: row.name, description: data.description ?? "", scope: row.scope, trigger: row.trigger_type,
        eventType: row.event_type, scheduleSeconds: row.schedule_every_seconds, owner: row.scope === "personal" ? row.owner_id : null,
        definition: JSON.parse(row.definition),
      });
    }
    this.c.sql.exec("UPDATE workflows SET skill_key = ?, skill_version = ? WHERE entity_id = ?", key, pkg?.version ?? null, row.id);
    this.c.log("workflow.skill_adopted", row.id, { skill: key }, "skill:sync");
    return key;
  }
}
