// =====================================================================
// POWERHOUSE LAB · EXECUÇÕES
// Cada execução de workflow = uma instância de Cloudflare Workflows
// (AutomationWorkflow) com o mesmo id. Aqui fica o estado visível dela no
// tenant. Dono das tabelas: runs, waits.
// =====================================================================
import schema from "./schema.sql";
import { type TenantCore, out } from "../tenant/core";
import type { Espacos } from "../espacos/espacos";
import { checkInput } from "../espacos/validacao";
import { HttpError, newId, now, splitSql } from "../shared/util";

export const EXECUTOR_SCHEMA = splitSql(schema);

export class Execucoes {
  constructor(private readonly c: TenantCore, private readonly espacos: Espacos) {}

  async startRun(ref: string, input: Record<string, unknown> = {}, trigger = "api") {
    const w = this.espacos.workflowRow(ref);
    if (!w.enabled || w.status !== "active") throw new HttpError(409, `workflow ${w.slug ?? w.id} está desligado`);
    // A execução leva os passos da versão atual da SKILL: editar a SKILL depois não muda uma execução em andamento.
    const tenantId = this.c.tenantId;
    if (!tenantId) throw new HttpError(409, "tenant ainda não foi inicializado");
    const { definition, skill } = await this.espacos.resolveForRun(w);
    checkInput(definition, input, w.slug ?? w.id);
    const runId = newId("run");
    this.c.sql.exec(
      "INSERT INTO runs (id, workflow_id, trigger, status, input, started_at) VALUES (?, ?, ?, 'running', ?, ?)",
      runId, w.id, trigger, JSON.stringify(input ?? {}), now(),
    );
    try {
      await this.c.env.AUTOMATION.create({
        id: runId,
        params: { tenantId, workflowId: w.id, runId, input: input ?? {}, definition, skill },
      });
    } catch (err) {
      this.c.sql.exec("UPDATE runs SET status = 'error', output = ?, finished_at = ? WHERE id = ?",
        JSON.stringify({ error: String(err) }), now(), runId);
      throw err;
    }
    this.c.log("run.started", w.id, { run_id: runId, trigger, skill: skill.key, skill_version: skill.version }, trigger);
    return { run_id: runId, workflow: w.slug ?? w.id };
  }

  async registerWait(runId: string, eventType: string) {
    this.c.sql.exec("INSERT OR IGNORE INTO waits (run_id, event_type, created_at) VALUES (?, ?, ?)", runId, eventType, now());
    this.c.sql.exec("UPDATE runs SET status = 'waiting' WHERE id = ?", runId);
    return true;
  }

  /** Tipos de evento (normalizados) que a execução está esperando. */
  async waitsOf(runId: string): Promise<string[]> {
    return this.c.q("SELECT event_type FROM waits WHERE run_id = ? ORDER BY created_at", runId).map((r) => String(r.event_type));
  }

  async finishRun(runId: string, status: "done" | "error", output: unknown) {
    this.c.sql.exec("UPDATE runs SET status = ?, output = ?, finished_at = ? WHERE id = ?",
      status, JSON.stringify(output ?? null), now(), runId);
    this.c.sql.exec("DELETE FROM waits WHERE run_id = ?", runId);
    const r = this.c.one("SELECT workflow_id FROM runs WHERE id = ?", runId);
    this.c.log(`run.${status}`, r?.workflow_id ?? null, { run_id: runId }, `run:${runId}`);
    return true;
  }

  async getRun(runId: string) {
    const r = this.c.one(
      "SELECT r.*, e.slug AS workflow_slug FROM runs r JOIN entities e ON e.id = r.workflow_id WHERE r.id = ?",
      runId,
    );
    if (!r) throw new HttpError(404, `execução não encontrada: ${runId}`);
    return out(r)!;
  }

  async listRuns(limit: string | number = 50) {
    return this.c.q(
      `SELECT r.*, e.slug AS workflow_slug FROM runs r JOIN entities e ON e.id = r.workflow_id
       ORDER BY r.started_at DESC LIMIT ?`,
      Math.min(Number(limit) || 50, 500),
    ).map(out);
  }
}
