// Só nos testes: as migrações lidas pelo vitest.config.ts (readD1Migrations).
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: { name: string; queries: string[] }[];
  }
}
