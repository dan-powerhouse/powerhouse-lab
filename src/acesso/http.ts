// =====================================================================
// POWERHOUSE LAB · API HTTP
// Quem pode entrar (token admin ou token do tenant) e as rotas /t/{tenant}.
// As rotas entram na tabela de ./rotas.ts, que também gera o /openapi.json.
// =====================================================================
import { type Env, HttpError, type Tenant, json, sha256, tenantStub } from "../shared/util";
import {
  EntitiesQuery, EntityCreate, EntityPatch, LimitQuery, LogQuery, Payload, RelationCreate, SkillQuery, WorkflowSave, WorkflowsQuery,
} from "./esquemas";
import type { Ctx, Route } from "./rotas";

export const bearer = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
const isAdmin = (req: Request, env: Env) => !!env.ADMIN_TOKEN && sha256(bearer(req) ?? "") === sha256(env.ADMIN_TOKEN);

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
    if (row?.tenant_id !== tenant.id) throw new HttpError(403, "token não vale para este tenant", "TENANT_FORBIDDEN");
  }
  if (tenant.status !== "active") throw new HttpError(423, `tenant está ${tenant.status}`);
}

const stub = (c: Ctx) => tenantStub(c.env, c.tenant!.id);
const T = "/t/{tenant}";

function tenantRoute(r: Omit<Route, "auth" | "path"> & { path: string }): Route {
  return { ...r, auth: "tenant", path: `${T}${r.path}` };
}

export const tenantRoutes: Route[] = [
  tenantRoute({
    method: "GET", path: "", tag: "Tenant", summary: "Tenant e seus workflows",
    handler: async (c) => json({ tenant: c.tenant, workflows: await stub(c).listWorkflows() }),
  }),

  // Registro ---------------------------------------------------------------
  tenantRoute({
    method: "GET", path: "/entities", tag: "Registro", summary: "Buscar entidades",
    description: "Pessoas, agentes, máquinas, objetos, apps e workflows. Arquivados ficam de fora, a menos que status=archived. Página seguinte: after = next.",
    query: EntitiesQuery,
    handler: async (c) => json(await stub(c).listEntities(c.query)),
  }),
  tenantRoute({
    method: "POST", path: "/entities", tag: "Registro", summary: "Criar entidade (sem workflow de cadastro)",
    description: "Para o cadastro completo (relação com o responsável e aviso às capacidades), use POST /onboard/{kind}.",
    body: EntityCreate, response: { status: 201, description: "entidade criada" },
    handler: async (c) => json(await stub(c).upsertEntity(c.body, "api"), 201),
  }),
  tenantRoute({
    method: "GET", path: "/entities/{id}", tag: "Registro", summary: "Ver uma entidade com relações",
    handler: async (c) => json(await stub(c).getEntity(c.params.id!)),
  }),
  tenantRoute({
    method: "PATCH", path: "/entities/{id}", tag: "Registro", summary: "Editar uma entidade",
    body: EntityPatch,
    handler: async (c) => json(await stub(c).upsertEntity({ ...c.body, id: c.params.id }, "api")),
  }),
  tenantRoute({
    method: "DELETE", path: "/entities/{id}", tag: "Registro", summary: "Arquivar uma entidade",
    handler: async (c) => json(await stub(c).archiveEntity(c.params.id!, "api")),
  }),
  tenantRoute({
    method: "PUT", path: "/entities/{id}/blob", tag: "Registro", summary: "Guardar o arquivo de uma entidade",
    rawBody: "application/octet-stream",
    handler: async (c) => {
      const s = stub(c);
      const id = c.params.id!;
      await s.getEntity(id);
      const key = `tenants/${c.tenant!.id}/entities/${id}/${Date.now()}`;
      const contentType = c.req.headers.get("content-type") ?? "application/octet-stream";
      const obj = await c.env.BLOBS.put(key, await c.req.arrayBuffer(), { httpMetadata: { contentType } });
      return json(await s.setBlob(id, key, { size: obj?.size, etag: obj?.etag, content_type: contentType }, "api"));
    },
  }),
  tenantRoute({
    method: "GET", path: "/entities/{id}/blob", tag: "Registro", summary: "Baixar o arquivo de uma entidade",
    response: { description: "o arquivo, com o content-type guardado", contentType: "application/octet-stream" },
    handler: async (c) => {
      const e = await stub(c).getEntity(c.params.id!);
      const obj = e.blob_key ? await c.env.BLOBS.get(e.blob_key) : null;
      if (!obj) throw new HttpError(404, "esta entidade não tem arquivo");
      return new Response(obj.body, {
        headers: { "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream", etag: obj.httpEtag },
      });
    },
  }),
  tenantRoute({
    method: "POST", path: "/relations", tag: "Registro", summary: "Ligar duas entidades",
    body: RelationCreate, response: { status: 201, description: "relação criada ou atualizada" },
    handler: async (c) => json(await stub(c).relate(c.body.from, c.body.predicate, c.body.to, c.body.data ?? {}, "api"), 201),
  }),
  tenantRoute({
    method: "DELETE", path: "/relations/{id}", tag: "Registro", summary: "Desfazer uma relação",
    handler: async (c) => json(await stub(c).unrelate(c.params.id!, "api")),
  }),
  tenantRoute({
    method: "POST", path: "/onboard/{kind}", tag: "Registro", summary: "Cadastrar pelo workflow de sistema onboard-{kind}",
    description: "kind: person, agent, machine, object ou app. Começa a execução e responde na hora com o run_id.",
    body: Payload, response: { status: 202, description: "execução iniciada" },
    handler: async (c) => json(await stub(c).startRun(`onboard-${c.params.kind}`, c.body, "api"), 202),
  }),

  // Workflows -------------------------------------------------------------
  tenantRoute({
    method: "GET", path: "/workflows", tag: "Workflows", summary: "Listar workflows instalados",
    query: WorkflowsQuery,
    handler: async (c) => json(await stub(c).listWorkflows(c.query)),
  }),
  tenantRoute({
    method: "POST", path: "/workflows", tag: "Workflows", summary: "Salvar um workflow (grava a SKILL)",
    body: WorkflowSave, response: { status: 201, description: "workflow salvo" },
    handler: async (c) => json(await stub(c).upsertWorkflow(c.body, { trusted: false }, "api"), 201),
  }),
  tenantRoute({
    method: "GET", path: "/workflows/{ref}", tag: "Workflows", summary: "Ver a instalação de um workflow",
    handler: async (c) => json(await stub(c).getWorkflow(c.params.ref!)),
  }),
  tenantRoute({
    method: "DELETE", path: "/workflows/{ref}", tag: "Workflows", summary: "Desligar um workflow",
    handler: async (c) => json(await stub(c).disableWorkflow(c.params.ref!, "api")),
  }),
  tenantRoute({
    method: "GET", path: "/workflows/{ref}/skill", tag: "Workflows", summary: "A SKILL do workflow (Markdown, ou JSON com format=json)",
    query: SkillQuery,
    response: { description: "SKILL.md", contentType: "text/markdown" },
    handler: async (c) => {
      const sk = await stub(c).readSkill(c.params.ref!);
      if (c.query.format === "json") return json(sk);
      return new Response(sk.skill_md, { headers: { "content-type": "text/markdown; charset=utf-8", "x-skill-version": sk.version } });
    },
  }),
  tenantRoute({
    method: "POST", path: "/workflows/{ref}/run", tag: "Workflows", summary: "Rodar um workflow",
    body: Payload, optionalBody: true, response: { status: 202, description: "execução iniciada" },
    handler: async (c) => json(await stub(c).startRun(c.params.ref!, c.body, "api"), 202),
  }),
  tenantRoute({
    method: "GET", path: "/runs", tag: "Workflows", summary: "Últimas execuções",
    query: LimitQuery,
    handler: async (c) => json(await stub(c).listRuns(c.query.limit)),
  }),

  // Eventos e log ---------------------------------------------------------
  tenantRoute({
    method: "POST", path: "/events/{type}", tag: "Eventos", summary: "Disparar um evento",
    description: "Grava no log, inicia os workflows que escutam o tipo e retoma execuções esperando por ele.",
    body: Payload, optionalBody: true,
    handler: async (c) => json(await stub(c).emit(c.params.type!, c.body, "api")),
  }),
  tenantRoute({
    method: "GET", path: "/log", tag: "Eventos", summary: "Log encadeado do tenant",
    query: LogQuery,
    handler: async (c) => json(await stub(c).events(c.query.limit, c.query.entity)),
  }),
  tenantRoute({
    method: "GET", path: "/log/verify", tag: "Eventos", summary: "Conferir a cadeia de hashes do log",
    handler: async (c) => json(await stub(c).verifyLog()),
  }),
];
