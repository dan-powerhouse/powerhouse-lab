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
  test: { include: ["test/**/*.test.ts"] },
});
