// =====================================================================
// POWERHOUSE LAB · AUTENTICAÇÃO
// Identidade: mini-ID (Supabase Auth, OAuth 2.1), que emite os tokens.
// O Lab só os confere, com as chaves públicas do mini-ID, sem chamar o
// Supabase. No /mcp, a porta é o OAuthResourceServer da Cloudflare (mcp.ts),
// que usa verifyToken daqui. Autoridade: `lab_admins` e `memberships` no D1.
// =====================================================================
import { createRemoteJWKSet, jwtVerify } from "jose";
import { type Env, HttpError, type Tenant, tenantStub } from "../shared/util";

/** O que a pessoa pode acessar: admin do Lab e/ou papel em cada tenant (por id). */
export type Access = { labAdmin: boolean; tenants: Map<string, "admin" | "member"> };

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

/** O token conferido: quem é, para qual audiência, até quando e por qual cliente OAuth. */
export type Verified = { who: Who; audience: string[]; expiresAt?: number; clientId: string };

/**
 * Confere um token do mini-ID: assinatura (JWKS), emissor, audiência e cliente OAuth aceitos.
 * Registra quem entrou. Lança 401 UNAUTHENTICATED.
 */
export async function verifyToken(token: string, env: Env): Promise<Verified> {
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
  const aud = claims.aud;
  return {
    who,
    audience: Array.isArray(aud) ? aud.map(String) : typeof aud === "string" ? [aud] : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    clientId: claims.client_id,
  };
}

/** O que a pessoa acessa; sem papel em lugar nenhum = 403 NO_ACCESS. */
export async function personOf(env: Env, who: Who): Promise<Person> {
  const access = await accessOf(env, who.sub);
  if (!access.labAdmin && access.tenants.size === 0) throw new HttpError(403, `sem papel em nenhum tenant (${who.sub})`, "NO_ACCESS");
  return { access, who };
}

/** Token do mini-ID → pessoa com acesso. Para a API HTTP; no /mcp, o OAuthResourceServer faz a primeira metade. */
export async function verifyPerson(token: string, env: Env): Promise<Person> {
  return personOf(env, (await verifyToken(token, env)).who);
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
