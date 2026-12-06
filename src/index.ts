// =====================================================================
// POWERHOUSE LAB · ENTRADA DO WORKER
// Só roteamento. Cada rota chama o módulo responsável:
//   /mcp e /.well-known/oauth-protected-resource → acesso/mcp.ts, acesso/auth.ts
//   /admin/...                                    → acesso/admin.ts
//   /t/{tenant}/...                               → acesso/http.ts
//   cron (a cada minuto)                          → acesso/admin.ts (admin_commands)
// Classes exportadas para o runtime: TenantDO e os dois Workflows.
// =====================================================================
import { adminRoutes, findTenant, processPending } from "./acesso/admin";
import { protectedResourceMetadata } from "./acesso/auth";
import { authorizeTenant, requireAdmin, tenantRoutes } from "./acesso/http";
import { handleMcp } from "./acesso/mcp";
import { ensureCatalog } from "./espacos/catalogo";
import { AutomationWorkflow } from "./executor/automacao";
import { ProvisionTenantWorkflow } from "./executor/provisionamento";
import { type Env, HttpError, ensureControlPlane, errorResponse, json } from "./shared/util";
import { TenantDO } from "./tenant/tenant-do";

export { TenantDO, ProvisionTenantWorkflow, AutomationWorkflow };

export default {
  async fetch(req, env) {
    try {
      await Promise.all([ensureControlPlane(env), ensureCatalog(env)]);
      return await route(req, env);
    } catch (err) {
      return errorResponse(err);
    }
  },
  async scheduled(_controller, env) {
    await Promise.all([ensureControlPlane(env), ensureCatalog(env)]);
    await processPending(env);
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

  // MCP (login pelo mini-ID; papéis em lab_admins e memberships)
  if (url.pathname === "/mcp") return handleMcp(req, env);
  if (url.pathname.startsWith("/.well-known/oauth-protected-resource") && req.method === "GET") {
    return protectedResourceMetadata(env);
  }

  if (p.length === 0) {
    return json({
      service: "Powerhouse Lab",
      admin: "painel da Cloudflare → D1 → powerhouse-lab-control → Console (tabela admin_commands)",
      api: ["/admin/tenants", "/admin/directory", "/admin/commands", "/t/{tenant}/entities", "/t/{tenant}/workflows"],
    });
  }

  if (p[0] === "admin") {
    requireAdmin(req, env);
    return adminRoutes(req, env, p.slice(1), url);
  }

  if (p[0] === "t" && p[1]) {
    const tenant = await findTenant(env, p[1]);
    await authorizeTenant(req, env, tenant);
    return tenantRoutes(req, env, tenant, p.slice(2), url);
  }

  throw new HttpError(404, "rota não encontrada");
}
