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
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
