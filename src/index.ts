// =====================================================================
// POWERHOUSE LAB · ENTRADA DO WORKER
// Só roteamento e o que vale para toda rota (limite de uso, CORS, erros).
//   /mcp                     → acesso/mcp.ts (login mini-ID, papéis)
//   tabela de rotas HTTP     → acesso/rotas.ts, com as rotas de:
//     descoberta pública       acesso/descoberta.ts (+ /openapi.json)
//     /admin/...               acesso/admin.ts
//     /me e /t/{tenant}/...    acesso/http.ts (papéis: acesso/papeis.ts)
//   cron (a cada minuto)     → acesso/admin.ts (admin_commands)
// Classes exportadas para o runtime: TenantDO e os dois Workflows.
// =====================================================================
import { adminRoutes, findTenant, processPending } from "./acesso/admin";
import { publicRoutes } from "./acesso/descoberta";
import { authorizeTenant, bearer, personRoutes, requireAdmin, requirePerson, tenantRoutes } from "./acesso/http";
import { isAdmin } from "./acesso/papeis";
import { handleMcp } from "./acesso/mcp";
import { openapiDocument } from "./acesso/openapi";
import { type Caller, type Route, match, readInput } from "./acesso/rotas";
import { ensureCatalog } from "./espacos/catalogo";
import { AutomationWorkflow } from "./executor/automacao";
import { ProvisionTenantWorkflow } from "./executor/provisionamento";
import { type Env, HttpError, type Tenant, ensureControlPlane, errorResponse, json, problemResponse, sha256 } from "./shared/util";
import { TenantDO } from "./tenant/tenant-do";

export { TenantDO, ProvisionTenantWorkflow, AutomationWorkflow };

const openapiRoute: Route = {
  method: "GET", path: "/openapi.json", auth: "public", tag: "Descoberta", summary: "Este contrato (OpenAPI 3.1)",
  response: { description: "OpenAPI 3.1", contentType: "application/openapi+json" },
  handler: (c) => json(openapiDocument(ROUTES, c.env, c.url.origin), 200, { "content-type": "application/openapi+json", "cache-control": "public, max-age=300" }),
};

/** Todas as rotas HTTP. O roteador e o /openapi.json leem esta lista. */
export const ROUTES: Route[] = [...publicRoutes, openapiRoute, ...personRoutes, ...adminRoutes, ...tenantRoutes];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    let res: Response;
    try {
      if (req.method === "OPTIONS") return preflight(req, env, url);
      const limited = await rateLimit(req, env);
      if (limited) res = limited;
      else {
        await Promise.all([ensureControlPlane(env), ensureCatalog(env)]);
        res = await route(req, env, url);
      }
    } catch (err) {
      res = errorResponse(err);
    }
    return withCors(res, req, env, url);
  },
  async scheduled(_controller, env) {
    await Promise.all([ensureControlPlane(env), ensureCatalog(env)]);
    await processPending(env);
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === "/mcp") return handleMcp(req, env);

  const found = match(ROUTES, req.method, url.pathname);
  if (!found.route) {
    if (found.allowed?.length) {
      return problemResponse("METHOD_NOT_ALLOWED", `${req.method} ${url.pathname}`, 405, { allow: found.allowed.join(", ") });
    }
    throw new HttpError(404, `rota não encontrada: ${req.method} ${url.pathname} (veja /openapi.json)`);
  }
  const r = found.route;
  let tenant: Tenant | undefined;
  let caller: Caller | undefined;
  if (r.auth === "admin") requireAdmin(req, env);
  const person = r.auth === "person" ? await requirePerson(req, env) : undefined;
  if (r.auth === "tenant") {
    tenant = await findTenant(env, found.params.tenant!);
    caller = await authorizeTenant(req, env, tenant);
    if (r.need === "admin" && !isAdmin(caller.role)) throw new HttpError(403, "seu papel neste tenant não permite isso");
  }
  const { query, body } = await readInput(r, req, url);
  const res = await r.handler({ req, env, url, params: found.params, query, body, tenant, caller, person });
  return req.method === "HEAD" ? new Response(null, res) : res;
}

// ---------------------------------------------------------------- limite de uso

async function rateLimit(req: Request, env: Env): Promise<Response | null> {
  if (!env.RATE_LIMITER) return null;
  const token = bearer(req);
  const key = token ? `t:${sha256(token).slice(0, 32)}` : `ip:${req.headers.get("cf-connecting-ip") ?? "local"}`;
  const { success } = await env.RATE_LIMITER.limit({ key });
  return success ? null : problemResponse("RATE_LIMITED", "limite de 300 chamadas por minuto", 429, { "retry-after": "60" });
}

// ---------------------------------------------------------------- CORS

const PUBLIC_PATHS = new Set(ROUTES.filter((r) => r.auth === "public").map((r) => r.path));

/** Origem que pode ler a resposta: qualquer uma nas rotas públicas; a lista CORS_ORIGINS nas rotas com login. */
function allowedOrigin(req: Request, env: Env, url: URL): string | null {
  const origin = req.headers.get("origin");
  if (PUBLIC_PATHS.has(url.pathname)) return "*";
  if (!origin || url.pathname === "/mcp" || url.pathname.startsWith("/admin")) return null;
  const list = (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes(origin) ? origin : null;
}

function preflight(req: Request, env: Env, url: URL): Response {
  const allow = allowedOrigin(req, env, url);
  if (!allow) return new Response(null, { status: 204 });
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": allow,
      "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, idempotency-key",
      "access-control-max-age": "600",
      vary: "origin",
    },
  });
}

function withCors(res: Response, req: Request, env: Env, url: URL): Response {
  const allow = allowedOrigin(req, env, url);
  if (!allow) return res;
  const out = new Response(res.body, res);
  out.headers.set("access-control-allow-origin", allow);
  out.headers.set("access-control-expose-headers", "link, retry-after, x-skill-version");
  out.headers.append("vary", "origin");
  return out;
}
