// =====================================================================
// POWERHOUSE LAB · PROVISIONAMENTO DE TENANT (workflow de sistema)
// Cria o tenant no D1, o Durable Object, instala o catálogo e ativa.
// =====================================================================

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { type CatalogRow, type Env, SLUG_RE, ensureControlPlane, newId, tenantStub } from "../shared/util";

export type ProvisionParams = { slug: string; name: string; owner_email?: string; owner_name?: string };

export class ProvisionTenantWorkflow extends WorkflowEntrypoint<Env, ProvisionParams> {
  async run(event: WorkflowEvent<ProvisionParams>, step: WorkflowStep) {
    const { slug, name, owner_email, owner_name } = event.payload;
    const db = this.env.DB;

    await step.do("preparar plano de controle (D1)", async () => {
      await ensureControlPlane(this.env);
      return true;
    });

    const tenantId = await step.do("registrar tenant no D1", async () => {
      if (!SLUG_RE.test(slug ?? "")) throw new NonRetryableError(`slug inválido: ${slug} (a-z, 0-9 e hífen)`);
      if (!name) throw new NonRetryableError("name é obrigatório");
      const found = await db.prepare("SELECT id FROM tenants WHERE slug = ?").bind(slug).first<string>("id");
      if (found) return found;
      const id = newId("tnt");
      await db.prepare("INSERT INTO tenants (id, slug, name, owner_email) VALUES (?, ?, ?, ?)")
        .bind(id, slug, name, owner_email ?? null).run();
      return id;
    });

    const tenant = tenantStub(this.env, tenantId);

    await step.do("criar Durable Object do tenant", async () => {
      await tenant.init({ tenantId, slug, name });
      return true;
    });

    await step.do("instalar workflows de sistema", async () => {
      const { results } = await db.prepare("SELECT * FROM system_workflows").all<CatalogRow>();
      for (const r of results) await tenant.installFromCatalog(r, "system");
      return results.map((r) => r.slug);
    });

    await step.do("conceder capacidades padrão", async () => {
      const { results } = await db.prepare("SELECT * FROM capabilities WHERE is_default = 1").all<CatalogRow>();
      for (const r of results) {
        await db.prepare(
          `INSERT INTO tenant_capabilities (tenant_id, capability_slug) VALUES (?, ?)
           ON CONFLICT (tenant_id, capability_slug) DO UPDATE SET revoked_at = NULL`,
        ).bind(tenantId, r.slug).run();
        await tenant.installFromCatalog(r, "capability");
      }
      return results.map((r) => r.slug);
    });

    await step.do("criar espaço no R2", async () => {
      const key = `tenants/${tenantId}/manifest.json`;
      await this.env.BLOBS.put(key, JSON.stringify({ tenant_id: tenantId, slug, name, created_at: new Date().toISOString() }, null, 2), {
        httpMetadata: { contentType: "application/json" },
      });
      return key;
    });

    if (owner_email) {
      await step.do("cadastrar dono (onboard-person)", async () =>
        tenant.startRun("onboard-person", { name: owner_name || owner_email, email: owner_email, role: "owner" }, "system:provision"),
      );
    }

    await step.do("ativar tenant", async () => {
      await db.prepare(
        "UPDATE tenants SET status = 'active', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND status = 'provisioning'",
      ).bind(tenantId).run();
      return true;
    });

    await step.do("anunciar tenant.provisioned", async () =>
      tenant.emit("tenant.provisioned", { tenant_id: tenantId, slug }, "system"),
    );

    return { tenant_id: tenantId, slug };
  }
}
