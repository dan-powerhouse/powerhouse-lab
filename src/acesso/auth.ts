// =====================================================================
// POWERHOUSE LAB · AUTENTICAÇÃO DO MCP
// Identidade: mini-ID (Supabase Auth, OAuth 2.1). O token chega a cada
// requisição e é verificado aqui com as chaves públicas do mini-ID, sem
// chamar o Supabase. Autoridade: tabela `operators` no D1.
// =====================================================================
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "../shared/util";

export type Operator = {
  supabase_user_id: string;
  label: string | null;
  role: "owner" | "editor" | "viewer";
  tenants: string;
  default_tenant: string | null;
};

export const reply = (data: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

const metadataUrl = (env: Env) => {
  const u = new URL(env.MCP_RESOURCE_URL);
  return `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`;
};

const unauthorized = (env: Env, code = "UNAUTHENTICATED") =>
  reply({ error: code }, 401, { "www-authenticate": `Bearer resource_metadata="${metadataUrl(env)}"` });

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

export async function authenticate(req: Request, env: Env): Promise<{ operator: Operator; who: Who } | Response> {
  const token = /^Bearer\s+([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token || !env.AUTH_CLIENT_ID) return unauthorized(env);
  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(token, keySet(env), {
      issuer: env.AUTH_ISSUER,
      audience: env.AUTH_AUDIENCE || "authenticated",
      algorithms: ["ES256", "RS256", "EdDSA"],
    }));
  } catch {
    return unauthorized(env);
  }
  // Só tokens emitidos para o cliente do Lab: tokens de outros clientes (ex.: mini system) não entram.
  if (
    claims.role !== "authenticated" ||
    claims.is_anonymous === true ||
    claims.client_id !== env.AUTH_CLIENT_ID ||
    typeof claims.session_id !== "string" ||
    typeof claims.sub !== "string"
  ) {
    return unauthorized(env);
  }
  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const name = [meta.full_name, meta.name, meta.display_name].find((v): v is string => typeof v === "string" && v.trim() !== "") ?? null;
  const who: Who = { sub: claims.sub, email: typeof claims.email === "string" ? claims.email : null, name };
  await recordIdentity(env, who);
  const operator = await env.DB.prepare(
    "SELECT supabase_user_id, label, role, tenants, default_tenant FROM operators WHERE supabase_user_id = ? AND revoked_at IS NULL",
  ).bind(claims.sub).first<Operator>();
  if (!operator) return reply({ error: "NOT_AN_OPERATOR", supabase_user_id: claims.sub }, 403);
  return { operator, who };
}
