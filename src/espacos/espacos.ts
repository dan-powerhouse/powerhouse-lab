// =====================================================================
// POWERHOUSE LAB · ESPAÇOS DE WORKFLOWS
// Todo workflow é uma SKILL no R2 (./skills.ts), escrita uma vez e lida na
// fonte na hora de usar:
//   system/<nome>             sistema: compartilhado, só o admin do Lab vê
//   catalog/<nome>            capacidade: compartilhada; o tenant aponta para ela
//   tenants/<tenant>/<nome>   do tenant e dos usuários, num lugar só
// Quem vê e quem edita sai das marcas da SKILL (lab-visibility, lab-owner).
// A tabela workflows guarda a instalação (qual SKILL, ligado, próxima
// execução) e um índice das marcas, refeito a cada leitura da SKILL.
// Cada workflow também é uma entidade do registro. Dono da tabela: workflows.
// =====================================================================
import schema from "./schema.sql";
import { type Row, type TenantCore, blank, out } from "../tenant/core";
import type { Registro } from "../registro/registro";
import { HttpError, now, splitSql } from "../shared/util";
import { ensureCatalog } from "./catalogo";
import {
  type Definition, type SkillInput, type SkillPackage, buildPackage, inputOf, parsePackage, readPackage, skillPrefix, writePackage,
} from "./skills";
import { TRIGGERS, type Visibility, type WorkflowInput, typeOf } from "./tipos";
import { validateDefinition } from "./validacao";

export const ESPACOS_SCHEMA = splitSql(schema);

/** O que os espaços precisam dos outros módulos (ligado pelo TenantDO). */
export type EspacosHooks = {
  /** Reprograma o alarme das execuções agendadas. */
  rearm(): Promise<void>;
};

/** O que uma execução recebe: os passos da SKILL lida agora na fonte. */
export type RunnableSkill = { definition: Definition; skill: { key: string; version: string } };

const SELECT = `SELECT e.*, w.skill_key, w.skill_version, w.visibility, w.owner_id AS skill_owner, w.trigger_type, w.event_type,
                       w.schedule_every_seconds, w.next_run_at, w.enabled
                FROM entities e JOIN workflows w ON w.entity_id = e.id`;

export class Espacos {
  constructor(
    private readonly c: TenantCore,
    private readonly registro: Registro,
    private readonly hooks: EspacosHooks,
  ) {}

  /**
   * Tenants de antes das SKILLs: troca a tabela antiga (com os passos dentro)
   * pela instalação. Sistema e capacidades passam a apontar para o catálogo;
   * os workflows próprios do tenant ficam em workflows_legacy até virarem SKILL
   * na primeira leitura, e então saem de lá.
   */
  migrate() {
    const cols = new Set(this.c.q("PRAGMA table_info(workflows)").map((r) => String(r.name)));
    if (!cols.has("scope")) return;
    const tid = this.c.tenantId ?? "";
    this.c.ctx.storage.transactionSync(() => {
      this.c.sql.exec("CREATE TABLE IF NOT EXISTS workflows_legacy (entity_id TEXT PRIMARY KEY, definition TEXT NOT NULL)");
      this.c.sql.exec("INSERT OR REPLACE INTO workflows_legacy SELECT entity_id, definition FROM workflows WHERE scope IN ('operation','personal')");
      this.c.sql.exec(ESPACOS_SCHEMA[0]!.replace("CREATE TABLE IF NOT EXISTS workflows", "CREATE TABLE workflows_v2"));
      this.c.sql.exec(
        `INSERT INTO workflows_v2 (entity_id, skill_key, skill_version, visibility, owner_id, trigger_type, event_type,
                                   schedule_every_seconds, next_run_at, enabled)
         SELECT w.entity_id,
                CASE w.scope WHEN 'system' THEN 'system/' || e.slug || '/' WHEN 'capability' THEN 'catalog/' || e.slug || '/'
                     ELSE 'tenants/' || ? || '/' || e.slug || '/' END,
                NULL,
                CASE w.scope WHEN 'system' THEN 'lab' WHEN 'personal' THEN 'private' ELSE 'admins' END,
                CASE WHEN w.scope = 'personal' THEN e.owner_id END,
                w.trigger_type, w.event_type, w.schedule_every_seconds, w.next_run_at, w.enabled
         FROM workflows w JOIN entities e ON e.id = w.entity_id`,
        tid,
      );
      this.c.sql.exec("DROP TABLE workflows");
      this.c.sql.exec("ALTER TABLE workflows_v2 RENAME TO workflows");
      for (const s of ESPACOS_SCHEMA.slice(1)) this.c.sql.exec(s);
    });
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
    const r = this.c.one(`${SELECT} WHERE e.id = ? OR (e.kind = 'workflow' AND e.slug = ?)`, ref, ref);
    if (!r) throw new HttpError(404, `workflow não encontrado: ${ref}`);
    return r;
  }

  /** Instalação do workflow neste tenant (para o conteúdo, use readSkill). */
  async getWorkflow(ref: string) {
    return describe(this.workflowRow(ref));
  }

  async listWorkflows(filter: { visibility?: string; owner?: string } = {}) {
    const f = typeof filter === "string" ? { visibility: filter } : filter;
    return this.c.q(
      `${SELECT} WHERE (? IS NULL OR w.visibility = ?) AND (? IS NULL OR w.owner_id = ?) ORDER BY w.visibility, e.slug`,
      f.visibility ?? null, f.visibility ?? null, f.owner ?? null, f.owner ?? null,
    ).map(describe);
  }

  /** Salva um workflow do tenant ou de usuário: grava a SKILL na fonte e instala. */
  async upsertWorkflow(w: WorkflowInput, _opts: { trusted?: boolean } = {}, actor = "api") {
    if (blank(w?.slug) || blank(w.name)) throw new HttpError(400, "slug e name são obrigatórios");
    const visibility = w.visibility ?? (blank(w.owner_id) ? "admins" : "private");
    if (!["admins", "members", "private"].includes(visibility))
      throw new HttpError(400, "visibility: admins, members ou private (workflows de sistema vêm do catálogo do Lab)");
    const existing = this.c.one(`${SELECT} WHERE e.kind = 'workflow' AND e.slug = ?`, w.slug);
    if (existing?.visibility === "lab")
      throw new HttpError(403, "workflows de sistema vêm do catálogo do Lab (skills/system) e não podem ser alterados no tenant");
    if (!blank(w.owner_id)) {
      const o = this.c.one("SELECT kind FROM entities WHERE id = ?", w.owner_id);
      if (o?.kind !== "person" && o?.kind !== "agent") throw new HttpError(400, "owner_id precisa ser uma pessoa ou um agente");
    }
    if (visibility === "private" && blank(w.owner_id)) throw new HttpError(400, "workflow private precisa de owner_id (pessoa ou agente)");
    const trigger = w.trigger_type ?? "manual";
    if (!(TRIGGERS as readonly string[]).includes(trigger)) throw new HttpError(400, "trigger_type: manual, schedule ou event");
    if (trigger === "schedule" && !(Number(w.schedule_every_seconds) >= 60))
      throw new HttpError(400, "trigger schedule precisa de schedule_every_seconds >= 60");
    if (trigger === "event" && blank(w.event_type)) throw new HttpError(400, "trigger event precisa de event_type");
    validateDefinition(w.definition);

    // Editar uma capacidade do catálogo cria a versão própria do tenant (com a origem); o catálogo não muda.
    const origin = existing?.skill_key?.startsWith("catalog/")
      ? `${existing.skill_key.slice(0, -1)}@${existing.skill_version ?? "?"}`
      : existing ? (await this.currentPackage(existing))?.meta.origin ?? null : null;
    const key = skillPrefix.tenant(this.tenant(), w.slug);
    const pkg = await this.writeSkill(key, {
      name: w.slug, title: w.name, description: w.description ?? "", visibility, trigger,
      eventType: trigger === "event" ? w.event_type : null,
      scheduleSeconds: trigger === "schedule" ? Number(w.schedule_every_seconds) : null,
      owner: blank(w.owner_id) ? null : w.owner_id!, origin, instructions: w.instructions, definition: w.definition,
    });
    return this.install(pkg, key, actor);
  }

  /**
   * Instala uma SKILL do catálogo neste tenant, apontando para ela (sem copiar).
   * Se o tenant tinha uma versão própria da capacidade, ela é apagada e o
   * tenant volta para a do catálogo.
   */
  async installSkill(source: string, actor = "system") {
    await ensureCatalog(this.c.env);
    const parts = source.split("/");
    const [space, name] = parts;
    if ((space !== "system" && space !== "catalog") || !name || parts.length !== 2)
      throw new HttpError(400, `origem de SKILL inválida: ${source} (use system/<nome> ou catalog/<nome>)`);
    const key = space === "system" ? skillPrefix.system(name) : skillPrefix.catalog(name);
    const pkg = await readPackage(this.bucket, key, validateDefinition);
    if (!pkg) throw new HttpError(404, `SKILL não existe no catálogo: ${source}`);
    const own = this.c.one(`${SELECT} WHERE e.kind = 'workflow' AND e.slug = ?`, name);
    if (own?.skill_key?.startsWith("tenants/")) await this.deleteSkill(own.skill_key);
    return this.install(pkg, key, actor);
  }

  /** Muda quem vê um workflow do tenant (promover um privado, restringir ou abrir). A SKILL é regravada na fonte. */
  async setVisibility(ref: string, visibility: Exclude<Visibility, "lab">, actor = "api") {
    const row = this.workflowRow(ref);
    if (row.visibility === "lab") throw new HttpError(403, "workflows de sistema não mudam de visibilidade no tenant");
    if (!row.skill_key.startsWith("tenants/"))
      throw new HttpError(409, "esta capacidade aponta para o catálogo; salve uma versão própria antes de mudar a visibilidade");
    const pkg = await this.currentPackage(row);
    if (!pkg) throw new HttpError(409, `a SKILL do workflow ${row.slug} não está no R2 (${row.skill_key})`);
    if (visibility === "private" && !pkg.meta.owner) throw new HttpError(400, "workflow sem dono não pode ser private");
    const promoted = pkg.meta.visibility === "private" && visibility !== "private";
    const input: SkillInput = { ...inputOf(pkg), visibility, origin: promoted ? `promoted:${pkg.meta.owner}` : pkg.meta.origin };
    const next = await this.writeSkill(row.skill_key, input);
    this.c.log("workflow.visibility_changed", row.id, { from: pkg.meta.visibility, to: visibility }, actor);
    return this.install(next, row.skill_key, actor, { keepState: true });
  }

  /** A SKILL que uma execução vai usar, lida agora na fonte. Se mudou, o índice acompanha. */
  async resolveForRun(row: Row): Promise<RunnableSkill> {
    const pkg = await this.currentPackage(row);
    if (!pkg) throw new HttpError(409, `a SKILL do workflow ${row.slug ?? row.id} não está no R2 (${row.skill_key})`);
    return { definition: pkg.definition, skill: { key: row.skill_key, version: pkg.version } };
  }

  /** A SKILL completa de um workflow, lida na fonte, para pessoas e agentes. */
  async readSkill(ref: string) {
    const row = this.workflowRow(ref);
    const pkg = await this.currentPackage(row);
    if (!pkg) throw new HttpError(409, `a SKILL do workflow ${row.slug ?? row.id} não está no R2 (${row.skill_key})`);
    return {
      workflow: row.slug ?? row.id,
      key: row.skill_key,
      version: pkg.version,
      name: pkg.skill.name,
      title: pkg.meta.title,
      description: pkg.skill.description,
      type: pkg.meta.type,
      visibility: pkg.meta.visibility,
      owner_id: pkg.meta.owner,
      origin: pkg.meta.origin,
      trigger: pkg.meta.trigger,
      event_type: pkg.meta.eventType,
      schedule_every_seconds: pkg.meta.scheduleSeconds,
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

  /**
   * Lê a SKILL na fonte. Se a versão mudou desde a última leitura, refaz o
   * índice (marcas e gatilho) e o nome da entidade. Workflow próprio de antes
   * das SKILLs vira SKILL aqui, uma vez.
   */
  private async currentPackage(row: Row): Promise<SkillPackage | null> {
    let pkg = await readPackage(this.bucket, row.skill_key, validateDefinition);
    if (!pkg && row.skill_key.startsWith("tenants/")) pkg = await this.adoptLegacy(row);
    if (!pkg && row.skill_key.startsWith("system/")) {
      await ensureCatalog(this.c.env);
      pkg = await readPackage(this.bucket, row.skill_key, validateDefinition);
    }
    if (pkg && pkg.version !== row.skill_version) {
      if (row.visibility === "lab" && pkg.meta.visibility !== "lab")
        throw new HttpError(400, `a SKILL ${row.skill_key} deixou de ser de sistema`);
      await this.install(pkg, row.skill_key, "skill:read", { keepState: true });
    }
    return pkg;
  }

  private async writeSkill(prefix: string, input: SkillInput): Promise<SkillPackage> {
    const files = buildPackage(input);
    const pkg = parsePackage(files.markdown, files.workflow, input.name, validateDefinition);
    await writePackage(this.bucket, prefix, files);
    return pkg;
  }

  private async deleteSkill(prefix: string) {
    const page = await this.bucket.list({ prefix });
    if (page.objects.length) await this.bucket.delete(page.objects.map((o) => o.key));
  }

  /** Registra (ou atualiza) a instalação e o índice a partir da SKILL lida. */
  private async install(pkg: SkillPackage, key: string, actor: string, opts: { keepState?: boolean } = {}) {
    const m = pkg.meta;
    const e = await this.registro.upsertEntity(
      {
        kind: "workflow", slug: pkg.skill.name, name: m.title, status: opts.keepState ? undefined : "active",
        owner_id: m.owner ?? undefined,
        // Só o apontamento: descrição, passos e marcas são lidos da SKILL.
        data: { skill: key, scope: null, description: null } as Record<string, unknown>,
      },
      actor,
    );
    const every = m.scheduleSeconds;
    this.c.sql.exec(
      `INSERT INTO workflows (entity_id, skill_key, skill_version, visibility, owner_id, trigger_type, event_type,
                              schedule_every_seconds, next_run_at, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT (entity_id) DO UPDATE SET
         skill_key = excluded.skill_key, skill_version = excluded.skill_version, visibility = excluded.visibility,
         owner_id = excluded.owner_id, trigger_type = excluded.trigger_type, event_type = excluded.event_type,
         schedule_every_seconds = excluded.schedule_every_seconds,
         next_run_at = CASE WHEN ? AND workflows.schedule_every_seconds IS excluded.schedule_every_seconds
                            THEN workflows.next_run_at ELSE excluded.next_run_at END,
         enabled = CASE WHEN ? THEN workflows.enabled ELSE 1 END`,
      e.id, key, pkg.version, m.visibility, m.owner, m.trigger, m.eventType, every, every ? Date.now() + every * 1000 : null,
      opts.keepState ? 1 : 0, opts.keepState ? 1 : 0,
    );
    if (actor !== "skill:read") this.c.log("workflow.installed", e.id, { skill: key, version: pkg.version }, actor);
    await this.hooks.rearm();
    return describe(this.workflowRow(e.id));
  }

  /** Workflow próprio de antes das SKILLs: grava a SKILL com os passos guardados e apaga a cópia antiga. */
  private async adoptLegacy(row: Row): Promise<SkillPackage | null> {
    const exists = this.c.one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workflows_legacy'");
    const legacy = exists ? this.c.one("SELECT definition FROM workflows_legacy WHERE entity_id = ?", row.id) : null;
    if (!legacy) return null;
    const pkg = await this.writeSkill(row.skill_key, {
      name: row.slug, title: row.name, description: (out(row)!.data?.description as string) ?? "", visibility: row.visibility,
      trigger: row.trigger_type, eventType: row.event_type, scheduleSeconds: row.schedule_every_seconds,
      owner: row.skill_owner ?? null, definition: JSON.parse(legacy.definition),
    });
    this.c.sql.exec("DELETE FROM workflows_legacy WHERE entity_id = ?", row.id);
    this.c.log("workflow.adopted", row.id, { skill: row.skill_key }, "skill:read");
    return pkg;
  }
}

/** Uma linha de instalação no formato das APIs. */
function describe(r: Row) {
  const e = out(r)!;
  return {
    id: e.id,
    kind: e.kind,
    slug: e.slug,
    name: e.name,
    status: e.status,
    owner_id: e.skill_owner ?? null,
    type: typeOf(e.visibility),
    visibility: e.visibility,
    skill_key: e.skill_key,
    skill_version: e.skill_version,
    trigger_type: e.trigger_type,
    event_type: e.event_type,
    schedule_every_seconds: e.schedule_every_seconds,
    next_run_at: e.next_run_at,
    enabled: e.enabled,
    created_at: e.created_at,
    updated_at: e.updated_at,
  };
}
