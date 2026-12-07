// =====================================================================
// POWERHOUSE LAB · ROTAS HTTP COM HONO + CHANFANA
// Roteamento: Hono. Contrato, validação e /openapi.json: chanfana (da
// Cloudflare). Aqui fica só o atalho para declarar uma rota do Lab: quem
// pode chamar, o que recebe e o que faz. O resto é das bibliotecas.
// =====================================================================
import { type OpenAPIRouteSchema, OpenAPIRoute, contentJson } from "chanfana";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ERROR_CODES } from "../shared/erros";
import type { Env, Tenant } from "../shared/util";
import type { Person } from "./auth";
import type { Role } from "./papeis";

/** Quem chama uma rota de tenant: papel no tenant, ator gravado no log e, se for pessoa, o id do mini-ID. */
export type Caller = { role: Role; actor: string; sub: string | null };

export type AppEnv = { Bindings: Env; Variables: { tenant: Tenant; caller: Caller; person: Person } };
export type AppContext = Context<AppEnv>;

/**
 * Quem pode chamar:
 * - public: qualquer um, sem login;
 * - admin: secret ADMIN_TOKEN;
 * - tenant: token do mini-ID (vale o papel), token de app do tenant (admin do tenant) ou ADMIN_TOKEN;
 * - person: token do mini-ID;
 * - hook: só o mini-ID (secret MINI_ID_HOOK_SECRET).
 */
export type Auth = "public" | "admin" | "tenant" | "person" | "hook";

const SECURITY: Record<Auth, Record<string, string[]>[]> = {
  public: [],
  admin: [{ adminToken: [] }],
  tenant: [{ miniId: [] }, { tenantToken: [] }, { adminToken: [] }],
  person: [{ miniId: [] }],
  hook: [{ hookToken: [] }],
};

const AUTH_NOTE: Record<Auth, string> = {
  public: "Sem login.",
  admin: "Só com o secret ADMIN_TOKEN.",
  tenant: "Token do mini-ID (a resposta respeita o papel da pessoa no tenant), token de app do tenant (vale como admin do tenant) ou ADMIN_TOKEN.",
  person: "Token do mini-ID.",
  hook: "Só o mini-ID, com o secret MINI_ID_HOOK_SECRET.",
};

/** Problem Details (RFC 9457) com o código do Lab: o formato de todo erro. */
export const Problem = z.object({
  type: z.url(),
  title: z.string(),
  status: z.number().int(),
  code: z.enum(ERROR_CODES as [string, ...string[]]),
  detail: z.string().optional(),
  next_action: z.string().optional(),
}).meta({ id: "Problem", description: "Problem Details (RFC 9457) com o código estável do Lab" });

/** O que o handler recebe: o contexto do Hono e a entrada já validada pelo chanfana. */
export type Ctx = {
  c: AppContext;
  env: Env;
  req: Request;
  url: URL;
  params: Record<string, string>;
  query: Record<string, any>;
  body: any;
  tenant?: Tenant;
  caller?: Caller;
  person?: Person;
};

export type RouteDef = {
  auth: Auth;
  tag: string;
  summary: string;
  description?: string;
  /** Rotas de tenant que pedem papel de admin. Membro recebe 403 FORBIDDEN. */
  need?: "admin";
  body?: z.ZodType;
  /** Corpo pode faltar. */
  optionalBody?: boolean;
  /** Corpo binário (upload), lido pelo handler. */
  rawBody?: string;
  query?: z.ZodObject<any>;
  response?: { status?: number; description: string; contentType?: string };
  handler: (x: Ctx) => Promise<Response | object> | Response | object;
};

/** Monta a classe do chanfana para uma rota do Lab (path no formato do Hono: /t/:tenant/entities/:id). */
export function endpoint(path: string, def: RouteDef) {
  const names = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
  const ok = def.response ?? { description: "ok" };
  const status = ok.status ?? 200;
  const schema: OpenAPIRouteSchema = {
    tags: [def.tag],
    summary: def.summary,
    description: [def.description, AUTH_NOTE[def.auth], def.need === "admin" ? "Pede papel de admin no tenant." : ""].filter(Boolean).join("\n\n"),
    security: SECURITY[def.auth],
    request: {
      ...(names.length ? { params: z.object(Object.fromEntries(names.map((n) => [n, z.string().min(1)]))) } : {}),
      ...(def.query ? { query: def.query } : {}),
      ...(def.body ? { body: { ...contentJson(def.body), required: !def.optionalBody } } : {}),
      ...(def.rawBody ? { body: { content: { [def.rawBody]: { schema: z.string().meta({ format: "binary" }) } }, required: true } } : {}),
    },
    responses: {
      [String(status)]: ok.contentType && ok.contentType !== "application/json"
        ? { description: ok.description, content: { [ok.contentType]: { schema: z.string() } } }
        : { description: ok.description, ...contentJson(z.any()) },
      default: { description: "erro (Problem Details, RFC 9457)", content: { "application/problem+json": { schema: Problem } } },
    },
  };
  return class extends OpenAPIRoute {
    schema = schema;
    async handle(c: AppContext) {
      const data = def.body || def.query || names.length ? await this.getValidatedData<any>() : { params: {}, query: {}, body: undefined };
      const out = await def.handler({
        c, env: c.env, req: c.req.raw, url: new URL(c.req.url),
        params: data.params ?? {}, query: data.query ?? {}, body: def.body ? (data.body ?? {}) : undefined,
        tenant: c.get("tenant"), caller: c.get("caller"), person: c.get("person"),
      });
      return out instanceof Response ? out : c.json(out, status as any);
    }
  };
}

export type Mw = MiddlewareHandler<AppEnv>;

/** Uma rota do Lab: método, caminho (com {parâmetros}) e a definição. Os módulos exportam listas delas. */
export type LabRoute = RouteDef & { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string };

/** /t/{tenant}/entities/{id} → /t/:tenant/entities/:id (formato do Hono). */
export const honoPath = (path: string) => path.replace(/\{(\w+)\}/g, ":$1");
