// =====================================================================
// POWERHOUSE LAB · TIPOS DE PASSO
// Registro dos tipos de passo que um workflow pode usar.
// - Ações: cada uma roda dentro de um step.do (com retry) no motor.
// - Controle: passos nativos do Cloudflare Workflows (sleep, waitForEvent).
// Um tipo novo de passo entra aqui (handler) e na lista ACTIONS.
// =====================================================================
import { NonRetryableError } from "cloudflare:workflows";
import { type Env, tenantStub } from "../shared/util";

export type TenantApi = ReturnType<typeof tenantStub>;

/** O que um passo recebe para trabalhar. */
export type StepContext = { env: Env; tenant: TenantApi; tenantId: string; actor: string };
type Handler = (ctx: StepContext, a: Record<string, any>) => Promise<unknown>;

/** Todos os valores aceitos em `do` (a ordem aparece nas mensagens de erro). */
export const ACTIONS = [
  "entity.upsert", "entity.archive", "relation.create", "emit", "workflow.run",
  "snapshot", "blob.put", "http", "sleep", "wait_for_event",
] as const;

/** Passos executados pelo próprio motor, fora de step.do. */
export const CONTROL_STEPS = ["sleep", "wait_for_event"] as const;

export const ACTION_HANDLERS: Record<string, Handler> = {
  "entity.upsert": ({ tenant, actor }, a) => tenant.upsertEntity(a, actor),
  "entity.archive": ({ tenant, actor }, a) => tenant.archiveEntity(a.id, actor),
  "relation.create": ({ tenant, actor }, a) => tenant.relate(a.from, a.predicate, a.to, a.data ?? {}, actor),
  emit: ({ tenant, actor }, a) => tenant.emit(a.type, a.payload ?? {}, actor),
  "workflow.run": ({ tenant, actor }, a) => tenant.startRun(a.workflow, a.input ?? {}, actor),
  snapshot: ({ tenant, actor }) => tenant.snapshot(actor),

  "blob.put": async ({ env, tenantId }, a) => {
    const key = `tenants/${tenantId}/files/${String(a.key ?? `${Date.now()}.json`).replace(/^\/+/, "")}`;
    const isText = typeof a.content === "string";
    const body = isText ? a.content : JSON.stringify(a.content ?? null, null, 2);
    await env.BLOBS.put(key, body, {
      httpMetadata: { contentType: a.content_type ?? (isText ? "text/plain; charset=utf-8" : "application/json") },
    });
    return { key, size: body.length };
  },

  http: async (_ctx, a) => {
    const res = await fetch(a.url, {
      method: a.method ?? "GET",
      headers: a.headers,
      body: a.body === undefined ? undefined : typeof a.body === "string" ? a.body : JSON.stringify(a.body),
    });
    const text = (await res.text()).slice(0, 65536);
    if (!res.ok && a.fail_on_error !== false) throw new Error(`HTTP ${res.status} em ${a.url}`);
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, body };
  },
};

/** Executa uma ação. Ação desconhecida não tem retry. */
export async function act(ctx: StepContext, action: string, a: Record<string, any>): Promise<any> {
  if (!Object.hasOwn(ACTION_HANDLERS, action)) throw new NonRetryableError(`ação desconhecida: ${action}`);
  return ACTION_HANDLERS[action]!(ctx, a);
}
