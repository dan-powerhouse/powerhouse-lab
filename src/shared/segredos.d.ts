// Segredos do Worker: não ficam no wrangler.jsonc, então o `wrangler types` não os conhece.
// Somam-se ao Env gerado (worker-configuration.d.ts).
declare namespace Cloudflare {
  interface Env {
    /** API /admin. Sem ele, desligada. */
    ADMIN_TOKEN?: string;
    /** Avisos do mini-ID (POST /hooks/mini-id). O mesmo valor fica no Vault do Supabase (lab_hook_secret). */
    MINI_ID_HOOK_SECRET?: string;
    /** Convites pelo mini-ID (igual no Worker mini-identity). Sem ele, invite desligado. */
    LAB_INVITE_TOKEN?: string;
    /** Só em teste. Em produção: <AUTH_ISSUER>/.well-known/jwks.json. */
    AUTH_JWKS_URL?: string;
  }
}
