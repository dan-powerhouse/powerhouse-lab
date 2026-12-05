// =====================================================================
// POWERHOUSE LAB · COMPARTILHADO
// Ambiente, erros, ids, respostas HTTP e o plano de controle (D1).
// Vocabulários de cada módulo ficam no próprio módulo.
// =====================================================================
import { createHash, randomBytes } from "node:crypto";
import controlSql from "../../migrations/0001_control_plane.sql";
import operatorsSql from "../../migrations/0002_operators.sql";
import identitiesSql from "../../migrations/0003_identities.sql";
import type { TenantDO } from "../tenant/tenant-do";

export interface Env {
  DB: D1Database;
  BLOBS: R2Bucket;
  TENANT: DurableObjectNamespace<TenantDO>;
  PROVISION: Workflow;
  AUTOMATION: Workflow;
  ADMIN_TOKEN?: string;
  /** MCP: endereço público do endpoint (tem que ser igual ao que se cola no Claude). */
  MCP_RESOURCE_URL: string;
  /** MCP: emissor dos tokens (Supabase Auth do projeto). */
  AUTH_ISSUER: string;
  /** MCP: client_id do cliente OAuth "Claude — Powerhouse Lab" no Supabase. Vazio = MCP recusa tudo. */
  AUTH_CLIENT_ID?: string;
  /** MCP: audiência esperada (padrão do Supabase: "authenticated"). */
  AUTH_AUDIENCE?: string;
  /** MCP: só para teste local; em produção usa <AUTH_ISSUER>/.well-known/jwks.json. */
  AUTH_JWKS_URL?: string;
  /** Convites: endereço do mini-ID (POST <MINI_ID_URL>/api/invite). */
  MINI_ID_URL: string;
  /** Convites: token do Lab no mini-ID (segredo, igual no Worker mini-identity). Sem ele, invite fica desligado. */
  LAB_INVITE_TOKEN?: string;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

export type CatalogRow = {
  slug: string;
  name: string;
  description: string | null;
  trigger_type: "manual" | "schedule" | "event";
  event_type: string | null;
  schedule_every_seconds: number | null;
  definition: string;
};

export type Tenant = { id: string; slug: string; name: string; status: string };

/** Erro com status HTTP. O status viaja na mensagem para sobreviver ao RPC. */
export class HttpError extends Error {
  constructor(status: number, message: string) {
    super(`[${status}] ${message}`);
  }
}

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${randomBytes(8).toString("hex")}`;
export const newToken = () => `rg_${randomBytes(32).toString("base64url")}`;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Nome de evento aceito por Workflows.waitForEvent / sendEvent. */
export const eventKey = (type: string) => String(type).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);

export function splitSql(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Stub RPC do Durable Object do tenant (tipado de forma simples: cada método devolve Promise<any>). */
type TenantApi = {
  [K in keyof TenantDO]: TenantDO[K] extends (...a: infer A) => any ? (...a: A) => Promise<any> : never;
};
export const tenantStub = (env: Env, tenantId: string) =>
  env.TENANT.get(env.TENANT.idFromName(tenantId)) as unknown as TenantApi;

let controlPlane: Promise<void> | null = null;
/** Aplica o schema do D1 uma vez por isolate (idempotente). */
export function ensureControlPlane(env: Env): Promise<void> {
  controlPlane ??= env.DB.batch([...splitSql(controlSql), ...splitSql(operatorsSql), ...splitSql(identitiesSql)].map((s) => env.DB.prepare(s)))
    .then(() => undefined)
    .catch((err) => {
      controlPlane = null;
      throw err;
    });
  return controlPlane;
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

export function errorResponse(err: unknown): Response {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /\[(\d{3})\] ([\s\S]*)$/.exec(msg);
  if (m) return json({ error: m[2] }, Number(m[1]));
  console.error(err);
  return json({ error: "erro interno", detail: msg }, 500);
}

export const cleanError = (err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/^.*?\[\d{3}\] /s, "");
};
