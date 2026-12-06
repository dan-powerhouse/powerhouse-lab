// =====================================================================
// POWERHOUSE LAB · API HTTP
// Quem pode entrar (ADMIN_TOKEN, token do tenant ou pessoa do mini-ID) e as
// rotas /t/{tenant} e /me. Registradas em ./api.ts (Hono + chanfana, que
// também gera o /openapi.json). O que cada papel vê e faz: ./papeis.ts.
// =====================================================================
import { type Env, HttpError, type Tenant, json, sha256, tenantStub } from "../shared/util";
import { ensurePresence, isJwt, verifyPerson } from "./auth";
import {
  EntitiesQuery, EntityCreate, EntityPatch, LimitQuery, LogQuery, MeQuery, Payload, RelationCreate, SkillQuery, WorkflowSave, WorkflowsQuery,
} from "./esquemas";
import { describeMe, tenantView } from "./eu";
import { runsWorkflow, seesRun, seesWorkflow, workflowSaveDenied } from "./papeis";
import type { Caller, Ctx, LabRoute } from "./endpoint";

export const bearer = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
const isAdminToken = (req: Request, env: Env) => !!env.ADMIN_TOKEN && sha256(bearer(req) ?? "") === sha256(env.ADMIN_TOKEN);

/** /admin: exige o secret ADMIN_TOKEN. */
export function requireAdmin(req: Request, env: Env) {
  if (!env.ADMIN_TOKEN) throw new HttpError(503, "API admin desligada: crie o secret ADMIN_TOKEN no painel. O console do D1 funciona sem ele.");
  if (!isAdminToken(req, env)) throw new HttpError(401, "token admin inválido");
}

/** /me: pessoa do mini-ID. */
export async function requirePerson(req: Request, env: Env) {
  const token = bearer(req);
  if (!token || !isJwt(token)) throw new HttpError(401, "envie Authorization: Bearer <token do mini-ID>", "UNAUTHENTICATED");
  return verifyPerson(token, env);
}

/**
 * /t/{tenant}: quem chama e com qual papel.
 * - ADMIN_TOKEN: admin do Lab;
 * - token do tenant (app): admin do tenant;
 * - token do mini-ID: o papel da pessoa no tenant (memberships), ou admin do Lab.
 * O tenant precisa estar ativo.
 */
export async function authorizeTenant(req: Request, env: Env, tenant: Tenant): Promise<Caller> {
  let caller: Caller;
  const token = bearer(req);
  if (isAdminToken(req, env)) caller = { role: "lab", actor: "api", sub: null };
  else if (!token) throw new HttpError(401, "envie Authorization: Bearer <token do tenant ou do mini-ID>");
  else if (isJwt(token)) {
    const person = await verifyPerson(token, env);
    const role = person.access.labAdmin ? "lab" : person.access.tenants.get(tenant.id);
    if (!role) throw new HttpError(403, "você não tem papel neste tenant", "TENANT_FORBIDDEN");
    caller = { role, actor: `http:${person.who.sub}`, sub: person.who.sub };
    if (tenant.status === "active") await ensurePresence(env, person.who, tenant);
  } else {
    const row = await env.DB.prepare("SELECT tenant_id FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL")
      .bind(sha256(token)).first<{ tenant_id: string }>();
    if (row?.tenant_id !== tenant.id) throw new HttpError(403, "token não vale para este tenant", "TENANT_FORBIDDEN");
    caller = { role: "admin", actor: "api", sub: null };
  }
  if (tenant.status !== "active") throw new HttpError(423, `tenant está ${tenant.status}`);
  return caller;
}

const stub = (c: Ctx) => tenantStub(c.env, c.tenant!.id);
const me = (c: Ctx) => c.caller!.sub ?? "";
const role = (c: Ctx) => c.caller!.role;
const actor = (c: Ctx) => c.caller!.actor;

/** Esconde entidades `workflow` que o papel não vê. */
async function visibleItems(c: Ctx, items: any[]) {
  if (role(c) === "lab" || !items.some((i) => i.kind === "workflow")) return items;
  const byId = new Map<string, any>((await stub(c).listWorkflows()).map((w: any) => [w.id, w]));
  return items.filter((i) => i.kind !== "workflow" || (byId.has(i.id) && seesWorkflow(role(c), me(c), byId.get(i.id))));
}

/** Workflow que o papel pode ver; senão 404 (não revela o que não pode ver). */
async function visibleWorkflow(c: Ctx, ref: string) {
  const w = await stub(c).getWorkflow(ref);
  if (!seesWorkflow(role(c), me(c), w)) throw new HttpError(404, `workflow não encontrado: ${ref}`);
  return w;
}

const T = "/t/{tenant}";
const tenantRoute = (r: Omit<LabRoute, "auth">): LabRoute => ({ ...r, auth: "tenant", path: `${T}${r.path}` });

export const personRoutes: LabRoute[] = [
  {
    method: "GET", path: "/me", auth: "person", tag: "Eu", summary: "Quem sou e o que posso fazer",
    description:
      "Seus tenants e o papel em cada um. Para um tenant (`tenant`, ou o único ativo): o que o papel permite, " +
      "os tipos que você pode cadastrar e os workflows que pode ver e rodar, cada um com o JSON Schema da entrada. " +
      "É o que um frontend lê para se montar. O mesmo resultado sai na ferramenta `me` do MCP.",
    query: MeQuery,
    handler: async (c) => json(await describeMe(c.env, c.person!, c.query.tenant)),
  },
];

export const tenantRoutes: LabRoute[] = [
  tenantRoute({
    method: "GET", path: "", tag: "Tenant", summary: "O tenant e o que quem chama pode fazer nele",
    description: "Mesmo formato do `tenant` de GET /me: permissões, cadastros e workflows visíveis com o schema da entrada.",
    handler: async (c) => json(await tenantView(c.env, c.tenant!, role(c), me(c))),
  }),

  // Registro ---------------------------------------------------------------
  tenantRoute({
    method: "GET", path: "/entities", tag: "Registro", summary: "Buscar entidades",
    description: "Pessoas, agentes, máquinas, objetos, apps e workflows. Arquivados ficam de fora, a menos que status=archived. Página seguinte: after = next.",
    query: EntitiesQuery,
    handler: async (c) => {
      const page = await stub(c).listEntities(c.query);
      return json({ ...page, items: await visibleItems(c, page.items) });
    },
  }),
  tenantRoute({
    method: "POST", path: "/entities", need: "admin", tag: "Registro", summary: "Criar entidade (sem workflow de cadastro)",
    description: "Para o cadastro completo (relação com o responsável e aviso às capacidades), use POST /onboard/{kind}.",
    body: EntityCreate, response: { status: 201, description: "entidade criada" },
    handler: async (c) => json(await stub(c).upsertEntity(c.body, actor(c)), 201),
  }),
  tenantRoute({
    method: "GET", path: "/entities/{id}", tag: "Registro", summary: "Ver uma entidade com relações",
    handler: async (c) => {
      const e = await stub(c).getEntity(c.params.id!);
      if (!(await visibleItems(c, [e])).length) throw new HttpError(404, `entidade não encontrada: ${c.params.id}`);
      return json(e);
    },
  }),
  tenantRoute({
    method: "PATCH", path: "/entities/{id}", need: "admin", tag: "Registro", summary: "Editar uma entidade",
    body: EntityPatch,
    handler: async (c) => json(await stub(c).upsertEntity({ ...c.body, id: c.params.id }, actor(c))),
  }),
  tenantRoute({
    method: "DELETE", path: "/entities/{id}", need: "admin", tag: "Registro", summary: "Arquivar uma entidade",
    handler: async (c) => json(await stub(c).archiveEntity(c.params.id!, actor(c))),
  }),
  tenantRoute({
    method: "PUT", path: "/entities/{id}/blob", need: "admin", tag: "Registro", summary: "Guardar o arquivo de uma entidade",
    rawBody: "application/octet-stream",
    handler: async (c) => {
      const s = stub(c);
      const id = c.params.id!;
      await s.getEntity(id);
      const key = `tenants/${c.tenant!.id}/entities/${id}/${Date.now()}`;
      const contentType = c.req.headers.get("content-type") ?? "application/octet-stream";
      const obj = await c.env.BLOBS.put(key, await c.req.arrayBuffer(), { httpMetadata: { contentType } });
      return json(await s.setBlob(id, key, { size: obj?.size, etag: obj?.etag, content_type: contentType }, actor(c)));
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
    method: "POST", path: "/relations", need: "admin", tag: "Registro", summary: "Ligar duas entidades",
    body: RelationCreate, response: { status: 201, description: "relação criada ou atualizada" },
    handler: async (c) => json(await stub(c).relate(c.body.from, c.body.predicate, c.body.to, c.body.data ?? {}, actor(c)), 201),
  }),
  tenantRoute({
    method: "DELETE", path: "/relations/{id}", need: "admin", tag: "Registro", summary: "Desfazer uma relação",
    handler: async (c) => json(await stub(c).unrelate(c.params.id!, actor(c))),
  }),
  tenantRoute({
    method: "POST", path: "/onboard/{kind}", need: "admin", tag: "Registro", summary: "Cadastrar pelo workflow de sistema onboard-{kind}",
    description: "kind: person, agent, machine, object ou app. A entrada segue o schema `input` do workflow (veja `register` em GET /me). Começa a execução e responde na hora com o run_id.",
    body: Payload, response: { status: 202, description: "execução iniciada" },
    handler: async (c) => json(await stub(c).startRun(`onboard-${c.params.kind}`, c.body, actor(c)), 202),
  }),

  // Workflows -------------------------------------------------------------
  tenantRoute({
    method: "GET", path: "/workflows", tag: "Workflows", summary: "Listar os workflows que quem chama pode ver",
    query: WorkflowsQuery,
    handler: async (c) => json(((await stub(c).listWorkflows(c.query)) as any[]).filter((w) => seesWorkflow(role(c), me(c), w))),
  }),
  tenantRoute({
    method: "POST", path: "/workflows", tag: "Workflows", summary: "Salvar um workflow (grava a SKILL)",
    description: "Membro só salva os próprios workflows private (o dono passa a ser ele). Admin salva private, members ou admins.",
    body: WorkflowSave, response: { status: 201, description: "workflow salvo" },
    handler: async (c) => {
      const w = { ...c.body, owner_id: c.body.owner_id ?? (c.caller!.sub && c.body.visibility !== "admins" && c.body.visibility !== "members" ? c.caller!.sub : undefined) };
      const existing = await stub(c).getWorkflow(w.slug).catch(() => null);
      const denied = workflowSaveDenied(role(c), me(c), w, existing);
      if (denied) throw new HttpError(403, denied);
      return json(await stub(c).upsertWorkflow(w, { trusted: false }, actor(c)), 201);
    },
  }),
  tenantRoute({
    method: "GET", path: "/workflows/{ref}", tag: "Workflows", summary: "Ver a instalação de um workflow",
    handler: async (c) => json(await visibleWorkflow(c, c.params.ref!)),
  }),
  tenantRoute({
    method: "DELETE", path: "/workflows/{ref}", need: "admin", tag: "Workflows", summary: "Desligar um workflow",
    handler: async (c) => {
      await visibleWorkflow(c, c.params.ref!);
      return json(await stub(c).disableWorkflow(c.params.ref!, actor(c)));
    },
  }),
  tenantRoute({
    method: "GET", path: "/workflows/{ref}/skill", tag: "Workflows", summary: "A SKILL do workflow (Markdown, ou JSON com format=json)",
    query: SkillQuery,
    response: { description: "SKILL.md", contentType: "text/markdown" },
    handler: async (c) => {
      await visibleWorkflow(c, c.params.ref!);
      const sk = await stub(c).readSkill(c.params.ref!);
      if (c.query.format === "json") return json(sk);
      return new Response(sk.skill_md, { headers: { "content-type": "text/markdown; charset=utf-8", "x-skill-version": sk.version } });
    },
  }),
  tenantRoute({
    method: "POST", path: "/workflows/{ref}/run", tag: "Workflows", summary: "Rodar um workflow",
    description: "A entrada é conferida contra o schema `input` do workflow antes de a execução começar (400 INVALID se não bater).",
    body: Payload, optionalBody: true, response: { status: 202, description: "execução iniciada" },
    handler: async (c) => {
      const w = await stub(c).getWorkflow(c.params.ref!);
      if (!runsWorkflow(role(c), me(c), w)) {
        if (seesWorkflow(role(c), me(c), w)) throw new HttpError(403, "seu papel não roda este workflow");
        throw new HttpError(404, `workflow não encontrado: ${c.params.ref}`);
      }
      return json(await stub(c).startRun(w.id, c.body, actor(c)), 202);
    },
  }),
  tenantRoute({
    method: "GET", path: "/runs", tag: "Workflows", summary: "Últimas execuções que quem chama pode ver",
    query: LimitQuery,
    handler: async (c) => {
      const [runs, wfs] = await Promise.all([stub(c).listRuns(c.query.limit), stub(c).listWorkflows()]);
      const byId = new Map<string, any>((wfs as any[]).map((w) => [w.id, w]));
      return json((runs as any[]).filter((r) => seesRun(role(c), me(c), r, byId.get(r.workflow_id) ?? null)));
    },
  }),

  // Eventos e log ---------------------------------------------------------
  tenantRoute({
    method: "POST", path: "/events/{type}", need: "admin", tag: "Eventos", summary: "Disparar um evento",
    description: "Grava no log, inicia os workflows que escutam o tipo e retoma execuções esperando por ele.",
    body: Payload, optionalBody: true,
    handler: async (c) => json(await stub(c).emit(c.params.type!, c.body, actor(c))),
  }),
  tenantRoute({
    method: "GET", path: "/log", need: "admin", tag: "Eventos", summary: "Log encadeado do tenant",
    query: LogQuery,
    handler: async (c) => json(await stub(c).events(c.query.limit, c.query.entity)),
  }),
  tenantRoute({
    method: "GET", path: "/log/verify", need: "admin", tag: "Eventos", summary: "Conferir a cadeia de hashes do log",
    handler: async (c) => json(await stub(c).verifyLog()),
  }),
];
