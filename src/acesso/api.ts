// =====================================================================
// POWERHOUSE LAB · APLICAÇÃO HTTP (Hono + chanfana)
// Hono: roteamento, CORS e tratamento de erro. chanfana: validação de
// entrada e /openapi.json (com a tela /docs). Workers Rate Limiting: limite
// de uso. Aqui só se monta o que já vem pronto, com as regras do Lab:
//   descoberta pública  → ./descoberta.ts
//   /me e /t/{tenant}   → ./http.ts (papéis: ./papeis.ts)
//   /admin              → ./admin.ts
//   /mcp                → ./mcp.ts
// =====================================================================
import { ApiException, fromHono } from "chanfana";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { codeForStatus } from "../shared/erros";
import { type Env, HttpError, errorResponse, problemResponse, sha256 } from "../shared/util";
import { adminRoutes, findTenant } from "./admin";
import { LAB_VERSION, publicRoutes } from "./descoberta";
import { type AppEnv, type LabRoute, type Mw, endpoint, honoPath } from "./endpoint";
import { authorizeTenant, bearer, personRoutes, requireAdmin, requirePerson, tenantRoutes } from "./http";
import { throughMcpGate } from "./mcp";
import { hookAuth, hookRoutes } from "./sinais";
import { isAdmin } from "./papeis";

const app = new Hono<AppEnv>();

// ---------------------------------------------------------------- válido para toda rota

/** Limite de uso nativo (binding RATE_LIMITER): 300 chamadas por minuto por token, ou por IP sem token. */
app.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS" || !c.env.RATE_LIMITER) return next();
  const token = bearer(c.req.raw);
  const key = token ? `t:${sha256(token).slice(0, 32)}` : `ip:${c.req.header("cf-connecting-ip") ?? "local"}`;
  const { success } = await c.env.RATE_LIMITER.limit({ key });
  if (!success) return problemResponse("RATE_LIMITED", "limite de 300 chamadas por minuto", 429, { "retry-after": "60" });
  return next();
});

const PUBLIC_PATHS = new Set([...publicRoutes.map((r) => r.path), "/openapi.json", "/docs"]);

/** CORS: rotas públicas para qualquer origem; rotas com login só para CORS_ORIGINS; /admin e /mcp para nenhuma. */
const corsByRoute = cors({
  origin: (origin, c) => {
    const path = new URL(c.req.url).pathname;
    if (PUBLIC_PATHS.has(path)) return "*";
    const list = ((c.env as Env).CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return list.includes(origin) ? origin : null;
  },
  allowMethods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: ["authorization", "content-type", "idempotency-key"],
  exposeHeaders: ["link", "retry-after", "x-skill-version"],
  maxAge: 600,
});
app.use("*", (c, next) => (c.req.path === "/mcp" || c.req.path.startsWith("/admin") ? next() : corsByRoute(c, next)));

/** Todo erro sai como Problem Details (RFC 9457), com o vocabulário de shared/erros.ts. */
app.onError(async (err) => {
  // Validação do chanfana: a resposta vem pronta ({errors: [{message, path}]}); vira Problem Details.
  if (err instanceof HTTPException) {
    const body = (await err.getResponse().clone().json().catch(() => null)) as { errors?: { message: string; path?: (string | number)[] }[] } | null;
    const detail = body?.errors?.map((e) => `${(e.path ?? []).map(String).filter((p) => !["body", "query", "params"].includes(p)).join(".") || "entrada"}: ${e.message}`).join("; ");
    return problemResponse(codeForStatus(err.status), detail || err.message, err.status);
  }
  if (err instanceof ZodError) {
    return problemResponse("INVALID", err.issues.map((i) => `${i.path.map(String).filter((p) => !["body", "query", "params"].includes(p)).join(".") || "entrada"}: ${i.message}`).join("; "));
  }
  if (err instanceof SyntaxError) return problemResponse("INVALID", "corpo JSON inválido");
  if (err instanceof ApiException) {
    const detail = err.buildResponse().map((e: any) => `${(e.path ?? []).join(".") || "entrada"}: ${e.message}`).join("; ");
    return problemResponse(err.status === 400 ? "INVALID" : "INTERNAL", detail || err.message, err.status === 400 ? 400 : 500);
  }
  return errorResponse(err);
});
app.notFound((c) => problemResponse("NOT_FOUND", `rota não encontrada: ${c.req.method} ${c.req.path} (veja /openapi.json)`));

// ---------------------------------------------------------------- MCP

app.all("/mcp", (c) => throughMcpGate(c.req.raw, c.env, c.executionCtx));

// ---------------------------------------------------------------- rotas com contrato (chanfana)

const openapi = fromHono(app, {
  openapi_url: "/openapi.json",
  docs_url: "/docs",
  redoc_url: null,
  openapiVersion: "3.1",
  raiseOnError: true,
  schema: {
    info: {
      title: "Powerhouse Lab",
      version: LAB_VERSION,
      description:
        "Registro multitenant de pessoas, agentes, máquinas, objetos, apps e workflows, com execução de workflows. " +
        "O mesmo backend atende o MCP (/mcp, para LLMs e agentes) e esta API HTTP (para apps e frontends). " +
        "Para se montar, um frontend lê GET /me. Erros: Problem Details (RFC 9457) com `code` estável. " +
        "Limite de uso por token ou IP: 429 com Retry-After.",
    },
    tags: [
      { name: "Descoberta", description: "Sem login: o que um frontend ou agente lê para se montar" },
      { name: "Eu", description: "Quem chama e o que pode fazer" },
      { name: "Tenant" }, { name: "Registro" }, { name: "Workflows" }, { name: "Eventos" }, { name: "Admin" },
      { name: "Sinais", description: "Avisos do mini-ID (Supabase) que acordam os tenants" },
    ],
  },
});
openapi.registry.registerComponent("securitySchemes", "miniId", {
  type: "http", scheme: "bearer", bearerFormat: "JWT",
  description: "Token do mini-ID (OAuth 2.1 com PKCE). O servidor de autorização está em /.well-known/oauth-protected-resource.",
});
openapi.registry.registerComponent("securitySchemes", "tenantToken", { type: "http", scheme: "bearer", description: "Token de app de um tenant (comando issue_token)" });
openapi.registry.registerComponent("securitySchemes", "hookToken", { type: "http", scheme: "bearer", description: "Secret MINI_ID_HOOK_SECRET, guardado também no Vault do mini-ID" });
openapi.registry.registerComponent("securitySchemes", "adminToken", { type: "http", scheme: "bearer", description: "Secret ADMIN_TOKEN do Worker" });

const adminAuth: Mw = (c, next) => {
  requireAdmin(c.req.raw, c.env);
  return next();
};
const personAuth: Mw = async (c, next) => {
  c.set("person", await requirePerson(c.req.raw, c.env));
  await next();
};
const tenantAuth: Mw = async (c, next) => {
  const tenant = await findTenant(c.env, c.req.param("tenant") ?? "");
  c.set("tenant", tenant);
  c.set("caller", await authorizeTenant(c.req.raw, c.env, tenant));
  await next();
};
const needAdmin: Mw = (c, next) => {
  if (!isAdmin(c.get("caller").role)) throw new HttpError(403, "seu papel neste tenant não permite isso");
  return next();
};

function register(r: LabRoute) {
  const path = honoPath(r.path);
  const mws: Mw[] =
    r.auth === "admin" ? [adminAuth]
    : r.auth === "person" ? [personAuth]
    : r.auth === "tenant" ? [tenantAuth, ...(r.need ? [needAdmin] : [])]
    : r.auth === "hook" ? [hookAuth]
    : [];
  const method = r.method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
  (openapi as any)[method](path, ...mws, endpoint(path, r));
}

/** Todas as rotas com contrato. O /openapi.json é gerado delas. */
export const ROUTES: LabRoute[] = [...publicRoutes, ...personRoutes, ...adminRoutes, ...tenantRoutes, ...hookRoutes];
ROUTES.forEach(register);

export { app };
