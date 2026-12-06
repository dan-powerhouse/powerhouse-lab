import { env, exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { vi } from "vitest";
import { catalogFromR2, ensureCatalog, ensureControlPlane, tenantStub } from "./src";

export const BASE = "https://lab.danpowerhouse.com";
export const ADMIN = { authorization: "Bearer test-admin-token" };

export const uid = () => Math.random().toString(36).slice(2, 8);

export function call(path: string, init: RequestInit = {}) {
  return exports.default.fetch(new Request(`${BASE}${path}`, init));
}

export async function admin(command: string, args: Record<string, unknown> = {}) {
  const r = await call("/admin/commands", {
    method: "POST",
    headers: { ...ADMIN, "content-type": "application/json" },
    body: JSON.stringify({ command, args }),
  });
  return (await r.json()) as { id: number; status: string; result: any };
}

/** Cria um tenant ativo como o workflow de provisionamento faria (sem esperar o motor). */
export async function newTenant(prefix = "t") {
  await ensureControlPlane(env);
  const slug = `${prefix}-${uid()}`;
  const id = `tnt_${uid()}${uid()}`;
  await env.DB.prepare("INSERT INTO tenants (id, slug, name, status) VALUES (?, ?, ?, 'active')").bind(id, slug, `Tenant ${slug}`).run();
  const stub = tenantStub(env, id);
  await stub.init({ tenantId: id, slug, name: `Tenant ${slug}` });
  await ensureCatalog(env);
  for (const p of await catalogFromR2(env, "system")) await stub.installSkill(`system/${p.skill.name}`);
  for (const p of (await catalogFromR2(env, "catalog")).filter((c) => c.meta.isDefault)) await stub.installSkill(`catalog/${p.skill.name}`);
  return { id, slug, stub };
}

export async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`tempo esgotado; último valor: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 100));
    v = await fn();
  }
  return v;
}

export const settled = (stub: ReturnType<typeof tenantStub>, runId: string, accept = ["done", "error"]) =>
  until(() => stub.getRun(runId), (r: any) => accept.includes(r.status));

// ------------------------------------------------------------------ MCP

const keys = generateKeyPair("ES256", { extractable: true });
let jwksMocked = false;

/** mini-ID falso para /api/invite: o teste escolhe a resposta e lê as chamadas. */
export const miniId: { calls: { authorization: string | null; body: any }[]; respond: (call: { body: any }) => Response } = {
  calls: [],
  respond: () => Response.json({ user_id: crypto.randomUUID(), status: "invited" }, { status: 201 }),
};

/** O MCP busca as chaves públicas em AUTH_JWKS_URL; o teste responde com a chave dele. */
export async function mockJwks() {
  if (jwksMocked) return;
  jwksMocked = true;
  const jwk = { ...(await exportJWK((await keys).publicKey)), kid: "test", alg: "ES256", use: "sig" };
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === env.AUTH_JWKS_URL) return Response.json({ keys: [jwk] });
    if (url === new URL("/api/invite", env.MINI_ID_URL).href) {
      const req = new Request(input, init);
      const call = { authorization: req.headers.get("authorization"), body: await req.json() };
      miniId.calls.push(call);
      return miniId.respond(call);
    }
    return real(input, init);
  });
}

export async function token(sub: string, over: Record<string, unknown> = {}) {
  return new SignJWT({
    role: "authenticated",
    client_id: env.AUTH_CLIENT_ID,
    session_id: "sess-1",
    email: `${sub.slice(0, 8)}@exemplo.pt`,
    user_metadata: { full_name: "Pessoa Teste" },
    ...over,
  })
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setIssuer(env.AUTH_ISSUER)
    .setAudience((over.aud as string | undefined) ?? env.AUTH_AUDIENCE!)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign((await keys).privateKey);
}

/** Admin do Lab: vê e faz tudo. */
export async function labAdmin(sub: string) {
  await ensureControlPlane(env);
  await env.DB.prepare("INSERT OR REPLACE INTO lab_admins (user_id, label) VALUES (?, 'teste')").bind(sub).run();
}

/** Papel de uma pessoa num tenant. */
export async function member(sub: string, tenantId: string, role: "admin" | "member" = "member") {
  await ensureControlPlane(env);
  await env.DB.prepare(
    `INSERT INTO memberships (user_id, tenant_id, entity_id, role) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = excluded.role`,
  ).bind(sub, tenantId, sub, role).run();
}

let rpcId = 0;
export async function mcp(bearer: string | null, method: string, params: Record<string, any> = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  if (method === "tools/call") headers["mcp-name"] = params.name;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const body = {
    jsonrpc: "2.0",
    id: ++rpcId,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "teste", version: "1.0.0" },
      },
    },
  };
  return call("/mcp", { method: "POST", headers, body: JSON.stringify(body) });
}

/** Lê a resposta JSON-RPC (JSON puro ou SSE). */
export async function rpcResult(r: Response): Promise<any> {
  const text = await r.text();
  const raw = r.headers.get("content-type")?.includes("text/event-stream")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).pop()!
    : text;
  const msg = JSON.parse(raw);
  if (msg.error) throw new Error(`rpc error: ${JSON.stringify(msg.error)}`);
  return msg.result;
}

export async function tool(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const result = await rpcResult(await mcp(bearer, "tools/call", { name, arguments: args }));
  return { isError: !!result.isError, data: JSON.parse(result.content[0].text) };
}
