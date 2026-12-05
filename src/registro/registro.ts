// =====================================================================
// POWERHOUSE LAB · REGISTRO DE ENTIDADES
// Pessoas, agentes, máquinas, objetos, apps e workflows (uma tabela só) e
// as relações entre eles. Dono das tabelas: entities, relations.
// =====================================================================
import schema from "./schema.sql";
import { type Row, type TenantCore, blank, out } from "../tenant/core";
import { HttpError, newId, now, splitSql } from "../shared/util";
import { type EntityInput, type IdentityEvent, KINDS, type Kind, PREDICATE_RE, PREFIX, STATUSES } from "./tipos";

export const REGISTRO_SCHEMA = splitSql(schema);

/** O que o registro precisa dos outros módulos (ligado pelo TenantDO). */
export type RegistroHooks = {
  /** Uma entidade workflow foi arquivada: o espaço de workflows desliga a definição. */
  workflowArchived(id: string): Promise<void>;
  /** Publica um evento (log + gatilhos + esperas). */
  emit(type: string, payload: Record<string, unknown>, actor: string): Promise<unknown>;
};

export class Registro {
  constructor(private readonly c: TenantCore, private readonly hooks: RegistroHooks) {}

  mustEntity(id: string): Row {
    const r = this.c.one("SELECT * FROM entities WHERE id = ?", id);
    if (!r) throw new HttpError(404, `entidade não encontrada: ${id}`);
    return r;
  }

  async upsertEntity(input: EntityInput, actor = "api") {
    const slug = blank(input.slug) ? null : String(input.slug);
    const owner = blank(input.owner_id) ? null : String(input.owner_id);
    const status = blank(input.status) ? null : String(input.status);
    if (status && !(STATUSES as readonly string[]).includes(status))
      throw new HttpError(400, `status inválido: ${status} (use ${STATUSES.join(", ")})`);

    let cur: Row | null = null;
    if (!blank(input.id)) cur = this.mustEntity(String(input.id));
    else if (slug && input.kind) cur = this.c.one("SELECT * FROM entities WHERE kind = ? AND slug = ?", input.kind, slug);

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
      this.c.sql.exec(
        `UPDATE entities SET name = coalesce(?, name), slug = coalesce(?, slug), status = coalesce(?, status),
           owner_id = coalesce(?, owner_id), data = json_patch(data, ?), version = version + 1, updated_at = ?
         WHERE id = ?`,
        blank(input.name) ? null : String(input.name), slug, status, owner, data, t, id,
      );
    } else {
      if (blank(input.name)) throw new HttpError(400, "name é obrigatório");
      id = newId(PREFIX[kind]);
      this.c.sql.exec(
        `INSERT INTO entities (id, kind, slug, name, status, owner_id, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, json_patch('{}', ?), ?, ?)`,
        id, kind, slug, String(input.name), status ?? "active", owner, data, t, t,
      );
    }
    const row = this.mustEntity(id);
    this.c.log(`${kind}.${cur ? "updated" : "created"}`, id, { version: row.version, status: row.status }, actor);
    await this.c.project(row);
    return out(row)!;
  }

  async getEntity(id: string) {
    const e = out(this.mustEntity(id))!;
    const rel = `SELECT r.id, r.predicate, r.from_id, r.to_id, r.data, o.kind AS other_kind, o.name AS other_name
                 FROM relations r JOIN entities o ON o.id = `;
    return {
      ...e,
      relations: {
        out: this.c.q(`${rel} r.to_id WHERE r.from_id = ?`, id).map(out),
        in: this.c.q(`${rel} r.from_id WHERE r.to_id = ?`, id).map(out),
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
    const items = this.c.q(`SELECT * FROM entities WHERE ${where.join(" AND ")} ORDER BY id LIMIT ?`, ...b, limit).map(out);
    return { items, next: items.length === limit ? items[items.length - 1]!.id : null };
  }

  /**
   * Sincronização mini-ID → Lab. A pessoa usa o MESMO id do usuário no mini-ID
   * (UUID do Supabase), para identidade, operador e pessoa coincidirem.
   */
  async syncIdentityPerson(p: IdentityEvent) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.id)) throw new HttpError(400, "id do mini-ID inválido");
    const actor = "mini-id";
    const cur = this.c.one("SELECT * FROM entities WHERE id = ?", p.id);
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
      const same = this.c.one(
        `SELECT * FROM entities WHERE kind = 'person' AND status <> 'archived'
           AND lower(json_extract(data, '$.email')) = lower(?) AND json_extract(data, '$.identity.user_id') IS NULL
         ORDER BY created_at LIMIT 1`,
        p.email,
      );
      if (same) {
        this.c.sql.exec("UPDATE entities SET data = json_patch(data, ?), version = version + 1, updated_at = ? WHERE id = ?",
          JSON.stringify({ identity: { provider: "mini-id", user_id: p.id } }), t, same.id);
        const row = this.mustEntity(same.id);
        this.c.log("person.identity_linked", same.id, { user_id: p.id }, actor);
        await this.c.project(row);
        return { action: "linked", entity: out(row)! };
      }
    }
    if (cur) {
      this.c.sql.exec(
        `UPDATE entities SET name = CASE WHEN ? THEN ? ELSE name END, data = json_patch(data, ?),
           status = CASE WHEN status = 'archived' THEN 'active' ELSE status END, version = version + 1, updated_at = ?
         WHERE id = ?`,
        p.name ? 1 : 0, name, data, t, p.id,
      );
    } else {
      this.c.sql.exec(
        "INSERT INTO entities (id, kind, slug, name, status, data, created_at, updated_at) VALUES (?, 'person', NULL, ?, 'active', json_patch('{}', ?), ?, ?)",
        p.id, name, data, t, t,
      );
    }
    const row = this.mustEntity(p.id);
    this.c.log(`person.identity_${cur ? "updated" : "created"}`, p.id, { version: row.version }, actor);
    await this.c.project(row);
    if (!cur) await this.hooks.emit("person.onboarded", { entity_id: p.id, source: "mini-id" }, actor);
    return { action: cur ? "updated" : "created", entity: out(row)! };
  }

  async archiveEntity(id: string, actor = "api") {
    const e = this.mustEntity(id);
    this.c.sql.exec("UPDATE entities SET status = 'archived', version = version + 1, updated_at = ? WHERE id = ?", now(), id);
    if (e.kind === "workflow") await this.hooks.workflowArchived(id);
    this.c.log(`${e.kind}.archived`, id, {}, actor);
    const row = this.mustEntity(id);
    await this.c.project(row);
    return out(row)!;
  }

  async setBlob(entityId: string, key: string, meta: Record<string, unknown>, actor = "api") {
    this.mustEntity(entityId);
    this.c.sql.exec(
      "UPDATE entities SET blob_key = ?, data = json_patch(data, ?), version = version + 1, updated_at = ? WHERE id = ?",
      key, JSON.stringify({ blob: meta }), now(), entityId,
    );
    this.c.log("blob.stored", entityId, { key, ...meta }, actor);
    return out(this.mustEntity(entityId))!;
  }

  // ------------------------------------------------------------ relações

  async relate(from: string, predicate: string, to: string, data: Record<string, unknown> = {}, actor = "api") {
    if (!PREDICATE_RE.test(predicate ?? "")) throw new HttpError(400, "predicate deve ser snake_case minúsculo (ex.: responde_a)");
    this.mustEntity(from);
    this.mustEntity(to);
    const r = this.c.one(
      `INSERT INTO relations (id, from_id, predicate, to_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (from_id, predicate, to_id) DO UPDATE SET data = excluded.data
       RETURNING *`,
      newId("rel"), from, predicate, to, JSON.stringify(data ?? {}), now(),
    );
    this.c.log("relation.created", from, { predicate, to }, actor);
    return out(r)!;
  }

  async unrelate(id: string, actor = "api") {
    const r = this.c.one("DELETE FROM relations WHERE id = ? RETURNING *", id);
    if (!r) throw new HttpError(404, `relação não encontrada: ${id}`);
    this.c.log("relation.deleted", r.from_id, { predicate: r.predicate, to: r.to_id }, actor);
    return out(r)!;
  }
}
