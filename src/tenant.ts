import { DurableObject } from "cloudflare:workers";
import schema from "./tenant.sql";
import {
  ACTIONS, type CatalogRow, type Env, HttpError, KINDS, type Kind, SCOPES, STATUSES, type Scope,
  eventKey, newId, now, sha256, splitSql,
} from "./util";

const SCHEMA = splitSql(schema);
const PREFIX: Record<Kind, string> = {
  person: "per", agent: "agt", machine: "mch", object: "obj", app: "app", workflow: "wf",
};
const PREDICATE_RE = /^[a-z][a-z0-9_]{0,63}$/;

type Row = Record<string, any>;

export type EntityInput = {
  id?: string;
  kind?: Kind;
  slug?: string | null;
  name?: string;
  status?: string;
  owner_id?: string | null;
  data?: Record<string, unknown>;
};

export type WorkflowInput = {
  slug: string;
  name: string;
  scope: Scope;
  description?: string;
  owner_id?: string;
  trigger_type?: "manual" | "schedule" | "event";
  event_type?: string | null;
  schedule_every_seconds?: number | null;
  definition: { steps: Array<{ id: string; do: string; with?: unknown; if?: string }> };
};

const blank = (v: unknown) => v === undefined || v === null || v === "";
const parseJson = (s: unknown) => (typeof s === "string" ? JSON.parse(s) : s ?? null);
const out = (r: Row | null) => {
  if (!r) return null;
  const o: Row = { ...r };
  for (const k of ["data", "definition", "input", "output", "payload"]) if (k in o) o[k] = parseJson(o[k]);
  return o;
};

function validateDefinition(def: WorkflowInput["definition"]) {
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

/**
 * Um Durable Object por tenant. É a fonte da verdade do Registry daquele
 * tenant: entidades, relações, workflows, execuções e o log encadeado.
 * Escreve uma projeção no D1 (tabela directory) para busca global.
 */
export class TenantDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    for (const s of SCHEMA) this.sql.exec(s);
  }

  // ------------------------------------------------------------ helpers

  private q(query: string, ...binds: unknown[]): Row[] {
    return this.sql.exec(query, ...binds.map((b) => (b === undefined ? null : b))).toArray() as Row[];
  }

  private one(query: string, ...binds: unknown[]): Row | null {
    return this.q(query, ...binds)[0] ?? null;
  }

  private get tenantId(): string | null {
    return this.one("SELECT value FROM meta WHERE key = 'tenant_id'")?.value ?? null;
  }

  private mustEntity(id: string): Row {
    const r = this.one("SELECT * FROM entities WHERE id = ?", id);
    if (!r) throw new HttpError(404, `entidade não encontrada: ${id}`);
    return r;
  }

  private log(type: string, entityId: string | null, payload: unknown, actor: string) {
    const prev = this.one("SELECT hash FROM events ORDER BY seq DESC LIMIT 1")?.hash ?? "genesis";
    const at = now();
    const body = JSON.stringify(payload ?? {});
    const hash = sha256(`${prev}|${at}|${actor}|${type}|${entityId ?? ""}|${body}`);
    this.sql.exec(
      "INSERT INTO events (at, actor, type, entity_id, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
      at, actor, type, entityId, body, prev, hash,
    );
  }

  private async project(e: Row) {
    const tid = this.tenantId;
    if (!tid) return;
    try {
      await this.env.DB.prepare(
        `INSERT INTO directory (tenant_id, entity_id, kind, slug, name, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, entity_id) DO UPDATE SET
           kind = excluded.kind, slug = excluded.slug, name = excluded.name,
           status = excluded.status, updated_at = excluded.updated_at`,
      ).bind(tid, e.id, e.kind, e.slug ?? null, e.name, e.status, e.updated_at).run();
    } catch (err) {
      console.error("projeção no D1 falhou", err);
    }
  }

  private async rearm() {
    const r = this.one(
      `SELECT min(w.next_run_at) AS n FROM workflows w JOIN entities e ON e.id = w.entity_id
       WHERE w.trigger_type = 'schedule' AND w.enabled = 1 AND e.status = 'active'`,
    );
    if (r?.n) await this.ctx.storage.setAlarm(Number(r.n));
    else await this.ctx.storage.deleteAlarm();
  }

  // ------------------------------------------------------------ tenant

  async init(p: { tenantId: string; slug: string; name: string }) {
    const cur = this.tenantId;
    if (cur && cur !== p.tenantId) throw new HttpError(409, "este Durable Object já pertence a outro tenant");
    this.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('tenant_id', ?), ('slug', ?), ('name', ?)",
      p.tenantId, p.slug, p.name,
    );
    if (!cur) this.log("tenant.initialized", null, p, "system");
    return { tenantId: p.tenantId };
  }

  async snapshot(actor = "api") {
    const tid = this.tenantId;
    const at = now();
    const dump = {
      tenant_id: tid,
      at,
      entities: this.q("SELECT * FROM entities").map(out),
      relations: this.q("SELECT * FROM relations").map(out),
      workflows: this.q("SELECT * FROM workflows").map(out),
      runs: this.q("SELECT * FROM runs ORDER BY started_at DESC LIMIT 1000").map(out),
      events: this.q("SELECT * FROM events ORDER BY seq DESC LIMIT 5000").map(out),
    };
    const key = `tenants/${tid}/snapshots/${at.replace(/[:.]/g, "-")}.json`;
    await this.env.BLOBS.put(key, JSON.stringify(dump, null, 2), {
      httpMetadata: { contentType: "application/json" },
    });
    this.log("tenant.snapshot", null, { key }, actor);
    return { key, entities: dump.entities.length, relations: dump.relations.length };
  }

  // ------------------------------------------------------------ entidades

  async upsertEntity(input: EntityInput, actor = "api") {
    const slug = blank(input.slug) ? null : String(input.slug);
    const owner = blank(input.owner_id) ? null : String(input.owner_id);
    const status = blank(input.status) ? null : String(input.status);
    if (status && !(STATUSES as readonly string[]).includes(status))
      throw new HttpError(400, `status inválido: ${status} (use ${STATUSES.join(", ")})`);

    let cur: Row | null = null;
    if (!blank(input.id)) cur = this.mustEntity(String(input.id));
    else if (slug && input.kind) cur = this.one("SELECT * FROM entities WHERE kind = ? AND slug = ?", input.kind, slug);

    const kind = (cur?.kind ?? input.kind) as Kind;
    if (!KINDS.includes(kind)) throw new HttpError(400, `kind inválido: ${input.kind} (use ${KINDS.join(", ")})`);
    if (cur && input.kind && input.kind !== cur.kind)
      throw new HttpError(400, `a entidade ${cur.id} é ${cur.kind}, não ${input.kind}`);
    if (owner) this.mustEntity(owner);

    const data = JSON.stringify(input.data ?? {});
    const t = now();
    let id: string;
    if (cur) {
      id = cur.id;
      this.sql.exec(
        `UPDATE entities SET name = coalesce(?, name), slug = coalesce(?, slug), status = coalesce(?, status),
           owner_id = coalesce(?, owner_id), data = json_patch(data, ?), version = version + 1, updated_at = ?
         WHERE id = ?`,
        blank(input.name) ? null : String(input.name), slug, status, owner, data, t, id,
      );
    } else {
      if (blank(input.name)) throw new HttpError(400, "name é obrigatório");
      id = newId(PREFIX[kind]);
      this.sql.exec(
        `INSERT INTO entities (id, kind, slug, name, status, owner_id, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, json_patch('{}', ?), ?, ?)`,
        id, kind, slug, String(input.name), status ?? "active", owner, data, t, t,
      );
    }
    const row = this.mustEntity(id);
    this.log(`${kind}.${cur ? "updated" : "created"}`, id, { version: row.version, status: row.status }, actor);
    await this.project(row);
    return out(row)!;
  }

  async getEntity(id: string) {
    const e = out(this.mustEntity(id))!;
    const rel = `SELECT r.id, r.predicate, r.from_id, r.to_id, r.data, o.kind AS other_kind, o.name AS other_name
                 FROM relations r JOIN entities o ON o.id = `;
    return {
      ...e,
      relations: {
        out: this.q(`${rel} r.to_id WHERE r.from_id = ?`, id).map(out),
        in: this.q(`${rel} r.from_id WHERE r.to_id = ?`, id).map(out),
      },
    };
  }

  async listEntities(f: { kind?: string; status?: string; q?: string; limit?: string | number; after?: string } = {}) {
    const where: string[] = [];
    const b: unknown[] = [];
    if (f.kind) { where.push("kind = ?"); b.push(f.kind); }
    if (f.status) { where.push("status = ?"); b.push(f.status); } else where.push("status <> 'archived'");
    if (f.q) { where.push("(name LIKE ? OR slug LIKE ?)"); b.push(`%${f.q}%`, `%${f.q}%`); }
    if (f.after) { where.push("id > ?"); b.push(f.after); }
    const limit = Math.min(Math.max(Number(f.limit) || 50, 1), 500);
    const items = this.q(`SELECT * FROM entities WHERE ${where.join(" AND ")} ORDER BY id LIMIT ?`, ...b, limit).map(out);
    return { items, next: items.length === limit ? items[items.length - 1]!.id : null };
  }

  /**
   * Sincronização mini-ID → Lab. A pessoa usa o MESMO id do usuário no mini-ID
   * (UUID do Supabase), para identidade, operador e pessoa coincidirem.
   */
  async syncIdentityPerson(p: { id: string; email: string | null; name: string | null; event: "created" | "updated" | "deleted" }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.id)) throw new HttpError(400, "id do mini-ID inválido");
    const actor = "mini-id";
    const cur = this.one("SELECT * FROM entities WHERE id = ?", p.id);
    if (p.event === "deleted") {
      if (cur && cur.status !== "archived") return { action: "archived", entity: await this.archiveEntity(p.id, actor) };
      return { action: "noop" };
    }
    if (cur && cur.kind !== "person") throw new HttpError(409, `o id ${p.id} já é usado por um ${cur.kind}`);
    const name = p.name?.trim() || p.email?.split("@")[0] || "Pessoa";
    const data = JSON.stringify({ email: p.email, identity: { provider: "mini-id", user_id: p.id } });
    const t = now();
    // Pessoa cadastrada antes à mão com o mesmo e-mail: liga a identidade a ela em vez de duplicar.
    if (!cur && p.email) {
      const same = this.one(
        `SELECT * FROM entities WHERE kind = 'person' AND status <> 'archived'
           AND lower(json_extract(data, '$.email')) = lower(?) AND json_extract(data, '$.identity.user_id') IS NULL
         ORDER BY created_at LIMIT 1`,
        p.email,
      );
      if (same) {
        this.sql.exec("UPDATE entities SET data = json_patch(data, ?), version = version + 1, updated_at = ? WHERE id = ?",
          JSON.stringify({ identity: { provider: "mini-id", user_id: p.id } }), t, same.id);
        const row = this.mustEntity(same.id);
        this.log("person.identity_linked", same.id, { user_id: p.id }, actor);
        await this.project(row);
        return { action: "linked", entity: out(row)! };
      }
    }
    if (cur) {
      this.sql.exec(
        `UPDATE entities SET name = CASE WHEN ? THEN ? ELSE name END, data = json_patch(data, ?),
           status = CASE WHEN status = 'archived' THEN 'active' ELSE status END, version = version + 1, updated_at = ?
         WHERE id = ?`,
        p.name ? 1 : 0, name, data, t, p.id,
      );
    } else {
      this.sql.exec(
        "INSERT INTO entities (id, kind, slug, name, status, data, created_at, updated_at) VALUES (?, 'person', NULL, ?, 'active', json_patch('{}', ?), ?, ?)",
        p.id, name, data, t, t,
      );
    }
    const row = this.mustEntity(p.id);
    this.log(`person.identity_${cur ? "updated" : "created"}`, p.id, { version: row.version }, actor);
    await this.project(row);
    if (!cur) await this.emit("person.onboarded", { entity_id: p.id, source: "mini-id" }, actor);
    return { action: cur ? "updated" : "created", entity: out(row)! };
  }

  async archiveEntity(id: string, actor = "api") {
    const e = this.mustEntity(id);
    this.sql.exec("UPDATE entities SET status = 'archived', version = version + 1, updated_at = ? WHERE id = ?", now(), id);
    if (e.kind === "workflow") {
      this.sql.exec("UPDATE workflows SET enabled = 0 WHERE entity_id = ?", id);
      await this.rearm();
    }
    this.log(`${e.kind}.archived`, id, {}, actor);
    const row = this.mustEntity(id);
    await this.project(row);
    return out(row)!;
  }

  async setBlob(entityId: string, key: string, meta: Record<string, unknown>, actor = "api") {
    this.mustEntity(entityId);
    this.sql.exec(
      "UPDATE entities SET blob_key = ?, data = json_patch(data, ?), version = version + 1, updated_at = ? WHERE id = ?",
      key, JSON.stringify({ blob: meta }), now(), entityId,
    );
    this.log("blob.stored", entityId, { key, ...meta }, actor);
    return out(this.mustEntity(entityId))!;
  }

  // ------------------------------------------------------------ relações

  async relate(from: string, predicate: string, to: string, data: Record<string, unknown> = {}, actor = "api") {
    if (!PREDICATE_RE.test(predicate ?? "")) throw new HttpError(400, "predicate deve ser snake_case minúsculo (ex.: responde_a)");
    this.mustEntity(from);
    this.mustEntity(to);
    const r = this.one(
      `INSERT INTO relations (id, from_id, predicate, to_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (from_id, predicate, to_id) DO UPDATE SET data = excluded.data
       RETURNING *`,
      newId("rel"), from, predicate, to, JSON.stringify(data ?? {}), now(),
    );
    this.log("relation.created", from, { predicate, to }, actor);
    return out(r)!;
  }

  async unrelate(id: string, actor = "api") {
    const r = this.one("DELETE FROM relations WHERE id = ? RETURNING *", id);
    if (!r) throw new HttpError(404, `relação não encontrada: ${id}`);
    this.log("relation.deleted", r.from_id, { predicate: r.predicate, to: r.to_id }, actor);
    return out(r)!;
  }

  // ------------------------------------------------------------ workflows

  private workflowRow(ref: string): Row {
    const r = this.one(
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
    return this.q(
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
    const existing = this.one(
      "SELECT w.scope FROM workflows w JOIN entities e ON e.id = w.entity_id WHERE e.kind = 'workflow' AND e.slug = ?",
      w.slug,
    );
    const protectedScope = (s?: string) => s === "system" || s === "capability";
    if (!opts.trusted && (protectedScope(w.scope) || protectedScope(existing?.scope)))
      throw new HttpError(403, "workflows de sistema e capacidades vêm do catálogo no D1 (system_workflows / capabilities)");
    if (w.scope === "personal") {
      const o = blank(w.owner_id) ? null : this.one("SELECT kind FROM entities WHERE id = ?", w.owner_id);
      if (o?.kind !== "person") throw new HttpError(400, "workflow pessoal precisa de owner_id de uma pessoa");
    }
    const trigger = w.trigger_type ?? "manual";
    if (!["manual", "schedule", "event"].includes(trigger)) throw new HttpError(400, "trigger_type: manual, schedule ou event");
    if (trigger === "schedule" && !(Number(w.schedule_every_seconds) >= 60))
      throw new HttpError(400, "trigger schedule precisa de schedule_every_seconds >= 60");
    if (trigger === "event" && blank(w.event_type)) throw new HttpError(400, "trigger event precisa de event_type");
    validateDefinition(w.definition);

    const e = await this.upsertEntity(
      {
        kind: "workflow", slug: w.slug, name: w.name, status: "active", owner_id: w.owner_id,
        data: { scope: w.scope, description: w.description },
      },
      actor,
    );
    const every = trigger === "schedule" ? Number(w.schedule_every_seconds) : null;
    this.sql.exec(
      `INSERT INTO workflows (entity_id, scope, trigger_type, event_type, schedule_every_seconds, next_run_at, definition, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT (entity_id) DO UPDATE SET
         scope = excluded.scope, trigger_type = excluded.trigger_type, event_type = excluded.event_type,
         schedule_every_seconds = excluded.schedule_every_seconds, next_run_at = excluded.next_run_at,
         definition = excluded.definition, enabled = 1`,
      e.id, w.scope, trigger, trigger === "event" ? w.event_type : null, every,
      every ? Date.now() + every * 1000 : null, JSON.stringify(w.definition),
    );
    await this.rearm();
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
    this.sql.exec("UPDATE workflows SET enabled = 0 WHERE entity_id = ?", w.id);
    this.sql.exec("UPDATE entities SET status = 'suspended', version = version + 1, updated_at = ? WHERE id = ?", now(), w.id);
    this.log("workflow.disabled", w.id, {}, actor);
    await this.project(this.mustEntity(w.id));
    await this.rearm();
    return { workflow: w.slug ?? w.id, enabled: false };
  }

  // ------------------------------------------------------------ execuções

  async startRun(ref: string, input: Record<string, unknown> = {}, trigger = "api") {
    const w = this.workflowRow(ref);
    if (!w.enabled || w.status !== "active") throw new HttpError(409, `workflow ${w.slug ?? w.id} está desligado`);
    const runId = newId("run");
    this.sql.exec(
      "INSERT INTO runs (id, workflow_id, trigger, status, input, started_at) VALUES (?, ?, ?, 'running', ?, ?)",
      runId, w.id, trigger, JSON.stringify(input ?? {}), now(),
    );
    try {
      await this.env.AUTOMATION.create({
        id: runId,
        params: { tenantId: this.tenantId, workflowId: w.id, runId, input: input ?? {} },
      });
    } catch (err) {
      this.sql.exec("UPDATE runs SET status = 'error', output = ?, finished_at = ? WHERE id = ?",
        JSON.stringify({ error: String(err) }), now(), runId);
      throw err;
    }
    this.log("run.started", w.id, { run_id: runId, trigger }, trigger);
    return { run_id: runId, workflow: w.slug ?? w.id };
  }

  async registerWait(runId: string, eventType: string) {
    this.sql.exec("INSERT OR IGNORE INTO waits (run_id, event_type, created_at) VALUES (?, ?, ?)", runId, eventType, now());
    this.sql.exec("UPDATE runs SET status = 'waiting' WHERE id = ?", runId);
    return true;
  }

  /** Tipos de evento (normalizados) que a execução está esperando. */
  async waitsOf(runId: string): Promise<string[]> {
    return this.q("SELECT event_type FROM waits WHERE run_id = ? ORDER BY created_at", runId).map((r) => String(r.event_type));
  }

  async finishRun(runId: string, status: "done" | "error", output: unknown) {
    this.sql.exec("UPDATE runs SET status = ?, output = ?, finished_at = ? WHERE id = ?",
      status, JSON.stringify(output ?? null), now(), runId);
    this.sql.exec("DELETE FROM waits WHERE run_id = ?", runId);
    const r = this.one("SELECT workflow_id FROM runs WHERE id = ?", runId);
    this.log(`run.${status}`, r?.workflow_id ?? null, { run_id: runId }, `run:${runId}`);
    return true;
  }

  async getRun(runId: string) {
    const r = this.one(
      "SELECT r.*, e.slug AS workflow_slug FROM runs r JOIN entities e ON e.id = r.workflow_id WHERE r.id = ?",
      runId,
    );
    if (!r) throw new HttpError(404, `execução não encontrada: ${runId}`);
    return out(r)!;
  }

  async listRuns(limit: string | number = 50) {
    return this.q(
      `SELECT r.*, e.slug AS workflow_slug FROM runs r JOIN entities e ON e.id = r.workflow_id
       ORDER BY r.started_at DESC LIMIT ?`,
      Math.min(Number(limit) || 50, 500),
    ).map(out);
  }

  // ------------------------------------------------------------ eventos

  async emit(type: string, payload: Record<string, unknown> = {}, actor = "api") {
    if (blank(type)) throw new HttpError(400, "type é obrigatório");
    const entityId = typeof payload?.entity_id === "string" ? payload.entity_id : null;
    this.log(type, entityId, payload, actor);

    // 1) workflows disparados por este evento (sem disparar a si mesmo)
    const origin = actor.startsWith("run:") ? this.one("SELECT workflow_id FROM runs WHERE id = ?", actor.slice(4))?.workflow_id : null;
    const started: unknown[] = [];
    const listeners = this.q(
      `SELECT w.entity_id FROM workflows w JOIN entities e ON e.id = w.entity_id
       WHERE w.trigger_type = 'event' AND w.event_type = ? AND w.enabled = 1 AND e.status = 'active'`,
      type,
    );
    for (const l of listeners) {
      if (l.entity_id === origin) continue;
      started.push(await this.startRun(l.entity_id, { event: { type, payload } }, `event:${type}`));
    }

    // 2) execuções paradas em wait_for_event
    const key = eventKey(type);
    const waits = this.q("SELECT run_id FROM waits WHERE event_type = ?", key);
    for (const w of waits) {
      try {
        const instance = await this.env.AUTOMATION.get(w.run_id);
        await instance.sendEvent({ type: key, payload });
      } catch (err) {
        console.error("sendEvent falhou", w.run_id, err);
      }
      this.sql.exec("DELETE FROM waits WHERE run_id = ? AND event_type = ?", w.run_id, key);
      this.sql.exec("UPDATE runs SET status = 'running' WHERE id = ? AND status = 'waiting'", w.run_id);
    }
    return { type, started, delivered: waits.length };
  }

  async events(limit: string | number = 100, entityId?: string) {
    return this.q(
      "SELECT * FROM events WHERE (? IS NULL OR entity_id = ?) ORDER BY seq DESC LIMIT ?",
      entityId ?? null, entityId ?? null, Math.min(Number(limit) || 100, 1000),
    ).map(out);
  }

  async verifyLog() {
    let prev = "genesis";
    let n = 0;
    for (const e of this.q("SELECT * FROM events ORDER BY seq")) {
      const h = sha256(`${prev}|${e.at}|${e.actor}|${e.type}|${e.entity_id ?? ""}|${e.payload}`);
      if (e.prev_hash !== prev || e.hash !== h) return { ok: false, broken_at_seq: e.seq };
      prev = e.hash;
      n++;
    }
    return { ok: true, events: n, head: prev };
  }

  // ------------------------------------------------------------ agenda

  async alarm() {
    const t = Date.now();
    const due = this.q(
      `SELECT w.entity_id, w.schedule_every_seconds FROM workflows w JOIN entities e ON e.id = w.entity_id
       WHERE w.trigger_type = 'schedule' AND w.enabled = 1 AND e.status = 'active' AND w.next_run_at <= ?`,
      t,
    );
    for (const w of due) {
      try {
        await this.startRun(w.entity_id, {}, "schedule");
      } catch (err) {
        console.error("execução agendada falhou", w.entity_id, err);
      }
      this.sql.exec("UPDATE workflows SET next_run_at = ? WHERE entity_id = ?", t + Number(w.schedule_every_seconds) * 1000, w.entity_id);
    }
    await this.rearm();
  }
}
