// =====================================================================
// POWERHOUSE LAB · ENTRADA DO WORKER
// HTTP e MCP: acesso/api.ts (Hono + chanfana). Cron: acesso/admin.ts.
// Classes exportadas para o runtime: TenantDO e os dois Workflows.
// =====================================================================
import { processPending } from "./acesso/admin";
import { app } from "./acesso/api";
import { ensureCatalog } from "./espacos/catalogo";
import { AutomationWorkflow } from "./executor/automacao";
import { ProvisionTenantWorkflow } from "./executor/provisionamento";
import { type Env, ensureControlPlane } from "./shared/util";
import { TenantDO } from "./tenant/tenant-do";

export { TenantDO, ProvisionTenantWorkflow, AutomationWorkflow };
export { ROUTES } from "./acesso/api";

export default {
  fetch: app.fetch,
  async scheduled(_controller, env) {
    await Promise.all([ensureControlPlane(env), ensureCatalog(env)]);
    await processPending(env);
  },
} satisfies ExportedHandler<Env>;
