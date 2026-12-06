import { env } from "cloudflare:workers";
import * as cfTest from "cloudflare:test";
import { loadSkillCatalog, parseSkill, r2 } from "agents/skills";
import { describe, expect, it } from "vitest";
import { admin, newTenant, settled, uid } from "./helpers";
import { CATALOG, buildPackage, catalog, catalogFromR2, parsePackage, skillPrefix, syncCatalog, validateDefinition } from "./src";

const inDO = (cfTest as any).runInDurableObject as (stub: unknown, fn: (instance: any, state: any) => Promise<void>) => Promise<void>;
const err = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const text = async (key: string) => (await env.SKILLS.get(key))?.text();
const keys = async (prefix: string) => (await env.SKILLS.list({ prefix })).objects.map((o) => o.key).sort();

describe("formato SKILL", () => {
  it("o catálogo do repositório segue o padrão Agent Skills, sem avisos", () => {
    expect(CATALOG.map((b) => `${b.space}/${b.name}`).sort()).toEqual([
      "catalog/aprovacao-de-cadastro", "catalog/backup-diario", "catalog/inventario-de-maquinas",
      "system/offboard-entity", "system/onboard-agent", "system/onboard-app", "system/onboard-machine",
      "system/onboard-object", "system/onboard-person",
    ]);
    for (const [key, pkg] of catalog()) {
      expect(pkg.skill.name).toBe(key.split("/")[1]);
      expect(pkg.skill.description.length).toBeGreaterThan(20);
      expect(pkg.meta).toMatchObject(key.startsWith("system/") ? { visibility: "lab", type: "system" } : { visibility: "admins", type: "tenant" });
    }
    expect(catalog().get("catalog/backup-diario")!.meta).toMatchObject({ trigger: "schedule", scheduleSeconds: 86400, isDefault: true });
    expect(catalog().get("catalog/inventario-de-maquinas")!.meta).toMatchObject({ trigger: "event", eventType: "machine.onboarded", isDefault: false });
  });

  it("o que o Lab escreve, o parser oficial lê de volta igual", () => {
    const files = buildPackage({
      name: "relatorio-semanal", title: "Relatório semanal", description: "Junta os números da semana e grava no R2.",
      visibility: "members", trigger: "schedule", scheduleSeconds: 604800, owner: "per_1", instructions: "# Relatório\n\nRode toda segunda.",
      definition: { steps: [{ id: "copia", do: "snapshot" }] },
    });
    const parsed = parseSkill(files.markdown, { directory: "relatorio-semanal" });
    expect(parsed.ok && parsed.warnings).toEqual([]);
    const pkg = parsePackage(files.markdown, files.workflow, "relatorio-semanal", validateDefinition);
    expect(pkg.meta).toMatchObject({ title: "Relatório semanal", visibility: "members", type: "tenant", owner: "per_1", trigger: "schedule", scheduleSeconds: 604800 });
    expect(pkg.skill.body.trim()).toBe("# Relatório\n\nRode toda segunda.");
  });

  it("recusa SKILL fora do padrão, com marcas faltando ou passos inválidos", () => {
    const base = { name: "x-y", title: "X", description: "Teste", visibility: "admins" as const, trigger: "manual" as const, definition: { steps: [{ id: "a", do: "snapshot" }] } };
    const ok = buildPackage(base);
    expect(() => parsePackage(ok.markdown, ok.workflow, "outro-nome", validateDefinition)).toThrow(/fora do padrão/);
    expect(() => parsePackage(ok.markdown, "{", "x-y", validateDefinition)).toThrow(/não é JSON válido/);
    expect(() => parsePackage(ok.markdown, '{"steps":[{"id":"a","do":"voar"}]}', "x-y", validateDefinition)).toThrow(/ação desconhecida/);
    const priv = buildPackage({ ...base, visibility: "private" });
    expect(() => parsePackage(priv.markdown, priv.workflow, "x-y", validateDefinition)).toThrow(/private precisa de lab-owner/);
    expect(() => buildPackage({ ...base, name: "Nome Ruim" })).toThrow(/nome de SKILL inválido/);
  });
});

describe("catálogo no R2", () => {
  it("o R2 fica igual ao repositório e os agentes do Agents SDK leem o mesmo catálogo", async () => {
    await env.SKILLS.put("system/velha/SKILL.md", "sobrou");
    await env.SKILLS.put("catalog/backup-diario/SKILL.md", "editado à mão");
    await syncCatalog(env);
    expect(await env.SKILLS.head("system/velha/SKILL.md")).toBeNull();
    expect(await text("catalog/backup-diario/SKILL.md")).toBe(CATALOG.find((b) => b.name === "backup-diario")!.markdown);
    expect((await catalogFromR2(env, "catalog")).map((p) => p.skill.name)).toEqual(["aprovacao-de-cadastro", "backup-diario", "inventario-de-maquinas"]);

    const agentCatalog = await loadSkillCatalog([r2(env.SKILLS, { prefix: "system/", refreshIntervalMs: 0 })]);
    expect(agentCatalog.skills.map((s) => s.skill.name as string).sort()).toEqual([
      "offboard-entity", "onboard-agent", "onboard-app", "onboard-machine", "onboard-object", "onboard-person",
    ]);
    expect(agentCatalog.prompt()).toContain("onboard-person");
  });
});

describe("fonte única", () => {
  it("sistema e capacidades apontam para o catálogo: nada é copiado para o tenant", async () => {
    const { id, stub } = await newTenant("sk");
    expect(await stub.getWorkflow("onboard-person")).toMatchObject({ skill_key: "system/onboard-person/", type: "system", visibility: "lab" });
    const backup = await stub.getWorkflow("backup-diario");
    expect(backup).toMatchObject({ skill_key: "catalog/backup-diario/", type: "tenant", visibility: "admins", name: "Backup diário" });
    expect(await keys(`tenants/${id}/`)).toEqual([]);
    expect((await stub.getEntity(backup.id)).data.skill).toBe("catalog/backup-diario/");
  });

  it("workflows do tenant e de usuários ficam num lugar só, com as marcas", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({
      slug: "fechamento", name: "Fechamento", visibility: "members", description: "Fecha o mês.",
      instructions: "# Fechamento\n\nRode no último dia útil.", definition: { steps: [{ id: "copia", do: "snapshot" }] },
    });
    const agent = await stub.upsertEntity({ kind: "agent", name: "Robô" });
    const priv = await stub.upsertWorkflow({
      slug: "rotina-do-robo", name: "Rotina do robô", owner_id: agent.id,
      definition: { steps: [{ id: "oi", do: "emit", with: { type: "robo.oi" } }] },
    });
    expect(priv).toMatchObject({ type: "user", visibility: "private", owner_id: agent.id, skill_key: `tenants/${id}/rotina-do-robo/` });
    expect(await keys(`tenants/${id}/`)).toEqual([
      `tenants/${id}/fechamento/SKILL.md`, `tenants/${id}/fechamento/workflow.json`,
      `tenants/${id}/rotina-do-robo/SKILL.md`, `tenants/${id}/rotina-do-robo/workflow.json`,
    ]);
    const md = (await text(`tenants/${id}/fechamento/SKILL.md`))!;
    expect(md).toContain("description: Fecha o mês.");
    expect(md).toContain("lab-visibility: members");
    expect(md).toContain("Rode no último dia útil.");
    const read = await stub.readSkill("rotina-do-robo");
    expect(read).toMatchObject({ type: "user", visibility: "private", owner_id: agent.id, title: "Rotina do robô" });
    expect(read.instructions).toContain("oi");
    expect((await stub.listWorkflows({ owner: agent.id })).map((w: any) => w.slug)).toEqual(["rotina-do-robo"]);
  });

  it("a execução lê a SKILL na fonte: mudou no R2, vale na próxima, com a versão no log", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({ slug: "eco", name: "Eco", definition: { steps: [{ id: "a", do: "emit", with: { type: "eco.um" } }] } });
    const r1 = await stub.startRun("eco");
    expect((await settled(stub, r1.run_id)).output.a.type).toBe("eco.um");

    await env.SKILLS.put(`tenants/${id}/eco/workflow.json`, JSON.stringify({ steps: [{ id: "b", do: "emit", with: { type: "eco.dois" } }] }));
    const r2run = await stub.startRun("eco");
    expect(Object.keys((await settled(stub, r2run.run_id)).output)).toEqual(["b"]);
    const started = (await stub.events(50)).filter((e: any) => e.type === "run.started").map((e: any) => e.payload.skill_version);
    expect(new Set(started).size).toBe(2);
    expect((await stub.readSkill("eco")).steps[0].id).toBe("b");
  });

  it("o índice acompanha a SKILL: mudar o gatilho no R2 muda o disparo", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({ slug: "ouvinte", name: "Ouvinte", definition: { steps: [{ id: "a", do: "snapshot" }] } });
    const pkg = buildPackage({ name: "ouvinte", title: "Ouvinte", description: "Escuta", visibility: "admins", trigger: "event", eventType: "algo.aconteceu", definition: { steps: [{ id: "a", do: "snapshot" }] } });
    await env.SKILLS.put(`tenants/${id}/ouvinte/SKILL.md`, pkg.markdown);
    await stub.readSkill("ouvinte");
    expect(await stub.getWorkflow("ouvinte")).toMatchObject({ trigger_type: "event", event_type: "algo.aconteceu" });
  });

  it("SKILL quebrada ou ausente não roda e não cria execução", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({ slug: "fragil", name: "Frágil", definition: { steps: [{ id: "a", do: "snapshot" }] } });
    await env.SKILLS.put(`tenants/${id}/fragil/workflow.json`, '{"steps":[{"id":"a","do":"voar"}]}');
    expect(await err(stub.startRun("fragil"))).toContain("[400] ação desconhecida no passo a: voar");
    expect(await stub.listRuns()).toHaveLength(0);
    await env.SKILLS.delete(`tenants/${id}/fragil/SKILL.md`);
    expect(await err(stub.startRun("fragil"))).toContain(`[409] a SKILL do workflow fragil não está no R2 (tenants/${id}/fragil/)`);
  });

  it("editar uma capacidade cria a versão do tenant; conceder de novo volta ao catálogo e apaga a versão própria", async () => {
    const { id, slug, stub } = await newTenant("sk");
    await admin("grant_capability", { tenant: slug, capability: "inventario-de-maquinas" });
    expect((await stub.getWorkflow("inventario-de-maquinas")).skill_key).toBe("catalog/inventario-de-maquinas/");
    const own = await stub.upsertWorkflow({
      slug: "inventario-de-maquinas", name: "Inventário (nosso)", trigger_type: "event", event_type: "machine.onboarded",
      definition: { steps: [{ id: "x", do: "snapshot" }] },
    });
    expect(own.skill_key).toBe(`tenants/${id}/inventario-de-maquinas/`);
    expect((await stub.readSkill("inventario-de-maquinas")).origin).toMatch(/^catalog\/inventario-de-maquinas@[0-9a-f]{16}$/);
    expect(await text("catalog/inventario-de-maquinas/workflow.json")).not.toContain('"x"');
    await admin("grant_capability", { tenant: slug, capability: "inventario-de-maquinas" });
    expect((await stub.getWorkflow("inventario-de-maquinas")).skill_key).toBe("catalog/inventario-de-maquinas/");
    expect(await keys(`tenants/${id}/inventario-de-maquinas/`)).toEqual([]);
    expect(await err(stub.installSkill("catalog/nao-existe"))).toContain("[404] SKILL não existe no catálogo: catalog/nao-existe");
    expect(await err(stub.installSkill("tenants/x"))).toContain("[400] origem de SKILL inválida");
  });

  it("promover um workflow privado para o tenant só troca as marcas; o autor fica", async () => {
    const { id, stub } = await newTenant("sk");
    const p = await stub.upsertEntity({ kind: "person", name: "Membro" });
    await stub.upsertWorkflow({ slug: "meu-truque", name: "Meu truque", owner_id: p.id, definition: { steps: [{ id: "a", do: "snapshot" }] } });
    const r = await stub.setVisibility("meu-truque", "members", "mcp:admin");
    expect(r).toMatchObject({ type: "tenant", visibility: "members", owner_id: p.id, skill_key: `tenants/${id}/meu-truque/` });
    expect((await stub.readSkill("meu-truque")).origin).toBe(`promoted:${p.id}`);
    expect((await stub.events(20, r.id)).map((e: any) => e.type)).toContain("workflow.visibility_changed");
    expect(await err(stub.setVisibility("onboard-person", "members"))).toContain("[403]");
    expect(await err(stub.setVisibility("backup-diario", "members"))).toContain("[409] esta capacidade aponta para o catálogo");
  });

  it("tenant antigo: a tabela é convertida e os workflows próprios viram SKILL uma vez", async () => {
    const { id, stub } = await newTenant("sk");
    const owner = await stub.upsertEntity({ kind: "person", name: "Dona" });
    await inDO(stub, async (instance: any, state: any) => {
      const sql = state.storage.sql;
      const rows = sql.exec("SELECT w.entity_id, e.slug FROM workflows w JOIN entities e ON e.id = w.entity_id").toArray() as any[];
      sql.exec("DROP TABLE workflows");
      sql.exec(`CREATE TABLE workflows (entity_id TEXT PRIMARY KEY, scope TEXT NOT NULL, trigger_type TEXT NOT NULL DEFAULT 'manual',
        event_type TEXT, schedule_every_seconds INTEGER, next_run_at INTEGER, definition TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1)`);
      for (const r of rows) {
        const scope = r.slug.startsWith("onboard") || r.slug === "offboard-entity" ? "system" : "capability";
        sql.exec("INSERT INTO workflows (entity_id, scope, definition) VALUES (?, ?, '{\"steps\":[]}')", r.entity_id, scope);
      }
      const now = new Date().toISOString();
      sql.exec(`INSERT INTO entities (id, kind, slug, name, status, owner_id, data, created_at, updated_at)
                VALUES ('wf_velho', 'workflow', 'velho', 'Velho', 'active', ?, '{"scope":"personal","description":"Antigo"}', ?, ?)`, owner.id, now, now);
      sql.exec(`INSERT INTO workflows (entity_id, scope, definition) VALUES ('wf_velho', 'personal', '{"steps":[{"id":"a","do":"emit","with":{"type":"velho.ok"}}]}')`);
      instance.espacos.migrate();
      const cols = sql.exec("PRAGMA table_info(workflows)").toArray().map((r: any) => r.name);
      expect(cols).not.toContain("definition");
      expect(cols).not.toContain("scope");
    });
    expect(await stub.getWorkflow("onboard-person")).toMatchObject({ skill_key: "system/onboard-person/", visibility: "lab" });
    expect(await stub.getWorkflow("backup-diario")).toMatchObject({ skill_key: "catalog/backup-diario/", visibility: "admins" });
    expect(await stub.getWorkflow("velho")).toMatchObject({ skill_key: `tenants/${id}/velho/`, visibility: "private", owner_id: owner.id });
    const run = await stub.startRun("velho");
    expect((await settled(stub, run.run_id)).output.a.type).toBe("velho.ok");
    expect(await text(`tenants/${id}/velho/SKILL.md`)).toContain("description: Antigo");
    await inDO(stub, async (_i: any, state: any) => {
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM workflows_legacy").one()).toEqual({ n: 0 });
    });
    expect((await stub.getEntity("wf_velho")).data.skill).toBe(`tenants/${id}/velho/`);
    expect(skillPrefix.system("x")).toBe("system/x/");
  });

  it("tenant não cria nem altera workflow de sistema", async () => {
    const { stub } = await newTenant("sk");
    const name = `x-${uid()}`;
    expect(await err(stub.upsertWorkflow({ slug: name, name: "X", visibility: "lab", definition: { steps: [{ id: "a", do: "snapshot" }] } } as any)))
      .toContain("[400]");
    expect(await err(stub.upsertWorkflow({ slug: "onboard-agent", name: "X", definition: { steps: [{ id: "a", do: "snapshot" }] } }))).toContain("[403]");
    expect(await env.SKILLS.head(`system/${name}/SKILL.md`)).toBeNull();
  });
});
