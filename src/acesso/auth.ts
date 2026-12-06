// =====================================================================
// POWERHOUSE LAB · AUTENTICAÇÃO DO MCP
// Identidade: mini-ID (Supabase Auth, OAuth 2.1). O token chega a cada
// requisição e é verificado aqui com as chaves públicas do mini-ID, sem
// chamar o Supabase. Autoridade: `lab_admins` e `memberships` no D1.
// =====================================================================
import { createRemoteJWKSet, jwtVerify } from "jose";
import { type Env, HttpError, type Tenant, errorParts, problemResponse, tenantStub } from "../shared/util";

/** O que a pessoa pode acessar: admin do Lab e/ou papel em cada tenant (por id). */
export type Access = { labAdmin: boolean; tenants: Map<string, "admin" | "member"> };

export const reply = (data: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

const metadataUrl = (env: Env) => {
  const u = new URL(env.MCP_RESOURCE_URL);
  return `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`;
};

const unauthorized = (env: Env) =>
  problemResponse("UNAUTHENTICATED", undefined, 401, { "www-authenticate": `Bearer resource_metadata="${metadataUrl(env)}"` });

/** RFC 9728: diz ao Claude onde fazer login (o Supabase). */
export function protectedResourceMetadata(env: Env) {
  return reply(
    {
      resource: env.MCP_RESOURCE_URL,
      authorization_servers: [env.AUTH_ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "email", "profile", "offline_access"],
      resource_name: "Powerhouse Lab",
    },
    200,
    { "cache-control": "public, max-age=300" },
  );
}

let jwks: { url: string; set: ReturnType<typeof createRemoteJWKSet> } | null = null;
function keySet(env: Env) {
  const url = env.AUTH_JWKS_URL || `${env.AUTH_ISSUER}/.well-known/jwks.json`;
  if (jwks?.url !== url) jwks = { url, set: createRemoteJWKSet(new URL(url), { cacheMaxAge: 10 * 60_000 }) };
  return jwks.set;
}

export type Who = { sub: string; email: string | null; name: string | null };

/** Quem entrou no Lab (centrado no usuário, sem tenant). Grava no máximo a cada 5 min ou se mudou e-mail/nome. */
async function recordIdentity(env: Env, who: Who) {
  await env.DB.prepare(
    `INSERT INTO identities (user_id, email, name) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, name = excluded.name,
       last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE identities.email IS NOT excluded.email OR identities.name IS NOT excluded.name
        OR identities.last_seen_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 minutes')`,
  ).bind(who.sub, who.email, who.name).run();
}

/** Pessoa (ou agente) do mini-ID que entrou, com o que pode acessar. */
export type Person = { access: Access; who: Who };

export const isJwt = (token: string) => /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
/** Lista de uma variável separada por vírgula (clientes OAuth e audiências aceitos). */
const listOf = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/**
 * Confere um token do mini-ID: assinatura (JWKS), emissor, audiência e cliente OAuth aceitos.
 * Lança 401 UNAUTHENTICATED ou 403 NO_ACCESS. Vale para o MCP e para o HTTP.
 */
export async function verifyPerson(token: string, env: Env): Promise<Person> {
  const clients = listOf(env.AUTH_CLIENT_ID);
  if (!isJwt(token) || clients.length === 0) throw new HttpError(401, "token do mini-ID ausente ou inválido", "UNAUTHENTICATED");
  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(token, keySet(env), {
      issuer: env.AUTH_ISSUER,
      audience: listOf(env.AUTH_AUDIENCE).length ? listOf(env.AUTH_AUDIENCE) : "authenticated",
      algorithms: ["ES256", "RS256", "EdDSA"],
    }));
  } catch {
    throw new HttpError(401, "token do mini-ID inválido ou vencido", "UNAUTHENTICATED");
  }
  // Só tokens de clientes aceitos pelo Lab: tokens de outros clientes (ex.: mini system) não entram.
  if (
    claims.role !== "authenticated" ||
    claims.is_anonymous === true ||
    typeof claims.client_id !== "string" ||
    !clients.includes(claims.client_id) ||
    typeof claims.session_id !== "string" ||
    typeof claims.sub !== "string"
  ) {
    throw new HttpError(401, "token de um cliente que o Lab não aceita", "UNAUTHENTICATED");
  }
  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const name = [meta.full_name, meta.name, meta.display_name].find((v): v is string => typeof v === "string" && v.trim() !== "") ?? null;
  const who: Who = { sub: claims.sub, email: typeof claims.email === "string" ? claims.email : null, name };
  await recordIdentity(env, who);
  const access = await accessOf(env, claims.sub);
  if (!access.labAdmin && access.tenants.size === 0) throw new HttpError(403, `sem papel em nenhum tenant (${claims.sub})`, "NO_ACCESS");
  return { access, who };
}

/** MCP: o mesmo login, com a resposta que o cliente MCP espera (401 com WWW-Authenticate). */
export async function authenticate(req: Request, env: Env): Promise<Person | Response> {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return unauthorized(env);
  try {
    return await verifyPerson(token, env);
  } catch (err) {
    const parts = errorParts(err);
    if (parts?.code === "NO_ACCESS") return problemResponse("NO_ACCESS", undefined, 403, {}, { user_id: parts.detail.match(/\(([^)]+)\)/)?.[1] });
    return unauthorized(env);
  }
}

/** Quem chama existe como pessoa em cada tenant que usa, com o mesmo id do mini-ID (linha em memberships, sem papel se ninguém deu). */
export async function ensurePresence(env: Env, who: Who, t: Tenant) {
  try {
    const seen = await env.DB.prepare("SELECT email, name FROM memberships WHERE user_id = ? AND tenant_id = ?")
      .bind(who.sub, t.id).first<{ email: string | null; name: string | null }>();
    if (seen && seen.email === who.email && seen.name === who.name) return;
    const r = await tenantStub(env, t.id).syncIdentityPerson({ id: who.sub, email: who.email, name: who.name, event: seen ? "updated" : "created" });
    await env.DB.prepare(
      `INSERT INTO memberships (user_id, tenant_id, entity_id, email, name) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, tenant_id) DO UPDATE SET entity_id = excluded.entity_id, email = excluded.email,
         name = excluded.name, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    ).bind(who.sub, t.id, r.entity.id, who.email, who.name).run();
  } catch (err) {
    console.error("presença da identidade no tenant falhou", t.slug, err);
  }
}

async function accessOf(env: Env, userId: string): Promise<Access> {
  const [admin, members] = await env.DB.batch([
    env.DB.prepare("SELECT 1 AS ok FROM lab_admins WHERE user_id = ? AND revoked_at IS NULL").bind(userId),
    env.DB.prepare("SELECT tenant_id, role FROM memberships WHERE user_id = ? AND role IS NOT NULL AND revoked_at IS NULL").bind(userId),
  ]);
  return {
    labAdmin: (admin!.results?.length ?? 0) > 0,
    tenants: new Map((members!.results as { tenant_id: string; role: "admin" | "member" }[]).map((m) => [m.tenant_id, m.role])),
  };
}
