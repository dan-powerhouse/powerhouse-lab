import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ADMIN_TOKEN: "test-admin-token",
          AUTH_JWKS_URL: "https://jwks.test/keys",
          LAB_INVITE_TOKEN: "test-lab-invite-token-0123456789abcdef",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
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
