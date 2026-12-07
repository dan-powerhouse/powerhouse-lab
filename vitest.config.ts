import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// As migrações do D1 (migrations/) entram nos testes como no deploy: aplicadas antes de cada arquivo.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ADMIN_TOKEN: "test-admin-token",
          AUTH_JWKS_URL: "https://jwks.test/keys",
          LAB_INVITE_TOKEN: "test-lab-invite-token-0123456789abcdef",
          MINI_ID_HOOK_SECRET: "test-mini-id-hook-secret-0123456789abcdef",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/migracoes.ts"],
    // Cobertura mínima: o CI falha se cair (npm run test:coverage). Istanbul: o provedor que funciona no runtime Workers.
    coverage: {
      provider: "istanbul",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.gen.ts", "src/**/*.d.ts"],
      reporter: ["text-summary"],
      thresholds: { statements: 88, branches: 75, functions: 90, lines: 90 },
    },
  },
});
