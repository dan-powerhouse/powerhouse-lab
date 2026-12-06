// =====================================================================
// POWERHOUSE LAB · ADMINISTRAÇÃO
// Comandos do dono do Lab. Rodam por HTTP (/admin, com ADMIN_TOKEN) ou pelo
// console do D1: uma linha 'pending' em admin_commands é executada pelo cron.
// =====================================================================
import {
  type Env, HttpError, SLUG_RE, type Tenant,
  cleanError, json, newToken, sha256, tenantStub,
} from "../shared/util";
import { z } from "zod";
import { ensureCatalog } from "../espacos/catalogo";
import { DirectoryQuery } from "./esquemas";
import type { LabRoute } from "./endpoint";

export const COMMANDS = [
  "provision_tenant", "suspend_tenant", "resume_tenant", "grant_capability", "revoke_capability",
  "onboard", "upsert_workflow", "run_workflow", "emit_event", "snapshot_tenant", "issue_token",
] as const;

const ONBOARD_KINDS = ["person", "agent", "machine", "object", "app"];

export async function findTenant(env: Env, ref: string): Promise<Tenant> {
  if (!ref) throw new HttpError(400, "informe o tenant (slug ou id)");
  const t = await env.DB.prepare("SELECT id, slug, name, status FROM tenants WHERE slug = ? OR id = ?").bind(ref, ref).first<Tenant>();
  if (!t) throw new HttpError(404, `tenant não encontrado: ${ref}`, "TENANT_NOT_FOUND");
  return t;
}

/** Todos os comandos do admin. Os mesmos rodam pelo console do D1 ou por HTTP. */
async function runCommand(env: Env, command: string, a: Record<string, any>): Promise<unknown> {
  if (command === "provision_tenant") {
    if (!SLUG_RE.test(a.slug ?? "") || !a.name)
      throw new HttpError(400, "provision_tenant precisa de slug (a-z, 0-9, hífen) e name");
    const inst = await env.PROVISION.create({
      id: `provision-${a.slug}-${Date.now()}`,
      params: { slug: a.slug, name: a.name, owner_email: a.owner_email, owner_name: a.owner_name },
    });
    return { workflow_instance: inst.id, ver: "Workers & Pages → Workflows → powerhouse-lab-provision-tenant" };
  }

  const t = await findTenant(env, a.tenant);
  const stub = tenantStub(env, t.id);

  switch (command) {
    case "suspend_tenant":
    case "resume_tenant": {
      const status = command === "suspend_tenant" ? "suspended" : "active";
      await env.DB.prepare("UPDATE tenants SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
        .bind(status, t.id).run();
      return { tenant: t.slug, status };
    }
    case "grant_capability": {
      const name = String(a.capability ?? "");
      await ensureCatalog(env);
      if (!/^[a-z0-9-]{1,64}$/.test(name) || !(await env.SKILLS.head(`catalog/${name}/SKILL.md`)))
        throw new HttpError(404, `capacidade não existe no catálogo: ${a.capability}`);
      await env.DB.prepare(
        `INSERT INTO tenant_capabilities (tenant_id, capability_slug) VALUES (?, ?)
         ON CONFLICT (tenant_id, capability_slug) DO UPDATE SET revoked_at = NULL`,
      ).bind(t.id, name).run();
      const wf = await stub.installSkill(`catalog/${name}`, "admin");
      return { tenant: t.slug, capability: name, workflow_id: wf.id };
    }
    case "revoke_capability": {
      await env.DB.prepare(
        "UPDATE tenant_capabilities SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ? AND capability_slug = ?",
      ).bind(t.id, a.capability).run();
      return stub.disableWorkflow(a.capability, "admin");
    }
    case "onboard": {
      if (!ONBOARD_KINDS.includes(a.kind)) throw new HttpError(400, `kind: ${ONBOARD_KINDS.join(", ")}`);
      return stub.startRun(`onboard-${a.kind}`, a.input ?? {}, "admin");
    }
    case "upsert_workflow": {
      const { tenant: _t, ...wf } = a;
      const r = await stub.upsertWorkflow(wf as any, { trusted: false }, "admin");
      return { id: r.id, slug: r.slug, visibility: r.visibility };
    }
    case "run_workflow":
      return stub.startRun(a.workflow, a.input ?? {}, "admin");
    case "emit_event":
      return stub.emit(a.type, a.payload ?? {}, "admin");
    case "snapshot_tenant":
      return stub.snapshot("admin");
    case "issue_token": {
      const token = newToken();
      await env.DB.prepare("INSERT INTO api_tokens (token_hash, tenant_id, label) VALUES (?, ?, ?)")
        .bind(sha256(token), t.id, a.label ?? null).run();
      return { tenant: t.slug, token, aviso: "Copie agora. Depois apague: UPDATE admin_commands SET result = NULL WHERE id = <este id>" };
    }
    default:
      throw new HttpError(400, `comando desconhecido: ${command} (use ${COMMANDS.join(", ")})`);
  }
}

async function execute(env: Env, id: number, command: string, args: string) {
  let status = "done";
  let result: unknown;
  try {
    result = await runCommand(env, command, JSON.parse(args || "{}"));
  } catch (err) {
    status = "error";
    result = { error: cleanError(err) };
  }
  await env.DB.prepare("UPDATE admin_commands SET status = ?, result = ?, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(status, JSON.stringify(result ?? null), id).run();
  return { id, command, status, result };
}

/** Cron (a cada minuto): executa as linhas 'pending' da tabela admin_commands. */
export async function processPending(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT id, command, args FROM admin_commands WHERE status = 'pending' ORDER BY id LIMIT 25",
  ).all<{ id: number; command: string; args: string }>();
  for (const c of results) {
    const claim = await env.DB.prepare("UPDATE admin_commands SET status = 'running' WHERE id = ? AND status = 'pending'").bind(c.id).run();
    if (!claim.meta.changes) continue;
    await execute(env, c.id, c.command, c.args);
  }
}

const AdminCommand = z.object({
  command: z.enum(COMMANDS),
  args: z.record(z.string(), z.unknown()).optional(),
}).strict().meta({ id: "AdminCommand" });

/** Rotas /admin (secret ADMIN_TOKEN). Registradas em ./api.ts. */
export const adminRoutes: LabRoute[] = [
  {
    method: "GET", path: "/admin/tenants", auth: "admin", tag: "Admin", summary: "Tenants com contagem por tipo",
    handler: async (c) => {
      const { results } = await c.env.DB.withSession("first-unconstrained").prepare("SELECT * FROM v_tenant_overview ORDER BY created_at DESC").all();
      return json(results);
    },
  },
  {
    method: "GET", path: "/admin/directory", auth: "admin", tag: "Admin", summary: "Diretório global (projeção de todos os tenants)",
    query: DirectoryQuery,
    handler: async (c) => {
      const { results } = await c.env.DB.withSession("first-unconstrained").prepare(
        `SELECT t.slug AS tenant, d.* FROM directory d JOIN tenants t ON t.id = d.tenant_id
         WHERE (?1 IS NULL OR d.kind = ?1) AND (?2 IS NULL OR d.name LIKE '%' || ?2 || '%')
         ORDER BY d.updated_at DESC LIMIT 200`,
      ).bind(c.query.kind ?? null, c.query.q ?? null).all();
      return json(results);
    },
  },
  {
    method: "POST", path: "/admin/commands", auth: "admin", tag: "Admin", summary: "Rodar um comando de administração",
    description: `Os mesmos comandos da tabela admin_commands do D1: ${COMMANDS.join(", ")}.`,
    body: AdminCommand,
    handler: async (c) => {
      const argsJson = JSON.stringify(c.body.args ?? {});
      const row = await c.env.DB.prepare("INSERT INTO admin_commands (command, args, status) VALUES (?, ?, 'running') RETURNING id")
        .bind(c.body.command, argsJson).first<{ id: number }>();
      return json(await execute(c.env, row!.id, c.body.command, argsJson));
    },
  },
];
