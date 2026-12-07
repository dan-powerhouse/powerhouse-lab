import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { ADMIN, admin, call, newTenant, uid, until } from "./helpers";

describe("rotas HTTP", () => {
  it("raiz descreve o serviço; rota desconhecida dá 404", async () => {
    const r = await call("/");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ service: "Powerhouse Lab" });
    const n = await call("/nada");
    expect(n.status).toBe(404);
    expect(n.headers.get("content-type")).toContain("application/problem+json");
    expect(await n.json()).toMatchObject({ status: 404, code: "NOT_FOUND", detail: "rota não encontrada: GET /nada (veja /openapi.json)" });
  });

  it("admin exige o token", async () => {
    expect((await call("/admin/tenants")).status).toBe(401);
    expect((await call("/admin/tenants", { headers: { authorization: "Bearer errado" } })).status).toBe(401);
    const ok = await call("/admin/tenants", { headers: ADMIN });
    expect(ok.status).toBe(200);
    expect(Array.isArray(await ok.json())).toBe(true);
    const bad = await admin("voar");
    expect(bad).toBeTypeOf("object");
  });

  it("provision_tenant roda o workflow de sistema até o tenant ficar ativo", async () => {
    const slug = `prov-${uid()}`;
    const r = await admin("provision_tenant", { slug, name: "Provisionado", owner_email: "dona@x.pt", owner_name: "Dona" });
    expect(r.status).toBe("done");
    expect(r.result.workflow_instance).toMatch(new RegExp(`^provision-${slug}-`));
    const t = await until(
      () => env.DB.prepare("SELECT * FROM tenants WHERE slug = ?").bind(slug).first<any>(),
      (row) => row?.status === "active",
    );
    const tok = await admin("issue_token", { tenant: slug, label: "teste" });
    expect(tok.result.token).toMatch(/^rg_/);
    const h = { authorization: `Bearer ${tok.result.token}` };
    const home = (await (await call(`/t/${slug}`, { headers: h })).json()) as any;
    // token de app = admin do tenant: não vê os workflows de sistema, mas cadastra por eles
    expect(home).toMatchObject({ id: t.id, slug, status: "active", role: "admin", can: { register: true, see_system_workflows: false } });
    expect(home.workflows.map((w: any) => w.slug).sort()).toEqual(["aprovacao-de-cadastro", "backup-diario"]);
    expect(home.register.map((r: any) => r.kind).sort()).toEqual(["agent", "app", "machine", "object", "person"]);
    expect(home.register.find((r: any) => r.kind === "person").input).toMatchObject({ type: "object", required: ["name"] });
    const people = await until(
      async () => ((await (await call(`/t/${slug}/entities?kind=person`, { headers: h })).json()) as any).items,
      (items: any[]) => items.length === 1,
    );
    expect(people[0]).toMatchObject({ name: "Dona", data: { email: "dona@x.pt", role: "owner" } });
    const manifest = await env.BLOBS.get(`tenants/${t.id}/manifest.json`);
    expect(((await manifest!.json()) as any).slug).toBe(slug);
  });

  it("rotas do tenant: token, entidades, arquivo, relações, workflows, log", async () => {
    const { slug } = await newTenant("http");
    expect((await call(`/t/${slug}`)).status).toBe(401);
    expect((await call(`/t/${slug}`, { headers: { authorization: "Bearer rg_falso" } })).status).toBe(403);
    const ghost = await call(`/t/nao-existe-${uid()}`, { headers: ADMIN });
    expect(ghost.status).toBe(404);
    expect(((await ghost.json()) as any).code).toBe("TENANT_NOT_FOUND");
    expect(((await (await call(`/t/${slug}`, { headers: { authorization: "Bearer rg_falso" } })).json()) as any).code).toBe("TENANT_FORBIDDEN");

    const tok = (await admin("issue_token", { tenant: slug })).result.token;
    const h = { authorization: `Bearer ${tok}`, "content-type": "application/json" };
    const post = (p: string, b: unknown) => call(`/t/${slug}${p}`, { method: "POST", headers: h, body: JSON.stringify(b) });

    const wfAsEntity = await post("/entities", { kind: "workflow", name: "x" });
    expect(wfAsEntity.status).toBe(400);
    expect((await post("/entities", "{")).status).toBe(400);
    const withId = await post("/entities", { kind: "object", name: "Cadeira", id: "escolhido" });
    expect(withId.status).toBe(400);
    expect(((await withId.json()) as any)).toMatchObject({ code: "INVALID", detail: expect.stringContaining("id") });

    const created = await post("/entities", { kind: "object", name: "Cadeira", slug: "cadeira-1" });
    expect(created.status).toBe(201);
    const e = (await created.json()) as any;
    expect(e.id).toMatch(/^obj_/);

    const patched = (await (await call(`/t/${slug}/entities/${e.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ name: "Cadeira A" }) })).json()) as any;
    expect(patched).toMatchObject({ name: "Cadeira A", version: 2 });

    const noBlob = await call(`/t/${slug}/entities/${e.id}/blob`, { headers: h });
    expect(noBlob.status).toBe(404);
    const put = await call(`/t/${slug}/entities/${e.id}/blob`, { method: "PUT", headers: { ...h, "content-type": "text/plain" }, body: "olá" });
    expect(((await put.json()) as any).data.blob).toMatchObject({ size: 4, content_type: "text/plain" });
    const got = await call(`/t/${slug}/entities/${e.id}/blob`, { headers: h });
    expect(got.headers.get("content-type")).toBe("text/plain");
    expect(await got.text()).toBe("olá");

    const p = (await (await post("/entities", { kind: "person", name: "Dono" })).json()) as any;
    const rel = await post("/relations", { from: e.id, predicate: "pertence_a", to: p.id });
    expect(rel.status).toBe(201);
    const relId = ((await rel.json()) as any).id;
    expect((await call(`/t/${slug}/relations/${relId}`, { method: "DELETE", headers: h })).status).toBe(200);

    const wf = await post("/workflows", { slug: "ola", name: "Olá", visibility: "members", definition: { steps: [{ id: "a", do: "emit", with: { type: "ola" } }] } });
    expect(wf.status).toBe(201);
    const run = await call(`/t/${slug}/workflows/ola/run`, { method: "POST", headers: h });
    expect(run.status).toBe(202);
    expect(((await run.json()) as any).workflow).toBe("ola");
    const runs = (await (await call(`/t/${slug}/runs?limit=5`, { headers: h })).json()) as any[];
    expect(runs[0].workflow_slug).toBe("ola");
    expect((await (await call(`/t/${slug}/workflows?visibility=members`, { headers: h })).json()) as any[]).toHaveLength(1);
    const md = await call(`/t/${slug}/workflows/ola/skill`, { headers: h });
    expect(md.headers.get("content-type")).toContain("text/markdown");
    expect(await md.text()).toContain("name: ola");
    expect(((await (await call(`/t/${slug}/workflows/ola/skill?format=json`, { headers: h })).json()) as any).steps[0].do).toBe("emit");
    expect(((await (await call(`/t/${slug}/workflows/ola`, { method: "DELETE", headers: h })).json()) as any).enabled).toBe(false);

    const ev = (await (await post("/events/coisa.feita", { entity_id: e.id })).json()) as any;
    expect(ev).toMatchObject({ type: "coisa.feita", delivered: 0 });
    const log = (await (await call(`/t/${slug}/log?entity=${e.id}&limit=50`, { headers: h })).json()) as any[];
    expect(log.map((x) => x.type)).toContain("coisa.feita");
    expect(((await (await call(`/t/${slug}/log/verify`, { headers: h })).json()) as any).ok).toBe(true);

    expect((await call(`/t/${slug}/entities/${e.id}`, { method: "DELETE", headers: h })).status).toBe(200);
    const nf = await call(`/t/${slug}/xyz`, { headers: h });
    expect(nf.status).toBe(404);
    expect(((await nf.json()) as any).code).toBe("NOT_FOUND");
    expect((await call(`/t/${slug}/runs`, { method: "POST", headers: h })).status).toBe(404);

    await admin("suspend_tenant", { tenant: slug });
    expect((await call(`/t/${slug}`, { headers: h })).status).toBe(423);
    await admin("resume_tenant", { tenant: slug });
    expect((await call(`/t/${slug}`, { headers: h })).status).toBe(200);
  });

  it("comandos admin: capacidade, onboard, erros", async () => {
    const { slug, stub } = await newTenant("cmd");
    const g = await admin("grant_capability", { tenant: slug, capability: "inventario-de-maquinas" });
    expect(g.result).toMatchObject({ tenant: slug, capability: "inventario-de-maquinas" });
    const o = await admin("onboard", { tenant: slug, kind: "machine", input: { name: "Torno" } });
    expect(o.result.workflow).toBe("onboard-machine");
    const fichas = await until(() => stub.listEntities({ kind: "object" }), (l: any) => l.items.length === 1);
    expect(fichas.items[0].data).toEqual({ tipo: "ficha_de_inventario" });
    const rv = await admin("revoke_capability", { tenant: slug, capability: "inventario-de-maquinas" });
    expect(rv.result).toEqual({ workflow: "inventario-de-maquinas", enabled: false });
    expect(await admin("grant_capability", { tenant: slug, capability: "nada" })).toMatchObject({ status: "error", result: { error: "capacidade não existe no catálogo: nada" } });
    expect(await admin("onboard", { tenant: slug, kind: "workflow" })).toMatchObject({ status: "error", result: { error: "kind: person, agent, machine, object, app" } });
    expect(await admin("provision_tenant", { slug: "X" })).toMatchObject({ status: "error" });
    const unknown = await call("/admin/commands", { method: "POST", headers: ADMIN, body: JSON.stringify({ command: "voar" }) });
    expect(unknown.status).toBe(400);
  });

  it("fila do admin (Cloudflare Queue): roda, descarta o inválido e o recusado, devolve o passageiro", async () => {
    const { slug, id } = await newTenant("fila");
    const msgs = [
      { id: "ok", timestamp: new Date(), attempts: 1, body: { command: "snapshot_tenant", args: { tenant: slug } } },
      { id: "texto", timestamp: new Date(), attempts: 1, body: JSON.stringify({ command: "suspend_tenant", args: { tenant: slug } }) },
      { id: "token", timestamp: new Date(), attempts: 1, body: { command: "issue_token", args: { tenant: slug } } },
      { id: "lixo", timestamp: new Date(), attempts: 1, body: "não é json" },
      { id: "recusado", timestamp: new Date(), attempts: 1, body: { command: "snapshot_tenant", args: { tenant: "nao-existe" } } },
    ];
    const batch = createMessageBatch<unknown>("powerhouse-lab-admin", msgs);
    const ctx = createExecutionContext();
    await worker.queue(batch, env);
    const r = await getQueueResult(batch, ctx);
    expect(r.explicitAcks.sort()).toEqual(["lixo", "ok", "recusado", "texto", "token"]);
    expect(r.retryMessages).toEqual([]);
    expect((await env.BLOBS.list({ prefix: `tenants/${id}/snapshots/` })).objects.length).toBeGreaterThan(0);
    expect(await env.DB.prepare("SELECT status FROM tenants WHERE slug = ?").bind(slug).first("status")).toBe("suspended");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens t JOIN tenants x ON x.id = t.tenant_id WHERE x.slug = ?").bind(slug).first("n")).toBe(0);

    // Falha passageira (sem status do Lab): volta para a fila.
    const real = env.DB.prepare.bind(env.DB);
    const broken = createMessageBatch<unknown>("powerhouse-lab-admin", [{ id: "caiu", timestamp: new Date(), attempts: 1, body: { command: "resume_tenant", args: { tenant: slug } } }]);
    const ctx2 = createExecutionContext();
    (env.DB as any).prepare = () => { throw new Error("D1 fora do ar"); };
    try {
      await worker.queue(broken, env);
    } finally {
      (env.DB as any).prepare = real;
    }
    expect((await getQueueResult(broken, ctx2)).retryMessages.map((m) => m.msgId)).toEqual(["caiu"]);
  });
});
