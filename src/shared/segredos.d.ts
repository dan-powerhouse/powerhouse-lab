// Segredos do Worker: não ficam no wrangler.jsonc, então o `wrangler types` não os conhece.
// Somam-se ao Env gerado (worker-configuration.d.ts).
declare namespace Cloudflare {
  interface Env {
    /** API /admin. Sem ele, desligada. */
    ADMIN_TOKEN?: string;
    /** Convites pelo mini-ID (igual no Worker mini-identity). Sem ele, invite desligado. */
    LAB_INVITE_TOKEN?: string;
    /** Só em teste. Em produção: <AUTH_ISSUER>/.well-known/jwks.json. */
    AUTH_JWKS_URL?: string;
  }
}
