// =====================================================================
// POWERHOUSE LAB · ADMINISTRAÇÃO
// Comandos do dono do Lab. Rodam por HTTP (POST /admin/commands, com
// ADMIN_TOKEN, resposta na hora) ou por uma mensagem na Cloudflare Queue
// powerhouse-lab-admin (painel → Queues → Send message). O resultado da fila
// vai para os Workers Logs; o que falha por erro passageiro volta para a fila
// e, depois de 3 tentativas, cai na powerhouse-lab-admin-dlq.
// =====================================================================
import {
  type Env, HttpError, SLUG_RE, type Tenant,
  cleanError, errorParts, json, newToken, sha256, tenantStub,
} from "../shared/util";
import { z } from "zod";
import { catalogPackage } from "../espacos/catalogo";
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
      if (!/^[a-z0-9-]{1,64}$/.test(name) || !catalogPackage(`catalog/${name}/`))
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
      return { tenant: t.slug, token, aviso: "Copie agora: o Lab guarda só o hash e não mostra de novo." };
    }
    default:
      throw new HttpError(400, `comando desconhecido: ${command} (use ${COMMANDS.join(", ")})`);
  }
}

async function execute(env: Env, command: string, args: Record<string, unknown>) {
  try {
    return { command, status: "done", result: await runCommand(env, command, args) };
  } catch (err) {
    return { command, status: "error", result: { error: cleanError(err) } };
  }
}

const AdminCommand = z.object({
  command: z.enum(COMMANDS),
  args: z.record(z.string(), z.unknown()).optional(),
}).strict().meta({ id: "AdminCommand" });

/** Pela fila, o resultado vai para os logs: emitir token só por HTTP, para o token não aparecer em log. */
const QueuedCommand = AdminCommand.refine((m) => m.command !== "issue_token", { message: "issue_token só por POST /admin/commands" });

/**
 * Consumidor da Queue powerhouse-lab-admin. Mensagem: {"command": "...", "args": {...}}.
 * Comando inválido ou recusado (4xx): registrado no log e descartado. Falha passageira: volta para a fila.
 */
export async function consumeAdminQueue(batch: MessageBatch<unknown>, env: Env) {
  for (const msg of batch.messages) {
    const parsed = QueuedCommand.safeParse(typeof msg.body === "string" ? safeJson(msg.body) : msg.body);
    if (!parsed.success) {
      console.error(JSON.stringify({ admin_queue: msg.id, status: "invalid", error: parsed.error.issues.map((i) => i.message).join("; ") }));
      msg.ack();
      continue;
    }
    const { command, args = {} } = parsed.data;
    try {
      const result = await runCommand(env, command, args);
      console.log(JSON.stringify({ admin_queue: msg.id, command, status: "done", result }));
      msg.ack();
    } catch (err) {
      // Erro do Lab com status 4xx (local ou vindo por RPC do Durable Object): recusa definitiva.
      const parts = errorParts(err);
      const recusado = parts !== null && parts.status < 500;
      console.error(JSON.stringify({ admin_queue: msg.id, command, status: recusado ? "error" : "retry", attempts: msg.attempts, error: cleanError(err) }));
      if (recusado) msg.ack();
      else msg.retry();
    }
  }
}

const safeJson = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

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
    description: `Os mesmos comandos da Queue powerhouse-lab-admin, com a resposta na hora: ${COMMANDS.join(", ")}.`,
    body: AdminCommand,
    handler: async (c) => json(await execute(c.env, c.body.command, c.body.args ?? {})),
  },
];
