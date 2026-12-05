import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { newTenant, settled, uid } from "./helpers";

const err = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

describe("registro de entidades (TenantDO)", () => {
  it("cria com prefixo por tipo, atualiza por kind+slug e mescla data", async () => {
    const { stub } = await newTenant();
    const prefixes: Record<string, string> = { person: "per", agent: "agt", machine: "mch", object: "obj", app: "app" };
    for (const [kind, p] of Object.entries(prefixes)) {
      const e = await stub.upsertEntity({ kind: kind as any, name: `X ${kind}` }, "teste");
      expect(e.id.startsWith(`${p}_`)).toBe(true);
      expect(e).toMatchObject({ kind, status: "active", version: 1, data: {} });
    }
    const a = await stub.upsertEntity({ kind: "object", slug: "mesa", name: "Mesa", data: { cor: "azul", peso: 3 } });
    const b = await stub.upsertEntity({ kind: "object", slug: "mesa", data: { peso: null, pernas: 4 } });
    expect(b.id).toBe(a.id);
    expect(b.version).toBe(2);
    expect(b.name).toBe("Mesa");
    expect(b.data).toEqual({ cor: "azul", pernas: 4 });
  });

  it("valida kind, status, nome, dono e troca de tipo", async () => {
    const { stub } = await newTenant();
    expect(await err(stub.upsertEntity({ kind: "nave", name: "x" } as any))).toContain("[400] kind inválido: nave");
    expect(await err(stub.upsertEntity({ kind: "person", name: "x", status: "zz" }))).toContain("[400] status inválido: zz");
    expect(await err(stub.upsertEntity({ kind: "person" }))).toContain("[400] name é obrigatório");
    expect(await err(stub.upsertEntity({ kind: "person", name: "x", owner_id: "per_nao" }))).toContain("[404] entidade não encontrada: per_nao");
    const p = await stub.upsertEntity({ kind: "person", name: "P" });
    expect(await err(stub.upsertEntity({ id: p.id, kind: "agent" }))).toContain(`[400] a entidade ${p.id} é person, não agent`);
  });

  it("relações: valida predicado, faz upsert e aparece nos dois lados", async () => {
    const { stub } = await newTenant();
    const p = await stub.upsertEntity({ kind: "person", name: "Ana" });
    const a = await stub.upsertEntity({ kind: "agent", name: "Bot" });
    expect(await err(stub.relate(a.id, "Responde-A", p.id))).toContain("[400] predicate deve ser snake_case");
    const r1 = await stub.relate(a.id, "responde_a", p.id, { desde: 1 });
    const r2 = await stub.relate(a.id, "responde_a", p.id, { desde: 2 });
    expect(r2.id).toBe(r1.id);
    expect(r2.data).toEqual({ desde: 2 });
    const ga = await stub.getEntity(a.id);
    expect(ga.relations.out).toHaveLength(1);
    expect(ga.relations.out[0]).toMatchObject({ predicate: "responde_a", to_id: p.id, other_kind: "person", other_name: "Ana" });
    const gp = await stub.getEntity(p.id);
    expect(gp.relations.in[0]).toMatchObject({ from_id: a.id, other_name: "Bot" });
    await stub.unrelate(r1.id);
    expect((await stub.getEntity(a.id)).relations.out).toHaveLength(0);
    expect(await err(stub.unrelate(r1.id))).toContain("[404] relação não encontrada");
  });

  it("lista com filtro, busca e paginação; arquivados ficam de fora", async () => {
    const { stub } = await newTenant();
    for (let i = 0; i < 5; i++) await stub.upsertEntity({ kind: "machine", name: `Máquina ${i}`, slug: `m-${i}` });
    const page1 = await stub.listEntities({ kind: "machine", limit: 3 });
    expect(page1.items).toHaveLength(3);
    expect(page1.next).toBe(page1.items[2].id);
    const page2 = await stub.listEntities({ kind: "machine", limit: 3, after: page1.next });
    expect(page2.items).toHaveLength(2);
    expect(page2.next).toBeNull();
    expect((await stub.listEntities({ q: "m-4" })).items).toHaveLength(1);
    await stub.archiveEntity(page1.items[0].id, "teste");
    expect((await stub.listEntities({ kind: "machine" })).items).toHaveLength(4);
    expect((await stub.listEntities({ kind: "machine", status: "archived" })).items).toHaveLength(1);
  });

  it("projeta no diretório do D1", async () => {
    const { id, stub } = await newTenant();
    const e = await stub.upsertEntity({ kind: "app", name: "Painel", slug: "painel" });
    const row = await env.DB.prepare("SELECT * FROM directory WHERE tenant_id = ? AND entity_id = ?").bind(id, e.id).first<any>();
    expect(row).toMatchObject({ kind: "app", slug: "painel", name: "Painel", status: "active" });
  });

  it("identidade do mini-ID: cria, liga por e-mail, atualiza e arquiva", async () => {
    const { stub } = await newTenant();
    const uuid = () => crypto.randomUUID();
    expect(await err(stub.syncIdentityPerson({ id: "x", email: null, name: null, event: "created" }))).toContain("[400] id do mini-ID inválido");

    const u1 = uuid();
    const c = await stub.syncIdentityPerson({ id: u1, email: "a@x.pt", name: null, event: "created" });
    expect(c.action).toBe("created");
    expect(c.entity).toMatchObject({ id: u1, kind: "person", name: "a", data: { email: "a@x.pt", identity: { provider: "mini-id", user_id: u1 } } });
    const log = await stub.events(10, u1);
    expect(log.map((e: any) => e.type)).toEqual(expect.arrayContaining(["person.identity_created", "person.onboarded"]));

    const manual = await stub.upsertEntity({ kind: "person", name: "Bia", data: { email: "BIA@x.pt" } });
    const u2 = uuid();
    const l = await stub.syncIdentityPerson({ id: u2, email: "bia@x.pt", name: "Beatriz", event: "created" });
    expect(l.action).toBe("linked");
    expect(l.entity.id).toBe(manual.id);
    expect(l.entity.name).toBe("Bia");

    const u = await stub.syncIdentityPerson({ id: u1, email: "a@x.pt", name: "Alice", event: "updated" });
    expect(u).toMatchObject({ action: "updated", entity: { name: "Alice", version: 2 } });
    expect((await stub.syncIdentityPerson({ id: u1, email: null, name: null, event: "deleted" })).action).toBe("archived");
    expect((await stub.syncIdentityPerson({ id: u1, email: null, name: null, event: "deleted" })).action).toBe("noop");
    const back = await stub.syncIdentityPerson({ id: u1, email: "a@x.pt", name: null, event: "updated" });
    expect(back.entity.status).toBe("active");

    const obj = await stub.upsertEntity({ kind: "object", name: "O" });
    void obj;
  });

  it("log encadeado verifica e snapshot vai para o R2", async () => {
    const { id, stub } = await newTenant();
    await stub.upsertEntity({ kind: "person", name: "Ana" });
    const v = await stub.verifyLog();
    expect(v.ok).toBe(true);
    expect(v.events).toBeGreaterThan(3);
    const s = await stub.snapshot("teste");
    expect(s.key.startsWith(`tenants/${id}/snapshots/`)).toBe(true);
    const obj = await env.BLOBS.get(s.key);
    const dump = (await obj!.json()) as any;
    expect(dump.tenant_id).toBe(id);
    expect(dump.entities.length).toBe(s.entities);
  });

  it("init recusa outro tenant no mesmo objeto", async () => {
    const { id, slug, stub } = await newTenant();
    expect(await err(stub.init({ tenantId: `outro_${uid()}`, slug, name: "x" }))).toContain("[409]");
    expect(await stub.init({ tenantId: id, slug, name: "x" })).toEqual({ tenantId: id });
  });
});

describe("espaços de workflows", () => {
  it("instala 6 de sistema + 2 capacidades padrão", async () => {
    const { stub } = await newTenant();
    const all = await stub.listWorkflows();
    expect(all.filter((w: any) => w.scope === "system").map((w: any) => w.slug).sort()).toEqual([
      "offboard-entity", "onboard-agent", "onboard-app", "onboard-machine", "onboard-object", "onboard-person",
    ]);
    expect((await stub.listWorkflows("capability")).map((w: any) => w.slug).sort()).toEqual(["aprovacao-de-cadastro", "backup-diario"]);
  });

  it("protege sistema/capacidade e valida dono, gatilho e passos", async () => {
    const { stub } = await newTenant();
    const def = { steps: [{ id: "a", do: "emit", with: { type: "x" } }] };
    const base = { slug: `w-${uid()}`, name: "W", definition: def };
    expect(await err(stub.upsertWorkflow({ ...base, scope: "system" }, { trusted: false }))).toContain("[403]");
    expect(await err(stub.upsertWorkflow({ ...base, slug: "onboard-person", scope: "operation" }, { trusted: false }))).toContain("[403]");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "nada" } as any))).toContain("[400] scope inválido");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "personal" }))).toContain("[400] workflow pessoal precisa de owner_id de uma pessoa");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "operation", trigger_type: "schedule", schedule_every_seconds: 30 }))).toContain("schedule_every_seconds >= 60");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "operation", trigger_type: "event" }))).toContain("[400] trigger event precisa de event_type");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "operation", definition: { steps: [] } }))).toContain("pelo menos 1 passo");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "operation", definition: { steps: [{ id: "a", do: "voar" }] } })))
      .toContain("[400] ação desconhecida no passo a: voar (use entity.upsert, entity.archive, relation.create, emit, workflow.run, snapshot, blob.put, http, sleep, wait_for_event)");
    expect(await err(stub.upsertWorkflow({ ...base, scope: "operation", definition: { steps: [{ id: "a", do: "emit" }, { id: "a", do: "emit" }] } })))
      .toContain("id de passo repetido: a");
    const p = await stub.upsertEntity({ kind: "person", name: "Dona" });
    const w = await stub.upsertWorkflow({ ...base, scope: "personal", owner_id: p.id });
    expect(w).toMatchObject({ kind: "workflow", scope: "personal", owner_id: p.id, trigger_type: "manual", enabled: 1, definition: def });
  });

  it("desligar impede novas execuções", async () => {
    const { stub } = await newTenant();
    const w = await stub.upsertWorkflow({ slug: "w-off", name: "W", scope: "operation", definition: { steps: [{ id: "a", do: "emit", with: { type: "x" } }] } });
    expect(await stub.disableWorkflow("w-off")).toEqual({ workflow: "w-off", enabled: false });
    expect(await err(stub.startRun(w.id))).toContain("[409] workflow w-off está desligado");
  });
});

describe("executor (Cloudflare Workflows)", () => {
  it("roda passos com variáveis, if e emit", async () => {
    const { stub } = await newTenant();
    await stub.upsertWorkflow({
      slug: "w-basico", name: "Básico", scope: "operation",
      definition: {
        steps: [
          { id: "obj", do: "entity.upsert", with: { kind: "object", slug: "{{input.slug}}", name: "Obj {{input.slug}}" } },
          { id: "pulado", if: "{{input.nao}}", do: "emit", with: { type: "nunca" } },
          { id: "aviso", do: "emit", with: { type: "obj.feito", payload: { entity_id: "{{steps.obj.id}}" } } },
        ],
      },
    });
    const { run_id, workflow } = await stub.startRun("w-basico", { slug: "caixa" }, "teste");
    expect(workflow).toBe("w-basico");
    const run = await settled(stub, run_id);
    expect(run.status).toBe("done");
    expect(run.output.obj).toMatchObject({ kind: "object", slug: "caixa", name: "Obj caixa" });
    expect(run.output.pulado).toBeUndefined();
    expect(run.output.aviso).toMatchObject({ type: "obj.feito", delivered: 0 });
    const types = (await stub.events(50)).map((e: any) => e.type);
    expect(types).toContain("obj.feito");
    expect(types).not.toContain("nunca");
    expect(types).toEqual(expect.arrayContaining(["run.started", "run.done"]));
  });

  it("onboard-agent cria a relação com o responsável", async () => {
    const { stub } = await newTenant();
    const p = await stub.upsertEntity({ kind: "person", name: "Dona" });
    const { run_id } = await stub.startRun("onboard-agent", { name: "Robô", owner_id: p.id, model: "m1" });
    const run = await settled(stub, run_id);
    expect(run.status).toBe("done");
    const agent = await stub.getEntity(run.output.agente.id);
    expect(agent).toMatchObject({ kind: "agent", owner_id: p.id, data: { model: "m1" } });
    expect(agent.relations.out[0]).toMatchObject({ predicate: "responde_a", to_id: p.id });
  });

  it("wait_for_event para e continua com emit (aprovação de cadastro)", async () => {
    const { stub } = await newTenant();
    const p = await stub.upsertEntity({ kind: "person", name: "Nova" });
    const { run_id } = await stub.startRun("aprovacao-de-cadastro", { entity_id: p.id });
    const waiting = await settled(stub, run_id, ["waiting", "error", "done"]);
    expect(waiting.status).toBe("waiting");
    expect(await stub.waitsOf(run_id)).toEqual([`approval_granted_${p.id}`]);
    expect((await stub.getEntity(p.id)).status).toBe("pending");
    const r = await stub.emit(`approval.granted.${p.id}`, { by: "per_chefe" }, "teste");
    expect(r).toMatchObject({ delivered: 1, started: [] });
    const done = await settled(stub, run_id);
    expect(done.status).toBe("done");
    const e = await stub.getEntity(p.id);
    expect(e.status).toBe("active");
    expect(e.data.approved_by).toBe("per_chefe");
  });

  it("evento dispara workflow que escuta, sem disparar a si mesmo", async () => {
    const { stub } = await newTenant();
    await stub.upsertWorkflow({
      slug: "eco", name: "Eco", scope: "operation", trigger_type: "event", event_type: "ping",
      definition: { steps: [{ id: "de-novo", do: "emit", with: { type: "ping" } }] },
    });
    const r = await stub.emit("ping", {}, "teste");
    expect(r.started).toHaveLength(1);
    const run = await settled(stub, r.started[0].run_id);
    expect(run.status).toBe("done");
    expect(run.output["de-novo"].started).toEqual([]);
    expect(run.trigger).toBe("event:ping");
  });

  it("falha de passo marca a execução com erro", async () => {
    const { stub } = await newTenant();
    await stub.upsertWorkflow({
      slug: "quebra", name: "Quebra", scope: "operation",
      definition: { steps: [{ id: "x", do: "entity.archive", with: { id: "obj_nao_existe" }, retries: 0 } as any] },
    });
    const { run_id } = await stub.startRun("quebra");
    const run = await settled(stub, run_id);
    expect(run.status).toBe("error");
    expect(run.output.error).toContain("entidade não encontrada: obj_nao_existe");
  });
});
