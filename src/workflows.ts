import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { type CatalogRow, type Env, SLUG_RE, ensureControlPlane, eventKey, newId, tenantStub } from "./util";

// =====================================================================
// 1) WORKFLOW DE SISTEMA: provisiona um tenant do zero
// =====================================================================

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

// =====================================================================
// 2) MOTOR DE AUTOMAÇÃO: executa qualquer workflow declarado em JSON
//    (sistema, capacidade, funcionamento ou pessoal)
// =====================================================================

type Step = { id: string; do: string; with?: unknown; if?: string; retries?: number };
type RunParams = { tenantId: string; workflowId: string; runId: string; input: Record<string, unknown> };
type Ctx = { input: unknown; tenant: { id: string }; run: { id: string }; steps: Record<string, unknown> };

const WHOLE = /^\{\{\s*([\w.]+)\s*\}\}$/;
const ANY = /\{\{\s*([\w.]+)\s*\}\}/g;

const lookup = (path: string, ctx: Ctx) =>
  path.split(".").reduce<any>((o, k) => (o == null ? undefined : o[k]), ctx);

/** Troca {{input.x}}, {{steps.id.campo}}, {{tenant.id}}, {{run.id}}. */
export function render(v: unknown, ctx: Ctx): any {
  if (typeof v === "string") {
    const m = WHOLE.exec(v);
    if (m) return lookup(m[1]!, ctx);
    return v.replace(ANY, (_, p: string) => {
      const x = lookup(p, ctx);
      return x == null ? "" : typeof x === "object" ? JSON.stringify(x) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => render(x, ctx));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, render(x, ctx)]));
  return v;
}

const truthy = (v: unknown) => !(v === undefined || v === null || v === "" || v === false || v === 0 || v === "false");

export class AutomationWorkflow extends WorkflowEntrypoint<Env, RunParams> {
  async run(event: WorkflowEvent<RunParams>, step: WorkflowStep) {
    const { tenantId, workflowId, runId, input } = event.payload;
    const tenant = tenantStub(this.env, tenantId);
    const actor = `run:${runId}`;

    const steps: Step[] = await step.do("carregar definição", async (): Promise<any> => {
      const wf = await tenant.getWorkflow(workflowId);
      return wf.definition.steps;
    });

    const ctx: Ctx = { input, tenant: { id: tenantId }, run: { id: runId }, steps: {} };
    try {
      for (const [i, s] of steps.entries()) {
        const label = `${i + 1}. ${s.id} (${s.do})`;
        if (s.if !== undefined && !truthy(render(s.if, ctx))) continue;
        const a = (render(s.with ?? {}, ctx) ?? {}) as Record<string, any>;

        if (s.do === "sleep") {
          await step.sleep(label, a.duration ?? "1 minute");
          continue;
        }
        if (s.do === "wait_for_event") {
          const type = eventKey(a.type);
          await step.do(`${label} · registrar espera`, async () => tenant.registerWait(runId, type));
          const ev = await step.waitForEvent(label, { type, timeout: a.timeout ?? "7 days" });
          ctx.steps[s.id] = ev.payload ?? null;
          continue;
        }
        ctx.steps[s.id] = await step.do(
          label,
          { retries: { limit: s.retries ?? 3, delay: "10 seconds", backoff: "exponential" }, timeout: "5 minutes" },
          async () => (await act(this.env, tenant, tenantId, actor, s.do, a)) ?? null,
        );
      }
      await step.do("concluir", async () => tenant.finishRun(runId, "done", ctx.steps));
      return ctx.steps;
    } catch (err) {
      await step.do("registrar falha", async () => tenant.finishRun(runId, "error", { error: String(err) }));
      throw err;
    }
  }
}

async function act(
  env: Env,
  tenant: ReturnType<typeof tenantStub>,
  tenantId: string,
  actor: string,
  action: string,
  a: Record<string, any>,
): Promise<any> {
  switch (action) {
    case "entity.upsert":
      return tenant.upsertEntity(a, actor);
    case "entity.archive":
      return tenant.archiveEntity(a.id, actor);
    case "relation.create":
      return tenant.relate(a.from, a.predicate, a.to, a.data ?? {}, actor);
    case "emit":
      return tenant.emit(a.type, a.payload ?? {}, actor);
    case "workflow.run":
      return tenant.startRun(a.workflow, a.input ?? {}, actor);
    case "snapshot":
      return tenant.snapshot(actor);
    case "blob.put": {
      const key = `tenants/${tenantId}/files/${String(a.key ?? `${Date.now()}.json`).replace(/^\/+/, "")}`;
      const isText = typeof a.content === "string";
      const body = isText ? a.content : JSON.stringify(a.content ?? null, null, 2);
      await env.BLOBS.put(key, body, {
        httpMetadata: { contentType: a.content_type ?? (isText ? "text/plain; charset=utf-8" : "application/json") },
      });
      return { key, size: body.length };
    }
    case "http": {
      const res = await fetch(a.url, {
        method: a.method ?? "GET",
        headers: a.headers,
        body: a.body === undefined ? undefined : typeof a.body === "string" ? a.body : JSON.stringify(a.body),
      });
      const text = (await res.text()).slice(0, 65536);
      if (!res.ok && a.fail_on_error !== false) throw new Error(`HTTP ${res.status} em ${a.url}`);
      let body: unknown = text;
      try { body = JSON.parse(text); } catch { /* texto puro */ }
      return { status: res.status, body };
    }
    default:
      throw new NonRetryableError(`ação desconhecida: ${action}`);
  }
}
