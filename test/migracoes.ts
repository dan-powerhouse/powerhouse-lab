// Antes de cada arquivo de teste: aplica as migrações do D1 (as mesmas que o deploy aplica).
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
