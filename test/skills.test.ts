import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { loadSkillCatalog, parseSkill, r2 } from "agents/skills";
import { describe, expect, it } from "vitest";
import { admin, newTenant, settled, uid } from "./helpers";
import { CATALOG, buildPackage, catalog, parsePackage, skillPrefix, syncCatalog, validateDefinition } from "./src";

const err = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const text = async (key: string) => (await env.SKILLS.get(key))?.text();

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
      expect(pkg.meta.scope).toBe(key.startsWith("system/") ? "system" : "capability");
    }
    expect(catalog().get("catalog/backup-diario")!.meta).toMatchObject({ trigger: "schedule", scheduleSeconds: 86400, isDefault: true });
    expect(catalog().get("catalog/inventario-de-maquinas")!.meta).toMatchObject({ trigger: "event", eventType: "machine.onboarded", isDefault: false });
  });

  it("o que o Lab escreve, o parser oficial lê de volta igual", () => {
    const files = buildPackage({
      name: "relatorio-semanal", title: "Relatório semanal", description: "Junta os números da semana e grava no R2.",
      scope: "operation", trigger: "schedule", scheduleSeconds: 604800, instructions: "# Relatório\n\nRode toda segunda.",
      definition: { steps: [{ id: "copia", do: "snapshot" }] },
    });
    const parsed = parseSkill(files.markdown, { directory: "relatorio-semanal" });
    expect(parsed.ok && parsed.warnings).toEqual([]);
    const pkg = parsePackage(files.markdown, files.workflow, "relatorio-semanal", validateDefinition);
    expect(pkg.meta).toMatchObject({ title: "Relatório semanal", scope: "operation", trigger: "schedule", scheduleSeconds: 604800 });
    expect(pkg.skill.body.trim()).toBe("# Relatório\n\nRode toda segunda.");
  });

  it("recusa SKILL fora do padrão ou com passos inválidos", () => {
    const ok = buildPackage({ name: "x-y", title: "X", description: "Teste", scope: "operation", trigger: "manual", definition: { steps: [{ id: "a", do: "snapshot" }] } });
    expect(() => parsePackage(ok.markdown, ok.workflow, "outro-nome", validateDefinition)).toThrow(/fora do padrão/);
    expect(() => parsePackage(ok.markdown, "{", "x-y", validateDefinition)).toThrow(/não é JSON válido/);
    expect(() => parsePackage(ok.markdown, '{"steps":[{"id":"a","do":"voar"}]}', "x-y", validateDefinition)).toThrow(/ação desconhecida/);
    expect(() => buildPackage({ name: "Nome Ruim", title: "X", description: "", scope: "operation", trigger: "manual", definition: { steps: [] } })).toThrow(/nome de SKILL inválido/);
  });
});

describe("catálogo no R2", () => {
  it("o R2 fica igual ao repositório e os agentes do Agents SDK leem o mesmo catálogo", async () => {
    await env.SKILLS.put("system/velha/SKILL.md", "sobrou");
    await env.SKILLS.put("catalog/backup-diario/SKILL.md", "editado à mão");
    await syncCatalog(env);
    expect(await env.SKILLS.head("system/velha/SKILL.md")).toBeNull();
    const md = await text("catalog/backup-diario/SKILL.md");
    expect(md).toBe(CATALOG.find((b) => b.name === "backup-diario")!.markdown);
    const wf = JSON.parse((await text("system/onboard-person/workflow.json"))!);
    expect(wf.steps.map((s: any) => s.id)).toEqual(["pessoa", "avisar"]);

    const agentCatalog = await loadSkillCatalog([r2(env.SKILLS, { prefix: "system/", refreshIntervalMs: 0 })]);
    expect(agentCatalog.skills.map((s) => s.skill.name as string).sort()).toEqual([
      "offboard-entity", "onboard-agent", "onboard-app", "onboard-machine", "onboard-object", "onboard-person",
    ]);
    expect(agentCatalog.prompt()).toContain("onboard-person");
  });
});

describe("espaços com SKILLs", () => {
  it("sistema fica referenciado; capacidade vira cópia do tenant com a origem", async () => {
    const { id, stub } = await newTenant("sk");
    const person = await stub.getWorkflow("onboard-person");
    expect(person).toMatchObject({ skill_key: "system/onboard-person/", scope: "system" });
    const backup = await stub.getWorkflow("backup-diario");
    expect(backup.skill_key).toBe(`tenants/${id}/backup-diario/`);
    const copy = parseSkill((await text(`tenants/${id}/backup-diario/SKILL.md`))!, { directory: "backup-diario" });
    expect(copy.ok && copy.value.metadata["lab-origin"]).toMatch(/^catalog\/backup-diario@[0-9a-f]{16}$/);
  });

  it("salvar workflow grava a SKILL no espaço do tenant ou do usuário (pessoa ou agente)", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({
      slug: "fechamento", name: "Fechamento", scope: "operation", description: "Fecha o mês.",
      instructions: "# Fechamento\n\nRode no último dia útil.", definition: { steps: [{ id: "copia", do: "snapshot" }] },
    });
    const md = (await text(`tenants/${id}/fechamento/SKILL.md`))!;
    expect(md).toContain("description: Fecha o mês.");
    expect(md).toContain("Rode no último dia útil.");

    const agent = await stub.upsertEntity({ kind: "agent", name: "Robô" });
    const wf = await stub.upsertWorkflow({
      slug: "rotina-do-robo", name: "Rotina do robô", scope: "personal", owner_id: agent.id,
      definition: { steps: [{ id: "oi", do: "emit", with: { type: "robo.oi" } }] },
    });
    expect(wf.skill_key).toBe(`users/${id}/${agent.id}/rotina-do-robo/`);
    const read = await stub.readSkill("rotina-do-robo");
    expect(read).toMatchObject({ scope: "personal", title: "Rotina do robô", steps: [{ id: "oi", do: "emit", with: { type: "robo.oi" } }] });
    expect(read.instructions).toContain("`oi` (`emit`)");
  });

  it("mudar a SKILL no R2 vale na próxima execução, com a versão no log", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({ slug: "eco", name: "Eco", scope: "operation", definition: { steps: [{ id: "a", do: "emit", with: { type: "eco.um" } }] } });
    const r1 = await stub.startRun("eco");
    expect((await settled(stub, r1.run_id)).output.a.type).toBe("eco.um");

    await env.SKILLS.put(`tenants/${id}/eco/workflow.json`, JSON.stringify({ steps: [{ id: "b", do: "emit", with: { type: "eco.dois" } }] }));
    const r2run = await stub.startRun("eco");
    const run = await settled(stub, r2run.run_id);
    expect(Object.keys(run.output)).toEqual(["b"]);
    const started = (await stub.events(50)).filter((e: any) => e.type === "run.started").map((e: any) => e.payload.skill_version);
    expect(new Set(started).size).toBe(2);
    expect((await stub.getWorkflow("eco")).definition.steps[0].id).toBe("b");
  });

  it("SKILL quebrada no R2 não roda e não cria execução", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({ slug: "fragil", name: "Frágil", scope: "operation", definition: { steps: [{ id: "a", do: "snapshot" }] } });
    await env.SKILLS.put(`tenants/${id}/fragil/workflow.json`, '{"steps":[{"id":"a","do":"voar"}]}');
    expect(await err(stub.startRun("fragil"))).toContain("[400] ação desconhecida no passo a: voar");
    expect(await stub.listRuns()).toHaveLength(0);
    await env.SKILLS.delete(`tenants/${id}/fragil/SKILL.md`);
    expect(await err(stub.startRun("fragil"))).toContain(`[409] a SKILL do workflow fragil não está no R2 (tenants/${id}/fragil/)`);
  });

  it("workflow instalado antes das SKILLs é adotado na primeira execução", async () => {
    const { id, stub } = await newTenant("sk");
    await stub.upsertWorkflow({ slug: "antigo", name: "Antigo", scope: "operation", definition: { steps: [{ id: "a", do: "emit", with: { type: "antigo.ok" } }] } });
    await env.SKILLS.delete([`tenants/${id}/antigo/SKILL.md`, `tenants/${id}/antigo/workflow.json`]);
    await runInDurableObject(stub as any, async (_i, state: DurableObjectState) => {
      state.storage.sql.exec("UPDATE workflows SET skill_key = NULL, skill_version = NULL");
    });
    const r = await stub.startRun("antigo");
    expect((await settled(stub, r.run_id)).output.a.type).toBe("antigo.ok");
    expect((await stub.getWorkflow("antigo")).skill_key).toBe(`tenants/${id}/antigo/`);
    expect(await text(`tenants/${id}/antigo/SKILL.md`)).toContain("name: antigo");
    expect((await stub.readSkill("onboard-person")).key).toBe(skillPrefix.system("onboard-person"));
    expect((await stub.getWorkflow("onboard-person")).skill_key).toBe(skillPrefix.system("onboard-person"));
  });

  it("conceder capacidade copia do catálogo; conceder de novo volta para a versão do catálogo", async () => {
    const { id, slug, stub } = await newTenant("sk");
    const g = await admin("grant_capability", { tenant: slug, capability: "inventario-de-maquinas" });
    expect(g.status).toBe("done");
    const key = `tenants/${id}/inventario-de-maquinas/workflow.json`;
    expect(await text(key)).toBe(await text("catalog/inventario-de-maquinas/workflow.json"));
    await env.SKILLS.put(key, JSON.stringify({ steps: [{ id: "x", do: "snapshot" }] }));
    await admin("grant_capability", { tenant: slug, capability: "inventario-de-maquinas" });
    expect(await text(key)).toBe(await text("catalog/inventario-de-maquinas/workflow.json"));
    expect(await err(stub.installSkill("catalog/nao-existe"))).toContain("[404] SKILL não existe no catálogo: catalog/nao-existe");
    expect(await err(stub.installSkill("tenants/x"))).toContain("[400] origem de SKILL inválida");
  });

  it("tenant não escreve no catálogo nem cria workflow de sistema", async () => {
    const { stub } = await newTenant("sk");
    const name = `x-${uid()}`;
    expect(await err(stub.upsertWorkflow({ slug: name, name: "X", scope: "system", definition: { steps: [{ id: "a", do: "snapshot" }] } }, { trusted: false })))
      .toContain("[403]");
    expect(await env.SKILLS.head(`system/${name}/SKILL.md`)).toBeNull();
  });
});
