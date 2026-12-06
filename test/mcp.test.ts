import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { call, mcp, miniId, mockJwks, newTenant, operator, rpcResult, token, tool, until } from "./helpers";

beforeAll(mockJwks);

describe("MCP: porta de entrada", () => {
  it("metadados de recurso protegido (RFC 9728)", async () => {
    const r = await call("/.well-known/oauth-protected-resource/mcp");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      resource: env.MCP_RESOURCE_URL,
      authorization_servers: [env.AUTH_ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "email", "profile", "offline_access"],
      resource_name: "Powerhouse Lab",
    });
  });

  it("só POST, sem Origin estranho, com token válido do cliente do Lab", async () => {
    expect((await call("/mcp")).status).toBe(405);
    expect((await call("/mcp", { method: "POST", headers: { origin: "https://mal.example" } })).status).toBe(403);
    const anon = await mcp(null, "tools/list");
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://lab.danpowerhouse.com/.well-known/oauth-protected-resource/mcp"',
    );
    const sub = crypto.randomUUID();
    expect((await mcp(await token(sub, { client_id: "outro" }), "tools/list")).status).toBe(401);
    expect((await mcp(await token(sub, { role: "anon" }), "tools/list")).status).toBe(401);
    expect((await mcp(await token(sub, { is_anonymous: true }), "tools/list")).status).toBe(401);
    const notOp = await mcp(await token(sub), "tools/list");
    expect(notOp.status).toBe(403);
    expect(await notOp.json()).toEqual({ error: "NOT_AN_OPERATOR", supabase_user_id: sub });
    const seen = await env.DB.prepare("SELECT * FROM identities WHERE user_id = ?").bind(sub).first<any>();
    expect(seen).toMatchObject({ email: `${sub.slice(0, 8)}@exemplo.pt`, name: "Pessoa Teste" });
  });
});

describe("MCP: ferramentas", () => {
  it("lista as ferramentas", async () => {
    const sub = crypto.randomUUID();
    await operator(sub);
    const r = await rpcResult(await mcp(await token(sub), "tools/list"));
    expect(r.tools.map((t: any) => t.name)).toEqual([
      "lab_overview", "search", "get_entity", "register", "update_entity", "relate", "save_workflow", "read_skill", "run_workflow", "run_status", "invite", "emit_event",
    ]);
  });

  it("fluxo de um editor: visão geral, presença, cadastro, busca, edição, relação, workflow, evento", async () => {
    const { id: tid, slug, stub } = await newTenant("mcp");
    const sub = crypto.randomUUID();
    await operator(sub, "editor", slug);
    const tk = await token(sub);

    const ov = await tool(tk, "lab_overview");
    expect(ov.isError).toBe(false);
    expect(ov.data.you).toMatchObject({ mini_id: sub, role: "editor" });
    expect(ov.data.tenants.map((t: any) => t.slug)).toEqual([slug]);
    expect(ov.data.focus.tenant).toBe(slug);
    expect(ov.data.focus.workflows).toHaveLength(8);

    const me = await stub.getEntity(sub);
    expect(me).toMatchObject({ kind: "person", name: "Pessoa Teste" });
    const link = await env.DB.prepare("SELECT entity_id FROM identity_tenants WHERE user_id = ? AND tenant_id = ?").bind(sub, tid).first<any>();
    expect(link.entity_id).toBe(sub);

    const reg = await tool(tk, "register", { kind: "agent", name: "Robô", owner_id: sub, fields: { model: "m1" } });
    expect(reg.isError).toBe(false);
    expect(reg.data.status).toBe("done");
    expect(reg.data.entity).toMatchObject({ kind: "agent", name: "Robô", owner_id: sub });
    const agentId = reg.data.entity.id;

    const found = await tool(tk, "search", { q: "Robô", kind: "agent" });
    expect(found.data.items.map((i: any) => i.id)).toEqual([agentId]);

    const got = await tool(tk, "get_entity", { id: agentId });
    expect(got.data.entity.relations.out[0]).toMatchObject({ predicate: "responde_a", to_id: sub });
    expect(got.data.history.length).toBeGreaterThan(0);

    const up = await tool(tk, "update_entity", { id: agentId, data: { model: "m2" } });
    expect(up.data.entity.data.model).toBe("m2");

    const obj = await stub.upsertEntity({ kind: "object", name: "Mesa" });
    const rel = await tool(tk, "relate", { from: obj.id, predicate: "usa", to: agentId });
    expect(rel.data.relation).toMatchObject({ from_id: obj.id, to_id: agentId });

    const saved = await tool(tk, "save_workflow", {
      slug: "minha-rotina", name: "Minha rotina",
      steps: [{ id: "espera", do: "wait_for_event", with: { type: "ok.{{run.id}}", timeout: "1 hour" } }],
    });
    expect(saved.data.workflow).toMatchObject({ slug: "minha-rotina", type: "user", visibility: "private", owner_id: sub, trigger: "manual", steps: 1 });
    expect(saved.data.workflow.skill).toBe(`tenants/${tid}/minha-rotina/`);
    const sk = await tool(tk, "read_skill", { workflow: "minha-rotina" });
    expect(sk.data).toMatchObject({ name: "minha-rotina", type: "user", visibility: "private", owner_id: sub, steps: [{ id: "espera", do: "wait_for_event" }] });
    const sys2 = await tool(tk, "read_skill", { workflow: "onboard-person" });
    expect(sys2.data.instructions).toContain("## Entradas");

    const run = await tool(tk, "run_workflow", { workflow: "minha-rotina", wait_seconds: 3 });
    expect(run.data.status).toBe("waiting");
    expect(run.data.steps).toEqual([{ id: "espera", do: "wait_for_event" }]);
    expect(run.data.waiting_for).toEqual([`ok_${run.data.run_id}`]);
    expect(run.data.you_id).toBe(sub);

    const ev = await tool(tk, "emit_event", { type: `ok.${run.data.run_id}`, payload: { by: sub } });
    expect(ev.data.delivered).toBe(1);
    const st = await until(() => tool(tk, "run_status", { run_id: run.data.run_id }), (r) => r.data.status === "done");
    expect(st.data.result.espera).toEqual({ by: sub });

    const sys = await tool(tk, "save_workflow", { slug: "onboard-person", name: "x", visibility: "admins", steps: [{ id: "a", do: "emit" }] });
    expect(sys.isError).toBe(true);
    expect(sys.data.code).toBe("READ_ONLY");

    const nf = await tool(tk, "get_entity", { id: "obj_nao_existe" });
    expect(nf.data).toMatchObject({ code: "NOT_FOUND", detail: "entidade não encontrada: obj_nao_existe" });
  });

  it("viewer só lê; tenant fora da lista é proibido", async () => {
    const { slug } = await newTenant("mcpv");
    const other = await newTenant("mcpo");
    const sub = crypto.randomUUID();
    await operator(sub, "viewer", slug);
    const tk = await token(sub);
    expect((await tool(tk, "search", { tenant: slug })).isError).toBe(false);
    const w = await tool(tk, "update_entity", { tenant: slug, id: sub, name: "x" });
    expect(w.data.code).toBe("READ_ONLY");
    const f = await tool(tk, "search", { tenant: other.slug });
    expect(f.data).toMatchObject({ code: "TENANT_FORBIDDEN", detail: other.slug });
    const nf = await tool(tk, "search", { tenant: "nao-existe" });
    expect(nf.data.code).toBe("TENANT_NOT_FOUND");
  });
});

describe("MCP: convite", () => {
  it("só owner convida", async () => {
    const { slug } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await operator(sub, "editor", slug);
    const r = await tool(await token(sub), "invite", { tenant: slug, email: "nova@x.pt" });
    expect(r.data.code).toBe("OWNER_ONLY");
  });

  it("owner convida: mini-ID manda o e-mail, a pessoa entra no tenant e ganha acesso só a ele", async () => {
    const { id: tid, slug, stub } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await operator(sub, "owner", "*");
    const newId = crypto.randomUUID();
    miniId.calls = [];
    miniId.respond = () => Response.json({ user_id: newId, status: "invited" }, { status: 201 });

    const r = await tool(await token(sub), "invite", { tenant: slug, email: "Nova@X.pt", name: "Nova", role: "editor" });
    expect(r.isError).toBe(false);
    expect(r.data).toEqual({
      tenant: slug,
      person: { id: newId, email: "nova@x.pt", name: "Nova" },
      invitation: "sent",
      operator: { role: "editor", tenants: slug, revoked_at: null },
    });
    expect(miniId.calls).toEqual([{ authorization: `Bearer ${env.LAB_INVITE_TOKEN}`, body: { email: "nova@x.pt", invited_by: sub } }]);
    const person = await stub.getEntity(newId);
    expect(person).toMatchObject({ kind: "person", name: "Nova", data: { email: "nova@x.pt", identity: { provider: "mini-id", user_id: newId } } });
    const link = await env.DB.prepare("SELECT entity_id FROM identity_tenants WHERE user_id = ? AND tenant_id = ?").bind(newId, tid).first<any>();
    expect(link.entity_id).toBe(newId);
    expect((await stub.events(20, newId)).map((e: any) => e.type)).toContain("person.invited");

    // a pessoa entra depois pelo Claude: já é operadora do tenant e é a mesma pessoa
    const ov = await tool(await token(newId, { email: "nova@x.pt" }), "lab_overview");
    expect(ov.data.you).toMatchObject({ mini_id: newId, role: "editor" });
    expect(ov.data.tenants.map((t: any) => t.slug)).toEqual([slug]);
  });

  it("conta existente: não manda outro e-mail e não muda o acesso que ela já tem", async () => {
    const { slug } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await operator(sub, "owner", "*");
    const existing = crypto.randomUUID();
    await operator(existing, "viewer", "outro-tenant");
    miniId.respond = () => Response.json({ error: "ALREADY_EXISTS", user_id: existing }, { status: 409 });
    const r = await tool(await token(sub), "invite", { tenant: slug, email: "ja@x.pt", role: "owner" });
    expect(r.data.invitation).toBe("already_has_account");
    expect(r.data.operator).toEqual({ role: "viewer", tenants: "outro-tenant", revoked_at: null });
  });

  it("mini-ID indisponível: erro claro e nada criado", async () => {
    const { slug, stub } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await operator(sub, "owner", "*");
    miniId.respond = () => Response.json({ error: "INVITES_DISABLED" }, { status: 503 });
    const r = await tool(await token(sub), "invite", { tenant: slug, email: "x@x.pt" });
    expect(r.data).toMatchObject({ code: "INVITES_UNAVAILABLE", detail: "mini-ID respondeu 503 (INVITES_DISABLED)" });
    expect((await stub.listEntities({ kind: "person", q: "x@x.pt" })).items).toHaveLength(0);
  });
});
