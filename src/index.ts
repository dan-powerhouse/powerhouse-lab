import { adminRoutes, findTenant, processPending } from "./admin";
import { handleMcp, protectedResourceMetadata } from "./mcp";
import { TenantDO } from "./tenant";
import { AutomationWorkflow, ProvisionTenantWorkflow } from "./workflows";
import { type Env, HttpError, type Tenant, ensureControlPlane, errorResponse, json, sha256, tenantStub } from "./util";

export { TenantDO, ProvisionTenantWorkflow, AutomationWorkflow };

export default {
  async fetch(req, env) {
    try {
      await ensureControlPlane(env);
      return await route(req, env);
    } catch (err) {
      return errorResponse(err);
    }
  },
  async scheduled(_controller, env) {
    await ensureControlPlane(env);
    await processPending(env);
  },
} satisfies ExportedHandler<Env>;

const bearer = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
const isAdmin = (req: Request, env: Env) => !!env.ADMIN_TOKEN && sha256(bearer(req) ?? "") === sha256(env.ADMIN_TOKEN);

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

  // MCP (login pelo Supabase; autoridade na tabela operators)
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
    if (!env.ADMIN_TOKEN) throw new HttpError(503, "API admin desligada: crie o secret ADMIN_TOKEN no painel. O console do D1 funciona sem ele.");
    if (!isAdmin(req, env)) throw new HttpError(401, "token admin inválido");
    return adminRoutes(req, env, p.slice(1), url);
  }

  if (p[0] === "t" && p[1]) {
    const tenant = await findTenant(env, p[1]);
    if (!isAdmin(req, env)) {
      const token = bearer(req);
      if (!token) throw new HttpError(401, "envie Authorization: Bearer <token do tenant>");
      const row = await env.DB.prepare("SELECT tenant_id FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL")
        .bind(sha256(token)).first<{ tenant_id: string }>();
      if (row?.tenant_id !== tenant.id) throw new HttpError(403, "token não vale para este tenant");
    }
    if (tenant.status !== "active") throw new HttpError(423, `tenant está ${tenant.status}`);
    return tenantRoutes(req, env, tenant, p.slice(2), url);
  }

  throw new HttpError(404, "rota não encontrada");
}

async function tenantRoutes(req: Request, env: Env, t: Tenant, p: string[], url: URL): Promise<Response> {
  const s = tenantStub(env, t.id);
  const m = req.method;
  const [a, b, c] = p;
  const q = Object.fromEntries(url.searchParams);
  const body = async (): Promise<any> => {
    try {
      return await req.json();
    } catch {
      throw new HttpError(400, "corpo JSON inválido");
    }
  };

  switch (a) {
    case undefined:
      if (m === "GET") return json({ tenant: t, workflows: await s.listWorkflows() });
      break;

    case "entities": {
      if (!b && m === "GET") return json(await s.listEntities(q));
      if (!b && m === "POST") {
        const x = await body();
        if (x.kind === "workflow") throw new HttpError(400, "workflows são criados em /workflows");
        return json(await s.upsertEntity({ ...x, id: undefined }, "api"), 201);
      }
      if (b && !c && m === "GET") return json(await s.getEntity(b));
      if (b && !c && m === "PATCH") return json(await s.upsertEntity({ ...(await body()), id: b }, "api"));
      if (b && !c && m === "DELETE") return json(await s.archiveEntity(b, "api"));
      if (b && c === "blob" && m === "PUT") {
        await s.getEntity(b);
        const key = `tenants/${t.id}/entities/${b}/${Date.now()}`;
        const contentType = req.headers.get("content-type") ?? "application/octet-stream";
        const obj = await env.BLOBS.put(key, await req.arrayBuffer(), { httpMetadata: { contentType } });
        return json(await s.setBlob(b, key, { size: obj?.size, etag: obj?.etag, content_type: contentType }, "api"));
      }
      if (b && c === "blob" && m === "GET") {
        const e = await s.getEntity(b);
        const obj = e.blob_key ? await env.BLOBS.get(e.blob_key) : null;
        if (!obj) throw new HttpError(404, "esta entidade não tem arquivo");
        return new Response(obj.body, {
          headers: { "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream", etag: obj.httpEtag },
        });
      }
      break;
    }

    case "relations":
      if (!b && m === "POST") {
        const x = await body();
        return json(await s.relate(x.from, x.predicate, x.to, x.data ?? {}, "api"), 201);
      }
      if (b && m === "DELETE") return json(await s.unrelate(b, "api"));
      break;

    case "onboard":
      if (b && m === "POST") return json(await s.startRun(`onboard-${b}`, await body(), "api"), 202);
      break;

    case "workflows":
      if (!b && m === "GET") return json(await s.listWorkflows(q.scope));
      if (!b && m === "POST") return json(await s.upsertWorkflow(await body(), { trusted: false }, "api"), 201);
      if (b && !c && m === "GET") return json(await s.getWorkflow(b));
      if (b && c === "run" && m === "POST") return json(await s.startRun(b, await body().catch(() => ({})), "api"), 202);
      if (b && !c && m === "DELETE") return json(await s.disableWorkflow(b, "api"));
      break;

    case "runs":
      if (m === "GET") return json(await s.listRuns(q.limit));
      break;

    case "events":
      if (b && m === "POST") return json(await s.emit(b, await body().catch(() => ({})), "api"));
      break;

    case "log":
      if (b === "verify" && m === "GET") return json(await s.verifyLog());
      if (!b && m === "GET") return json(await s.events(q.limit, q.entity));
      break;
  }
  throw new HttpError(404, `rota não encontrada: ${m} /t/${t.slug}/${p.join("/")}`);
}
