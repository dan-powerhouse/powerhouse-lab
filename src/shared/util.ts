// =====================================================================
// POWERHOUSE LAB · COMPARTILHADO
// Ambiente, erros, ids, respostas HTTP e o plano de controle (D1).
// Vocabulários de cada módulo ficam no próprio módulo.
// =====================================================================
import { type ErrorCode, ERRORS, codeForStatus, problem } from "./erros";
import { createHash, randomBytes } from "node:crypto";
import controlSql from "../../migrations/0001_control_plane.sql";
import labAdminsSql from "../../migrations/0002_lab_admins.sql";
import identitiesSql from "../../migrations/0003_identities.sql";
import type { TenantDO } from "../tenant/tenant-do";

/** Bindings e variáveis: `wrangler types` (worker-configuration.d.ts). Segredos: shared/segredos.d.ts. */
export type Env = Cloudflare.Env;

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

export type Tenant = { id: string; slug: string; name: string; status: string };

/**
 * Erro com status HTTP e, se quiser, um código do vocabulário (shared/erros.ts).
 * Status e código viajam na mensagem, `[404:TENANT_NOT_FOUND] texto`, para sobreviver ao RPC.
 */
export class HttpError extends Error {
  constructor(status: number, message: string, code?: ErrorCode) {
    super(`[${status}${code ? `:${code}` : ""}] ${message}`);
  }
}

/** Lê status, código e texto de um erro (local ou vindo por RPC). */
export function errorParts(err: unknown): { status: number; code: ErrorCode; detail: string } | null {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /\[(\d{3})(?::([A-Z_]+))?\] ([\s\S]*)$/.exec(msg);
  if (!m) return null;
  const status = Number(m[1]);
  const code = m[2] && m[2] in ERRORS ? (m[2] as ErrorCode) : codeForStatus(status);
  return { status, code, detail: m[3]! };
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
  controlPlane ??= env.DB.batch([...splitSql(controlSql), ...splitSql(labAdminsSql), ...splitSql(identitiesSql)].map((s) => env.DB.prepare(s)))
    .then(() => undefined)
    .catch((err) => {
      controlPlane = null;
      throw err;
    });
  return controlPlane;
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

/** Resposta de erro HTTP: Problem Details (RFC 9457) com o código do Lab. */
export function problemResponse(code: ErrorCode, detail?: string, status?: number, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  const body = problem(code, detail, status, extra);
  return new Response(JSON.stringify(body, null, 2), {
    status: body.status,
    headers: { "content-type": "application/problem+json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function errorResponse(err: unknown): Response {
  const parts = errorParts(err);
  if (parts) return problemResponse(parts.code, parts.detail, parts.status);
  console.error(err);
  return problemResponse("INTERNAL");
}

export const cleanError = (err: unknown) => errorParts(err)?.detail ?? (err instanceof Error ? err.message : String(err));
