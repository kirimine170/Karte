import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest(async () => ({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: {
        DOC_MIGRATIONS: await readD1Migrations("migrations"),
        AUDIT_MIGRATIONS: await readD1Migrations("migrations-audit"),
      },
    },
  }))],
  test: { fileParallelism: false },
});
