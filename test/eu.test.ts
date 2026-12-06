import { beforeAll, describe, expect, it } from "vitest";
import { ADMIN, call, labAdmin, member, mockJwks, newTenant, token, tool } from "./helpers";

beforeAll(mockJwks);

const as = (tk: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${tk}`, "content-type": "application/json", ...extra });
const get = async (path: string, tk: string) => {
  const r = await call(path, { headers: as(tk) });
  return { status: r.status, body: (await r.json()) as any };
};
const post = async (path: string, tk: string, body?: unknown) => {
  const r = await call(path, { method: "POST", headers: as(tk), body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};

describe("GET /me e a ferramenta me", () => {
  it("sem token: 401; sem papel: 403 NO_ACCESS", async () => {
    const r = await call("/me");
    expect(r.status).toBe(401);
    expect(((await r.json()) as any).code).toBe("UNAUTHENTICATED");
    const nobody = await get("/me", await token(crypto.randomUUID()));
    expect(nobody).toMatchObject({ status: 403, body: { code: "NO_ACCESS" } });
    expect((await call("/me", { headers: ADMIN })).status).toBe(401);
  });

  it("membro: tenants, papel, permissões, workflows visíveis com o schema da entrada; o MCP dá o mesmo", async () => {
    const { id: tid, slug } = await newTenant("eu");
    const adm = crypto.randomUUID();
    const sub = crypto.randomUUID();
    await member(adm, tid, "admin");
    await member(sub, tid, "member");
    const ta = await token(adm);
    const tk = await token(sub);
    await post(`/t/${slug}/workflows`, ta, {
      slug: "pedido-de-compra", name: "Pedido de compra", visibility: "members",
      definition: {
        input: { type: "object", properties: { item: { type: "string", minLength: 1 }, quantidade: { type: "integer", minimum: 1 } }, required: ["item"], additionalProperties: false },
        steps: [{ id: "a", do: "emit", with: { type: "compra.pedida" } }],
      },
    });

    const me = await get("/me", tk);
    expect(me.status).toBe(200);
    expect(me.body.you).toMatchObject({ id: sub, lab_admin: false });
    expect(me.body.tenants).toEqual([{ id: tid, slug, name: expect.any(String), status: "active", role: "member" }]);
    expect(me.body.tenant).toMatchObject({ slug, role: "member", can: { write_registry: false, register: false, save_workflow: ["private"], read_log: false }, register: [] });
    expect(me.body.tenant.workflows).toEqual([
      expect.objectContaining({ slug: "pedido-de-compra", visibility: "members", can_run: true, input: expect.objectContaining({ required: ["item"] }) }),
    ]);

    const viaMcp = await tool(tk, "me", { tenant: slug });
    expect(viaMcp.data).toEqual((await get(`/me?tenant=${slug}`, tk)).body);

    const adminView = await get(`/me?tenant=${slug}`, ta);
    expect(adminView.body.tenant.can).toMatchObject({ register: true, invite: true, see_system_workflows: false });
    expect(adminView.body.tenant.register.map((r: any) => r.kind).sort()).toEqual(["agent", "app", "machine", "object", "person"]);
    expect(adminView.body.tenant.workflows.map((w: any) => w.slug)).not.toContain("onboard-person");

    const other = await newTenant("eu2");
    expect(await get(`/me?tenant=${other.slug}`, tk)).toMatchObject({ status: 403, body: { code: "TENANT_FORBIDDEN" } });
  });

  it("admin do Lab com vários tenants: escolhe o tenant; vê os de sistema", async () => {
    const a = await newTenant("eu3");
    await newTenant("eu4");
    const sub = crypto.randomUUID();
    await labAdmin(sub);
    const tk = await token(sub);
    const me = await get("/me", tk);
    expect(me.body.tenant).toBeNull();
    expect(me.body.tenants.length).toBeGreaterThan(1);
    const detail = await get(`/me?tenant=${a.slug}`, tk);
    expect(detail.body.tenant.can.see_system_workflows).toBe(true);
    expect(detail.body.tenant.workflows.map((w: any) => w.slug)).toContain("onboard-person");
  });
});

describe("HTTP com token do mini-ID respeita o papel", () => {
  it("membro lê, roda o que vê e cria só o próprio private; admin escreve; o ator fica no log", async () => {
    const { id: tid, slug } = await newTenant("pap");
    const adm = crypto.randomUUID();
    const sub = crypto.randomUUID();
    await member(adm, tid, "admin");
    await member(sub, tid, "member");
    const ta = await token(adm);
    const tk = await token(sub);
    const T = `/t/${slug}`;

    expect((await post(`${T}/workflows`, ta, { slug: "de-todos", name: "De todos", visibility: "members", definition: { steps: [{ id: "a", do: "emit", with: { type: "x" } }] } })).status).toBe(201);
    const obj = await post(`${T}/entities`, ta, { kind: "object", name: "Mesa" });
    expect(obj.status).toBe(201);

    expect((await get(`${T}/entities?kind=object`, tk)).body.items.map((i: any) => i.id)).toEqual([obj.body.id]);
    expect((await get(`${T}/entities?kind=workflow`, tk)).body.items.map((i: any) => i.slug)).toEqual(["de-todos"]);
    for (const [method, path, body] of [
      ["POST", "/entities", { kind: "object", name: "X" }],
      ["PATCH", `/entities/${obj.body.id}`, { name: "Y" }],
      ["POST", "/events/qualquer", {}],
      ["POST", "/onboard/object", { name: "Z" }],
    ] as const) {
      const r = await call(`${T}${path}`, { method, headers: as(tk), body: JSON.stringify(body) });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(((await r.json()) as any).code).toBe("FORBIDDEN");
    }
    expect((await get(`${T}/log`, tk)).status).toBe(403);

    const mine = await post(`${T}/workflows`, tk, { slug: "meu", name: "Meu", definition: { steps: [{ id: "a", do: "emit", with: { type: "meu" } }] } });
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({ visibility: "private", owner_id: sub });
    expect((await post(`${T}/workflows`, tk, { slug: "y", name: "Y", visibility: "members", definition: { steps: [{ id: "a", do: "snapshot" }] } })).status).toBe(403);
    expect((await post(`${T}/workflows`, tk, { slug: "de-todos", name: "Troca", definition: { steps: [{ id: "a", do: "snapshot" }] } })).status).toBe(403);

    expect((await get(`${T}/workflows`, tk)).body.map((w: any) => w.slug).sort()).toEqual(["de-todos", "meu"]);
    expect((await get(`${T}/workflows/backup-diario`, tk)).status).toBe(404);
    expect((await get(`${T}/workflows/onboard-person/skill`, ta)).status).toBe(404);

    const run = await post(`${T}/workflows/meu/run`, tk);
    expect(run.status).toBe(202);
    const adminRun = await post(`${T}/workflows/backup-diario/run`, ta);
    expect(adminRun.status).toBe(202);
    expect((await post(`${T}/workflows/backup-diario/run`, tk)).status).toBe(404);
    expect((await post(`${T}/workflows/meu/run`, ta)).status).toBe(403);
    const runs = (await get(`${T}/runs`, tk)).body.map((r: any) => r.id);
    expect(runs).toContain(run.body.run_id);
    expect(runs).not.toContain(adminRun.body.run_id);
    expect((await get(`${T}/runs`, ta)).body.map((r: any) => r.id)).not.toContain(run.body.run_id);

    const log = await get(`${T}/log?entity=${obj.body.id}`, ta);
    expect(log.body.map((e: any) => e.actor)).toContain(`http:${adm}`);

    const outsider = await token(crypto.randomUUID());
    await member(crypto.randomUUID(), tid, "member");
    expect((await get(T, outsider)).body.code).toBe("NO_ACCESS");
  });

  it("CORS: a Queue chama /me pelo navegador", async () => {
    const r = await call("/me", { method: "OPTIONS", headers: { origin: "https://queue.danpowerhouse.com", "access-control-request-method": "GET" } });
    expect(r.headers.get("access-control-allow-origin")).toBe("https://queue.danpowerhouse.com");
  });
});

describe("schema da entrada (input) dos workflows", () => {
  it("os cadastros conferem a entrada antes de rodar; nada é criado se não bater", async () => {
    const { id: tid, slug, stub } = await newTenant("inp");
    const sub = crypto.randomUUID();
    await member(sub, tid, "admin");
    const tk = await token(sub);
    const before = (await stub.listRuns()).length;
    for (const bad of [{}, { name: "" }, { name: "Ana", email: "não-é-email" }, { name: "Ana", cor: "azul" }]) {
      const r = await post(`/t/${slug}/onboard/person`, tk, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.code).toBe("INVALID");
      expect(r.body.detail).toContain("entrada inválida para onboard-person");
    }
    expect((await stub.listRuns()).length).toBe(before);
    expect((await post(`/t/${slug}/onboard/person`, tk, { name: "Ana", email: "ana@x.pt" })).status).toBe(202);

    const mcpBad = await tool(tk, "register", { tenant: slug, kind: "app", name: "Site", fields: { url: "sem-protocolo" } });
    expect(mcpBad.data.code).toBe("INVALID");
    const sk = await tool(tk, "read_skill", { tenant: slug, workflow: "aprovacao-de-cadastro" });
    expect(sk.data.input).toMatchObject({ required: ["entity_id"] });
  });

  it("schema inválido não é salvo", async () => {
    const { slug } = await newTenant("inp2");
    const r = await call(`/t/${slug}/workflows`, {
      method: "POST", headers: ADMIN,
      body: JSON.stringify({ slug: "ruim", name: "Ruim", definition: { input: { type: "array" }, steps: [{ id: "a", do: "snapshot" }] } }),
    });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).detail).toContain("input precisa ser um JSON Schema com type: object");
  });
});
