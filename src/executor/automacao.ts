// =====================================================================
// POWERHOUSE LAB · MOTOR DE AUTOMAÇÃO
// Executa qualquer workflow (uma SKILL: os passos de workflow.json) como uma
// instância de Cloudflare Workflows, na versão da SKILL em que começou.
// Os tipos de passo ficam em ./passos.ts.
// =====================================================================

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { StepDefinition } from "../espacos/tipos";
import { type Env, eventKey, tenantStub } from "../shared/util";
import { act } from "./passos";

type RunParams = {
  tenantId: string;
  workflowId: string;
  runId: string;
  input: Record<string, unknown>;
  /** Passos da SKILL na versão em que a execução começou (execuções antigas não têm e leem do tenant). */
  definition?: { steps: StepDefinition[] };
  skill?: { key: string; version: string };
};
type Ctx = { input: unknown; tenant: { id: string }; run: { id: string }; steps: Record<string, unknown> };

const WHOLE = /^\{\{\s*([\w.]+)\s*\}\}$/;
const ANY = /\{\{\s*([\w.]+)\s*\}\}/g;

const lookup = (path: string, ctx: Ctx) =>
  path.split(".").reduce<any>((o, k) => (o == null ? undefined : o[k]), ctx);

/** Troca {{input.x}}, {{steps.id.campo}}, {{tenant.id}}, {{run.id}}. */
export function render(v: unknown, ctx: Ctx): any {
  if (typeof v === "string") {
    const m = WHOLE.exec(v);
    if (m) return lookup(m[1]!, ctx);
    return v.replace(ANY, (_, p: string) => {
      const x = lookup(p, ctx);
      return x == null ? "" : typeof x === "object" ? JSON.stringify(x) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => render(x, ctx));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, render(x, ctx)]));
  return v;
}

const truthy = (v: unknown) => !(v === undefined || v === null || v === "" || v === false || v === 0 || v === "false");

export class AutomationWorkflow extends WorkflowEntrypoint<Env, RunParams> {
  async run(event: WorkflowEvent<RunParams>, step: WorkflowStep) {
    const { tenantId, workflowId, runId, input, definition } = event.payload;
    const tenant = tenantStub(this.env, tenantId);
    const actor = `run:${runId}`;

    const steps: StepDefinition[] = await step.do("carregar definição", async (): Promise<any> => {
      if (definition) return definition.steps;
      const wf = await tenant.getWorkflow(workflowId);
      return wf.definition.steps;
    });

    const ctx: Ctx = { input, tenant: { id: tenantId }, run: { id: runId }, steps: {} };
    try {
      for (const [i, s] of steps.entries()) {
        const label = `${i + 1}. ${s.id} (${s.do})`;
        if (s.if !== undefined && !truthy(render(s.if, ctx))) continue;
        const a = (render(s.with ?? {}, ctx) ?? {}) as Record<string, any>;

        if (s.do === "sleep") {
          await step.sleep(label, a.duration ?? "1 minute");
          continue;
        }
        if (s.do === "wait_for_event") {
          const type = eventKey(a.type);
          await step.do(`${label} · registrar espera`, async () => tenant.registerWait(runId, type));
          const ev = await step.waitForEvent(label, { type, timeout: a.timeout ?? "7 days" });
          ctx.steps[s.id] = ev.payload ?? null;
          continue;
        }
        ctx.steps[s.id] = await step.do(
          label,
          { retries: { limit: s.retries ?? 3, delay: "10 seconds", backoff: "exponential" }, timeout: "5 minutes" },
          async () => (await act({ env: this.env, tenant, tenantId, actor }, s.do, a)) ?? null,
        );
      }
      await step.do("concluir", async () => tenant.finishRun(runId, "done", ctx.steps));
      return ctx.steps;
    } catch (err) {
      await step.do("registrar falha", async () => tenant.finishRun(runId, "error", { error: String(err) }));
      throw err;
    }
  }
}
