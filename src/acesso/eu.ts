// =====================================================================
// POWERHOUSE LAB · QUEM SOU E O QUE POSSO
// O catálogo de quem chama: a base para qualquer frontend ou agente se
// montar. O mesmo resultado sai em GET /me (HTTP) e na ferramenta `me` (MCP).
// =====================================================================
import { type Env, HttpError, type Tenant, tenantStub } from "../shared/util";
import { type Person, ensurePresence } from "./auth";
import { type Role, permissions, runsWorkflow, seesWorkflow } from "./papeis";

type TenantRow = Tenant & { role: Role };

/** Tenants a que a pessoa tem acesso, com o papel em cada um. */
export async function tenantsOf(env: Env, person: Person): Promise<TenantRow[]> {
  const { results } = await env.DB.prepare("SELECT id, slug, name, status FROM tenants WHERE status <> 'deleted' ORDER BY slug").all<Tenant>();
  return results
    .filter((t) => person.access.labAdmin || person.access.tenants.has(t.id))
    .map((t) => ({ ...t, role: person.access.labAdmin ? "lab" : person.access.tenants.get(t.id)! }));
}

/**
 * Quem sou, meus tenants e, para um tenant (o indicado, ou o único ativo), o que posso fazer:
 * permissões, tipos que posso cadastrar e workflows que posso ver e rodar, cada um com o
 * schema da entrada (para desenhar o formulário).
 */
export async function describeMe(env: Env, person: Person, tenantRef?: string) {
  const tenants = await tenantsOf(env, person);
  const you = { id: person.who.sub, email: person.who.email, name: person.who.name, lab_admin: person.access.labAdmin };
  const list = tenants.map((t) => ({ id: t.id, slug: t.slug, name: t.name, status: t.status, role: t.role }));
  let focus = tenantRef ? tenants.find((t) => t.slug === tenantRef || t.id === tenantRef) : undefined;
  if (tenantRef && !focus) throw new HttpError(403, tenantRef, "TENANT_FORBIDDEN");
  if (!focus) {
    const active = tenants.filter((t) => t.status === "active");
    if (active.length === 1) focus = active[0];
  }
  if (!focus) return { you, tenants: list, tenant: null };
  if (focus.status !== "active") throw new HttpError(423, `tenant está ${focus.status}`);
  await ensurePresence(env, person.who, focus);
  return { you, tenants: list, tenant: await tenantView(env, focus, focus.role, person.who.sub) };
}

/** O que um papel vê e pode fazer num tenant. Também serve a quem chama com token de app (papel admin). */
export async function tenantView(env: Env, t: Tenant, role: Role, me: string) {
  const stub = tenantStub(env, t.id);
  const can = permissions(role);
  const installed = (await stub.listWorkflows()) as any[];
  const usable = installed.filter((w) => w.enabled && (seesWorkflow(role, me, w) || (can.register && w.slug?.startsWith("onboard-"))));
  const skills = await Promise.all(usable.map((w) => stub.readSkill(w.slug ?? w.id).then((s: any) => [w, s] as const).catch(() => null)));
  const register: unknown[] = [];
  const workflows: unknown[] = [];
  for (const pair of skills) {
    if (!pair) continue;
    const [w, s] = pair;
    if (can.register && w.slug?.startsWith("onboard-")) {
      register.push({ kind: w.slug.slice("onboard-".length), workflow: w.slug, title: s.title, description: s.description, input: s.input });
    }
    if (!seesWorkflow(role, me, w)) continue;
    workflows.push({
      slug: w.slug, title: s.title, description: s.description, type: w.type, visibility: w.visibility, owner_id: w.owner_id,
      trigger: w.trigger_type, event_type: w.event_type, can_run: w.trigger_type !== "event" && runsWorkflow(role, me, w), input: s.input,
    });
  }
  return { id: t.id, slug: t.slug, name: t.name, status: t.status, role, can, register, workflows };
}
