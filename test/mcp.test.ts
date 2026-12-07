import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { call, labAdmin, mcp, member, miniId, mockJwks, newTenant, rpcResult, token, tool, until } from "./helpers";

beforeAll(mockJwks);

describe("MCP: porta de entrada", () => {
  it("metadados de recurso protegido (RFC 9728)", async () => {
    const r = await call("/.well-known/oauth-protected-resource/mcp");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      resource: env.MCP_RESOURCE_URL,
      authorization_servers: [env.AUTH_ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "email", "profile"],
      resource_name: "Powerhouse Lab",
    });
    // A API HTTP aceita os mesmos tokens: a raiz aponta para os mesmos metadados.
    expect(await (await call("/.well-known/oauth-protected-resource")).json()).toMatchObject({ resource: env.MCP_RESOURCE_URL });
  });

  it("porta do OAuthResourceServer: token válido do cliente do Lab, audiência do /mcp, algum acesso, só POST, sem Origin estranho", async () => {
    const anon = await mcp(null, "tools/list");
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://lab.danpowerhouse.com/.well-known/oauth-protected-resource/mcp"',
    );
    const adminSub = crypto.randomUUID();
    await labAdmin(adminSub);
    const admin = await token(adminSub);
    expect((await call("/mcp", { headers: { authorization: `Bearer ${admin}` } })).status).toBe(405);
    expect((await call("/mcp", { method: "POST", headers: { authorization: `Bearer ${admin}`, origin: "https://mal.example" } })).status).toBe(403);
    const sub = crypto.randomUUID();
    // token de outra audiência (ex.: "authenticated" de outro app do mini-ID) não entra no /mcp
    expect((await mcp(await token(sub, { aud: "authenticated" }), "tools/list")).status).toBe(401);
    expect((await mcp(await token(sub, { client_id: "outro" }), "tools/list")).status).toBe(401);
    expect((await mcp(await token(sub, { role: "anon" }), "tools/list")).status).toBe(401);
    expect((await mcp(await token(sub, { is_anonymous: true }), "tools/list")).status).toBe(401);
    const none = await mcp(await token(sub), "tools/list");
    expect(none.status).toBe(403);
    expect(await none.json()).toMatchObject({ code: "NO_ACCESS", status: 403, user_id: sub });
    const seen = await env.DB.prepare("SELECT * FROM identities WHERE user_id = ?").bind(sub).first<any>();
    expect(seen).toMatchObject({ email: `${sub.slice(0, 8)}@exemplo.pt`, name: "Pessoa Teste" });

    // presença sem papel não dá acesso
    const { id: tid } = await newTenant("mcpn");
    await env.DB.prepare("INSERT INTO memberships (user_id, tenant_id, entity_id) VALUES (?, ?, ?)").bind(sub, tid, sub).run();
    expect((await mcp(await token(sub), "tools/list")).status).toBe(403);
  });
});

describe("MCP: ferramentas", () => {
  it("lista as ferramentas", async () => {
    const sub = crypto.randomUUID();
    await labAdmin(sub);
    const r = await rpcResult(await mcp(await token(sub), "tools/list"));
    expect(r.tools.map((t: any) => t.name)).toEqual([
      "lab_overview", "me", "search", "get_entity", "register", "update_entity", "relate", "save_workflow", "read_skill",
      "set_workflow_visibility", "run_workflow", "run_status", "invite", "emit_event",
    ]);
  });

  it("fluxo de um admin do tenant: visão geral, presença, cadastro, busca, edição, relação, workflow, evento", async () => {
    const { id: tid, slug, stub } = await newTenant("mcp");
    const sub = crypto.randomUUID();
    await member(sub, tid, "admin");
    const tk = await token(sub);

    const ov = await tool(tk, "lab_overview");
    expect(ov.isError).toBe(false);
    expect(ov.data.you).toMatchObject({ mini_id: sub, lab_admin: false, role: "admin" });
    expect(ov.data.tenants.map((t: any) => [t.slug, t.role])).toEqual([[slug, "admin"]]);
    expect(ov.data.focus.tenant).toBe(slug);
    // sistema não aparece para o admin do tenant
    expect(ov.data.focus.workflows.map((w: any) => w.slug).sort()).toEqual(["aprovacao-de-cadastro", "backup-diario"]);

    const me = await stub.getEntity(sub);
    expect(me).toMatchObject({ kind: "person", name: "Pessoa Teste" });
    const link = await env.DB.prepare("SELECT entity_id, role FROM memberships WHERE user_id = ? AND tenant_id = ?").bind(sub, tid).first<any>();
    expect(link).toEqual({ entity_id: sub, role: "admin" });

    const reg = await tool(tk, "register", { kind: "agent", name: "Robô", owner_id: sub, fields: { model: "m1" } });
    expect(reg.isError).toBe(false);
    expect(reg.data.status).toBe("done");
    expect(reg.data.entity).toMatchObject({ kind: "agent", name: "Robô", owner_id: sub });
    const agentId = reg.data.entity.id;

    const found = await tool(tk, "search", { q: "Robô", kind: "agent" });
    expect(found.data.items.map((i: any) => i.id)).toEqual([agentId]);
    const wfs = await tool(tk, "search", { kind: "workflow" });
    expect(wfs.data.items.map((i: any) => i.slug).sort()).toEqual(["aprovacao-de-cadastro", "backup-diario"]);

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
    expect((await tool(tk, "read_skill", { workflow: "onboard-person" })).data.code).toBe("NOT_FOUND");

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
    expect(sys.data.code).toBe("FORBIDDEN");

    const nf = await tool(tk, "get_entity", { id: "obj_nao_existe" });
    expect(nf.data).toMatchObject({ code: "NOT_FOUND", detail: "entidade não encontrada: obj_nao_existe" });
  });

  it("admin do Lab vê tudo, inclusive os workflows de sistema, em todos os tenants", async () => {
    const a = await newTenant("mcpl");
    await newTenant("mcpl");
    const sub = crypto.randomUUID();
    await labAdmin(sub);
    const tk = await token(sub);
    const ov = await tool(tk, "lab_overview", { tenant: a.slug });
    expect(ov.data.you).toMatchObject({ lab_admin: true, role: "lab" });
    expect(ov.data.focus.workflows).toHaveLength(8);
    expect((await tool(tk, "read_skill", { tenant: a.slug, workflow: "onboard-person" })).data.instructions).toContain("## Entradas");
    expect(ov.data.tenants.length).toBeGreaterThan(1);
    expect((await tool(tk, "lab_overview")).data.focus).toBeNull();
  });

  it("membro: lê o registro, usa workflows members, cria os próprios private e não escreve no resto", async () => {
    const { id: tid, slug, stub } = await newTenant("mcpm");
    const admin = crypto.randomUUID();
    const sub = crypto.randomUUID();
    await member(admin, tid, "admin");
    await member(sub, tid, "member");
    const ta = await token(admin);
    const tk = await token(sub);

    // admin cria um do tenant para todos e um privado dele
    await tool(ta, "save_workflow", { slug: "de-todos", name: "De todos", visibility: "members", steps: [{ id: "a", do: "emit", with: { type: "todos.ok" } }] });
    await tool(ta, "save_workflow", { slug: "do-admin", name: "Do admin", steps: [{ id: "a", do: "emit", with: { type: "admin.ok" } }] });
    const adminRun = await tool(ta, "run_workflow", { workflow: "backup-diario", wait_seconds: 5 });

    expect((await tool(tk, "search", { tenant: slug })).isError).toBe(false);
    const ov = await tool(tk, "lab_overview");
    expect(ov.data.you.role).toBe("member");
    expect(ov.data.focus.workflows.map((w: any) => w.slug)).toEqual(["de-todos"]);
    expect(ov.data.focus.recent_runs).toEqual([]);
    expect((await tool(tk, "run_status", { run_id: adminRun.data.run_id })).data.code).toBe("NOT_FOUND");
    expect((await tool(tk, "read_skill", { workflow: "do-admin" })).data.code).toBe("NOT_FOUND");
    expect((await tool(tk, "read_skill", { workflow: "backup-diario" })).data.code).toBe("NOT_FOUND");

    const r = await tool(tk, "run_workflow", { workflow: "de-todos", wait_seconds: 5 });
    expect(r.data.status).toBe("done");
    expect((await tool(tk, "lab_overview")).data.focus.recent_runs.map((x: any) => x.id)).toEqual([r.data.run_id]);
    expect((await tool(tk, "run_workflow", { workflow: "backup-diario" })).data.code).toBe("NOT_FOUND");
    expect((await tool(tk, "run_workflow", { workflow: "do-admin" })).data.code).toBe("NOT_FOUND");

    const mine = await tool(tk, "save_workflow", { slug: "meu", name: "Meu", steps: [{ id: "a", do: "emit", with: { type: "meu.ok" } }] });
    expect(mine.data.workflow).toMatchObject({ visibility: "private", owner_id: sub });
    const myRun = await tool(tk, "run_workflow", { workflow: "meu", wait_seconds: 5 });
    expect(myRun.data.status).toBe("done");

    for (const [name, args] of [
      ["save_workflow", { slug: "x", name: "X", visibility: "members", steps: [{ id: "a", do: "snapshot" }] }],
      ["save_workflow", { slug: "de-todos", name: "Troca", steps: [{ id: "a", do: "snapshot" }] }],
      ["save_workflow", { slug: "y", name: "Y", owner_id: admin, steps: [{ id: "a", do: "snapshot" }] }],
      ["register", { kind: "object", name: "Mesa" }],
      ["update_entity", { id: sub, name: "Outro" }],
      ["emit_event", { type: "qualquer" }],
      ["set_workflow_visibility", { workflow: "meu", visibility: "members" }],
      ["invite", { email: "a@b.pt" }],
    ] as const) {
      expect((await tool(tk, name, args as any)).data.code, name).toBe("FORBIDDEN");
    }

    // admin do tenant vê o modelo privado do membro, mas não a execução
    const seen = await tool(ta, "read_skill", { workflow: "meu" });
    expect(seen.data.owner_id).toBe(sub);
    expect((await tool(ta, "run_status", { run_id: myRun.data.run_id })).data.code).toBe("NOT_FOUND");
    expect((await tool(ta, "run_workflow", { workflow: "meu" })).data.code).toBe("FORBIDDEN");
    expect((await tool(ta, "lab_overview")).data.focus.recent_runs.map((x: any) => x.id)).not.toContain(myRun.data.run_id);

    // promoção pelo admin: passa a valer para todos
    const pr = await tool(ta, "set_workflow_visibility", { workflow: "meu", visibility: "members" });
    expect(pr.data.workflow).toMatchObject({ slug: "meu", type: "tenant", visibility: "members", owner_id: sub });
    expect((await stub.readSkill("meu")).origin).toBe(`promoted:${sub}`);
    expect((await tool(ta, "set_workflow_visibility", { workflow: "backup-diario", visibility: "members" })).data.code).toBe("CONFLICT");
  });

  it("tenant sem papel é proibido; tenant que não existe é avisado", async () => {
    const { id: tid, slug } = await newTenant("mcpv");
    const other = await newTenant("mcpo");
    const sub = crypto.randomUUID();
    await member(sub, tid, "member");
    const tk = await token(sub);
    expect((await tool(tk, "search", { tenant: slug })).isError).toBe(false);
    const f = await tool(tk, "search", { tenant: other.slug });
    expect(f.data).toMatchObject({ code: "TENANT_FORBIDDEN", detail: other.slug });
    const nf = await tool(tk, "search", { tenant: "nao-existe" });
    expect(nf.data.code).toBe("TENANT_NOT_FOUND");
  });
});

describe("MCP: convite", () => {
  it("membro não convida", async () => {
    const { id: tid, slug } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await member(sub, tid, "member");
    const r = await tool(await token(sub), "invite", { tenant: slug, email: "nova@x.pt" });
    expect(r.data.code).toBe("FORBIDDEN");
  });

  it("admin do tenant convida: mini-ID manda o e-mail, a pessoa entra no tenant com o papel", async () => {
    const { id: tid, slug, stub } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await member(sub, tid, "admin");
    const newId = crypto.randomUUID();
    miniId.calls = [];
    miniId.respond = () => Response.json({ user_id: newId, status: "invited" }, { status: 201 });

    const r = await tool(await token(sub), "invite", { tenant: slug, email: "Nova@X.pt", name: "Nova", role: "member" });
    expect(r.isError).toBe(false);
    expect(r.data).toEqual({
      tenant: slug,
      person: { id: newId, email: "nova@x.pt", name: "Nova" },
      invitation: "sent",
      membership: { role: "member", revoked_at: null },
    });
    expect(miniId.calls).toEqual([{ authorization: `Bearer ${env.LAB_INVITE_TOKEN}`, body: { email: "nova@x.pt", invited_by: sub } }]);
    const person = await stub.getEntity(newId);
    expect(person).toMatchObject({ kind: "person", name: "Nova", data: { email: "nova@x.pt", identity: { provider: "mini-id", user_id: newId } } });
    expect((await stub.events(20, newId)).map((e: any) => e.type)).toContain("person.invited");

    // a pessoa entra depois pelo Claude: já é membro do tenant e é a mesma pessoa
    const ov = await tool(await token(newId, { email: "nova@x.pt" }), "lab_overview");
    expect(ov.data.you).toMatchObject({ mini_id: newId, role: "member" });
    expect(ov.data.tenants.map((t: any) => t.slug)).toEqual([slug]);
  });

  it("conta existente: não manda outro e-mail e não muda o papel que ela já tem", async () => {
    const { id: tid, slug } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await labAdmin(sub);
    const existing = crypto.randomUUID();
    await member(existing, tid, "member");
    miniId.respond = () => Response.json({ error: "ALREADY_EXISTS", user_id: existing }, { status: 409 });
    const r = await tool(await token(sub), "invite", { tenant: slug, email: "ja@x.pt", role: "admin" });
    expect(r.data.invitation).toBe("already_has_account");
    expect(r.data.membership).toEqual({ role: "member", revoked_at: null });
  });

  it("mini-ID indisponível: erro claro e nada criado", async () => {
    const { slug, stub } = await newTenant("inv");
    const sub = crypto.randomUUID();
    await labAdmin(sub);
    miniId.respond = () => Response.json({ error: "INVITES_DISABLED" }, { status: 503 });
    const r = await tool(await token(sub), "invite", { tenant: slug, email: "x@x.pt" });
    expect(r.data).toMatchObject({ code: "INVITES_UNAVAILABLE", detail: "mini-ID respondeu 503 (INVITES_DISABLED)" });
    expect((await stub.listEntities({ kind: "person", q: "x@x.pt" })).items).toHaveLength(0);
  });
});
