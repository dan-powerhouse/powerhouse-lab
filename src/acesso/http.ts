// =====================================================================
// POWERHOUSE LAB · API HTTP
// Quem pode entrar (token admin ou token do tenant) e as rotas /t/{tenant}.
// =====================================================================
import { type Env, HttpError, type Tenant, json, sha256, tenantStub } from "../shared/util";

const bearer = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
export const isAdmin = (req: Request, env: Env) => !!env.ADMIN_TOKEN && sha256(bearer(req) ?? "") === sha256(env.ADMIN_TOKEN);

/** /admin: exige o secret ADMIN_TOKEN. */
export function requireAdmin(req: Request, env: Env) {
  if (!env.ADMIN_TOKEN) throw new HttpError(503, "API admin desligada: crie o secret ADMIN_TOKEN no painel. O console do D1 funciona sem ele.");
  if (!isAdmin(req, env)) throw new HttpError(401, "token admin inválido");
}

/** /t/{tenant}: token admin ou token emitido para este tenant; tenant precisa estar ativo. */
export async function authorizeTenant(req: Request, env: Env, tenant: Tenant) {
  if (!isAdmin(req, env)) {
    const token = bearer(req);
    if (!token) throw new HttpError(401, "envie Authorization: Bearer <token do tenant>");
    const row = await env.DB.prepare("SELECT tenant_id FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL")
      .bind(sha256(token)).first<{ tenant_id: string }>();
    if (row?.tenant_id !== tenant.id) throw new HttpError(403, "token não vale para este tenant");
  }
  if (tenant.status !== "active") throw new HttpError(423, `tenant está ${tenant.status}`);
}

export async function tenantRoutes(req: Request, env: Env, t: Tenant, p: string[], url: URL): Promise<Response> {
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
      if (!b && m === "GET") return json(await s.listWorkflows({ visibility: q.visibility, owner: q.owner }));
      if (!b && m === "POST") return json(await s.upsertWorkflow(await body(), { trusted: false }, "api"), 201);
      if (b && !c && m === "GET") return json(await s.getWorkflow(b));
      if (b && c === "skill" && m === "GET") {
        const sk = await s.readSkill(b);
        if (q.format === "json") return json(sk);
        return new Response(sk.skill_md, { headers: { "content-type": "text/markdown; charset=utf-8", "x-skill-version": sk.version } });
      }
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
