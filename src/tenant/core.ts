// =====================================================================
// POWERHOUSE LAB · NÚCLEO DO TENANT
// O que todos os módulos do TenantDO usam: o SQLite do objeto, o log
// encadeado por hash e a projeção das entidades no diretório do D1.
// =====================================================================
import { type Env, now, sha256 } from "../shared/util";

export type Row = Record<string, any>;

export const blank = (v: unknown) => v === undefined || v === null || v === "";
const parseJson = (s: unknown) => (typeof s === "string" ? JSON.parse(s) : s ?? null);

/** Linha do SQLite → objeto, com as colunas JSON já lidas. */
export const out = (r: Row | null) => {
  if (!r) return null;
  const o: Row = { ...r };
  for (const k of ["data", "definition", "input", "output", "payload"]) if (k in o) o[k] = parseJson(o[k]);
  return o;
};

export class TenantCore {
  readonly sql: SqlStorage;

  constructor(readonly ctx: DurableObjectState, readonly env: Env) {
    this.sql = ctx.storage.sql;
  }

  /** Aplica um schema (idempotente: só CREATE ... IF NOT EXISTS). */
  apply(statements: string[]) {
    for (const s of statements) this.sql.exec(s);
  }

  q(query: string, ...binds: unknown[]): Row[] {
    return this.sql.exec(query, ...binds.map((b) => (b === undefined ? null : b))).toArray() as Row[];
  }

  one(query: string, ...binds: unknown[]): Row | null {
    return this.q(query, ...binds)[0] ?? null;
  }

  get tenantId(): string | null {
    return this.one("SELECT value FROM meta WHERE key = 'tenant_id'")?.value ?? null;
  }

  // ------------------------------------------------------------ log encadeado

  log(type: string, entityId: string | null, payload: unknown, actor: string) {
    const prev = this.one("SELECT hash FROM events ORDER BY seq DESC LIMIT 1")?.hash ?? "genesis";
    const at = now();
    const body = JSON.stringify(payload ?? {});
    const hash = sha256(`${prev}|${at}|${actor}|${type}|${entityId ?? ""}|${body}`);
    this.sql.exec(
      "INSERT INTO events (at, actor, type, entity_id, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
      at, actor, type, entityId, body, prev, hash,
    );
  }

  events(limit: string | number = 100, entityId?: string) {
    return this.q(
      "SELECT * FROM events WHERE (? IS NULL OR entity_id = ?) ORDER BY seq DESC LIMIT ?",
      entityId ?? null, entityId ?? null, Math.min(Number(limit) || 100, 1000),
    ).map(out);
  }

  verifyLog() {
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

  // ------------------------------------------------------------ diretório (D1)

  /** Projeção da entidade na tabela directory do D1, para busca global. Falha não interrompe. */
  async project(e: Row) {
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
}
