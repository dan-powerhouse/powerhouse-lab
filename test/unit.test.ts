import { describe, expect, it } from "vitest";
import { ACTIONS, COMMANDS, HttpError, KINDS, VISIBILITIES, cleanError, errorResponse, eventKey, render, splitSql } from "./src";

describe("render (variáveis dos passos)", () => {
  const ctx = { input: { n: 2, obj: { a: 1 }, s: "x" }, tenant: { id: "tnt_1" }, run: { id: "run_1" }, steps: { p: { id: "per_1" } } };

  it("valor inteiro mantém o tipo", () => {
    expect(render("{{input.n}}", ctx)).toBe(2);
    expect(render("{{input.obj}}", ctx)).toEqual({ a: 1 });
    expect(render("{{ steps.p.id }}", ctx)).toBe("per_1");
    expect(render("{{input.falta}}", ctx)).toBeUndefined();
  });

  it("dentro de texto vira string; objeto vira JSON; ausente vira vazio", () => {
    expect(render("a-{{input.n}}-{{input.obj}}-{{input.falta}}", ctx)).toBe('a-2-{"a":1}-');
    expect(render("t={{tenant.id}} r={{run.id}}", ctx)).toBe("t=tnt_1 r=run_1");
  });

  it("percorre listas e objetos", () => {
    expect(render({ a: ["{{input.s}}", 1, null], b: { c: "{{input.n}}" } }, ctx)).toEqual({ a: ["x", 1, null], b: { c: 2 } });
  });
});

describe("utilitários", () => {
  it("eventKey normaliza para o formato do waitForEvent", () => {
    expect(eventKey("approval.granted.per_1")).toBe("approval_granted_per_1");
    expect(eventKey("a b/c")).toBe("a_b_c");
    expect(eventKey("x".repeat(150))).toHaveLength(100);
  });

  it("splitSql ignora comentários e separa comandos", () => {
    expect(splitSql("-- c\nCREATE TABLE a (x);\n\nCREATE TABLE b (y);\n")).toEqual(["CREATE TABLE a (x)", "CREATE TABLE b (y)"]);
  });

  it("HttpError leva status e código na mensagem; a resposta é Problem Details (RFC 9457)", async () => {
    const e = new HttpError(404, "não achei");
    expect(e.message).toBe("[404] não achei");
    expect(new HttpError(404, "sem tenant", "TENANT_NOT_FOUND").message).toBe("[404:TENANT_NOT_FOUND] sem tenant");
    expect(cleanError(new Error("Erro remoto: [409] ocupado"))).toBe("ocupado");
    expect(cleanError(new Error("Erro remoto: [404:TENANT_NOT_FOUND] x"))).toBe("x");
    const r = errorResponse(e);
    expect(r.status).toBe(404);
    expect(r.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
    expect(await r.json()).toEqual({
      type: "https://lab.danpowerhouse.com/problems/not-found", title: "Registro não encontrado.", status: 404, code: "NOT_FOUND",
      detail: "não achei", next_action: expect.any(String),
    });
    expect(((await errorResponse(new HttpError(423, "suspenso")).json()) as any).code).toBe("TENANT_INACTIVE");
    const r500 = errorResponse(new Error("boom"));
    expect(r500.status).toBe(500);
    expect(await r500.json()).toMatchObject({ code: "INTERNAL", status: 500 });
    expect(JSON.stringify(await errorResponse(new Error("segredo")).json())).not.toContain("segredo");
  });

  it("vocabulários", () => {
    expect([...KINDS]).toEqual(["person", "agent", "machine", "object", "app", "workflow"]);
    expect([...VISIBILITIES]).toEqual(["lab", "admins", "members", "private"]);
    expect([...ACTIONS]).toEqual([
      "entity.upsert", "entity.archive", "relation.create", "emit", "workflow.run",
      "snapshot", "blob.put", "http", "sleep", "wait_for_event",
    ]);
    expect([...COMMANDS]).toEqual([
      "provision_tenant", "suspend_tenant", "resume_tenant", "grant_capability", "revoke_capability",
      "onboard", "upsert_workflow", "run_workflow", "emit_event", "snapshot_tenant", "issue_token",
    ]);
  });
});

describe("contratos internos", () => {
  it("cada ação tem handler; sleep e wait_for_event são do motor", async () => {
    const { ACTION_HANDLERS, CONTROL_STEPS } = await import("./src");
    expect([...Object.keys(ACTION_HANDLERS), ...CONTROL_STEPS].sort()).toEqual([...ACTIONS].sort());
  });

  it("superfície RPC do TenantDO não muda", async () => {
    const { TenantDO } = await import("../src/index");
    const methods = Object.getOwnPropertyNames(TenantDO.prototype).filter((m) => m !== "constructor").sort();
    expect(methods).toEqual([
      "alarm", "archiveEntity", "disableWorkflow", "emit", "events", "finishRun", "getEntity", "getRun", "getWorkflow",
      "init", "installSkill", "listEntities", "listRuns", "listWorkflows", "readSkill", "registerWait", "relate", "setBlob", "setVisibility",
      "snapshot", "startRun", "syncIdentityPerson", "unrelate", "upsertEntity", "upsertWorkflow", "verifyLog", "waitsOf",
    ]);
  });
});
