// Guardas de segurança que leem a lista de rotas: rota nova sem proteção quebra o CI sozinha.
import { beforeAll, describe, expect, it } from "vitest";
import { call, member, mockJwks, newTenant, token } from "./helpers";
import { ROUTES } from "./src";

beforeAll(mockJwks);

/** Escritas que um membro pode fazer (com regras próprias dentro da rota). Qualquer outra pede admin. */
const MEMBER_WRITES = new Set(["POST /t/{tenant}/workflows", "POST /t/{tenant}/workflows/{ref}/run"]);

const fill = (path: string, tenant: string) => path.replace("{tenant}", tenant).replace(/\{\w+\}/g, "x");

describe("segurança das rotas", () => {
  it("toda rota que não é pública recusa quem chega sem login", async () => {
    const { slug } = await newTenant("seg");
    const closed = ROUTES.filter((r) => r.auth !== "public");
    expect(closed.length).toBeGreaterThan(20);
    for (const r of closed) {
      const res = await call(fill(r.path, slug), { method: r.method, headers: { "content-type": "application/json" }, body: r.method === "GET" ? undefined : "{}" });
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
      const body = (await res.json()) as any;
      expect(body.code, `${r.method} ${r.path}`).toBe("UNAUTHENTICATED");
    }
  });

  it("toda escrita no tenant pede admin, menos as liberadas de propósito", () => {
    const writes = ROUTES.filter((r) => r.auth === "tenant" && r.method !== "GET");
    for (const r of writes) {
      const key = `${r.method} ${r.path}`;
      if (MEMBER_WRITES.has(key)) expect(r.need, key).toBeUndefined();
      else expect(r.need, `${key} precisa de need: "admin" ou entrar em MEMBER_WRITES com justificativa`).toBe("admin");
    }
  });

  it("membro recebe 403 em toda rota que pede admin, antes de qualquer efeito", async () => {
    const { id, slug } = await newTenant("seg2");
    const sub = crypto.randomUUID();
    await member(sub, id, "member");
    const tk = await token(sub);
    for (const r of ROUTES.filter((x) => x.need === "admin")) {
      const res = await call(fill(r.path, slug), {
        method: r.method, headers: { authorization: `Bearer ${tk}`, "content-type": "application/json" }, body: r.method === "GET" ? undefined : "{}",
      });
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      expect(((await res.json()) as any).code).toBe("FORBIDDEN");
    }
  });

  it("toda rota declara tag e resumo (o contrato não tem rota sem descrição)", () => {
    for (const r of ROUTES) {
      expect(r.tag, `${r.method} ${r.path}`).toBeTruthy();
      expect(r.summary.length, `${r.method} ${r.path}`).toBeGreaterThan(5);
    }
  });
});
