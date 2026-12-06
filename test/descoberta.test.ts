import { env } from "cloudflare:workers";
import { parseSkill } from "agents/skills";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ROUTES } from "./src";
import { call, newTenant } from "./helpers";
import publicSkill from "../skills/publicas/powerhouse-lab/SKILL.md";

const getJson = async (path: string, init?: RequestInit) => {
  const r = await call(path, init);
  return { r, body: (await r.json()) as any };
};

describe("descoberta pública", () => {
  it("a raiz aponta para tudo, também no cabeçalho Link", async () => {
    const { r, body } = await getJson("/");
    expect(body.discovery).toMatchObject({
      api_catalog: "https://lab.danpowerhouse.com/.well-known/api-catalog",
      openapi: "https://lab.danpowerhouse.com/openapi.json",
      mcp: "https://lab.danpowerhouse.com/mcp",
    });
    const link = r.headers.get("link")!;
    for (const rel of ["api-catalog", "service-desc", "mcp-server-card", "agent-skills", "service-doc"]) expect(link).toContain(`rel="${rel}"`);
  });

  it("health confere o D1", async () => {
    const { r, body } = await getJson("/health");
    expect(r.status).toBe(200);
    expect(body).toMatchObject({ status: "ok", version: expect.any(String) });
  });

  it("catálogo de APIs no formato do RFC 9727, também por HEAD", async () => {
    const r = await call("/.well-known/api-catalog");
    expect(r.headers.get("content-type")).toBe('application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"');
    const body = (await r.json()) as any;
    expect(body.linkset.map((l: any) => l.anchor)).toEqual(["https://lab.danpowerhouse.com/", "https://lab.danpowerhouse.com/mcp"]);
    expect(body.linkset[0]["service-desc"][0]).toEqual({ href: "https://lab.danpowerhouse.com/openapi.json", type: "application/openapi+json" });
    const head = await call("/.well-known/api-catalog", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("OpenAPI 3.1 gerado da tabela de rotas: toda rota está documentada, com entrada e erro", async () => {
    const { r, body } = await getJson("/openapi.json");
    expect(r.headers.get("content-type")).toBe("application/openapi+json");
    expect(body.openapi).toBe("3.1.0");
    for (const route of ROUTES) {
      if (route.method === "HEAD") continue;
      const op = body.paths[route.path]?.[route.method.toLowerCase()];
      expect(op, `${route.method} ${route.path}`).toBeDefined();
      expect(op.responses.default.content["application/problem+json"]).toBeDefined();
      if (route.body) expect(op.requestBody.content["application/json"].schema).toBeTypeOf("object");
    }
    const resolve = (x: any) => (x.$ref ? body.components.schemas[x.$ref.split("/").pop()] : x);
    const create = resolve(body.paths["/t/{tenant}/entities"].post.requestBody.content["application/json"].schema);
    expect(create.properties.kind.enum).toEqual(["person", "agent", "machine", "object", "app"]);
    expect(create.additionalProperties).toBe(false);
    // toda referência aponta para algo que existe no documento
    for (const ref of JSON.stringify(body).match(/"\$ref":"[^"]+"/g) ?? []) {
      const name = ref.split("/").pop()!.replace('"', "");
      expect(ref.includes("#/components/schemas/"), ref).toBe(true);
      expect(body.components.schemas[name], ref).toBeDefined();
    }
    expect(body.paths["/t/{tenant}/entities"].get.parameters.map((p: any) => p.name)).toEqual(["tenant", "q", "kind", "status", "limit", "after"]);
    expect(body.components.schemas.Problem.properties.code.enum).toContain("TENANT_FORBIDDEN");
    const ids = Object.values(body.paths).flatMap((m: any) => Object.values(m).map((o: any) => o.operationId));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("cartão do servidor MCP", async () => {
    const { body } = await getJson("/.well-known/mcp/server-card.json");
    expect(body).toMatchObject({
      serverInfo: { name: "powerhouse-lab" },
      transport: { type: "streamable-http", endpoint: "https://lab.danpowerhouse.com/mcp" },
      authentication: { required: true },
    });
  });

  it("índice de SKILLs públicas: uma SKILL no padrão, com o digest do arquivo servido", async () => {
    const { body } = await getJson("/.well-known/agent-skills/index.json");
    expect(body.$schema).toBe("https://schemas.agentskills.io/discovery/0.2.0/schema.json");
    expect(body.skills).toHaveLength(1);
    const [s] = body.skills;
    const md = await call(s.url);
    expect(md.headers.get("content-type")).toContain("text/markdown");
    const text = await md.text();
    expect(s.digest).toBe(`sha256:${createHash("sha256").update(text).digest("hex")}`);
    const parsed = parseSkill(publicSkill, { directory: "powerhouse-lab" });
    expect(parsed.ok && parsed.warnings).toEqual([]);
  });
});

describe("HTTP: CORS, método, validação", () => {
  it("rotas públicas aceitam qualquer origem; rotas com login só as da lista; /admin e /mcp nenhuma", async () => {
    const pub = await call("/openapi.json", { headers: { origin: "https://qualquer.example" } });
    expect(pub.headers.get("access-control-allow-origin")).toBe("*");
    const { slug } = await newTenant("cors");
    const ok = await call(`/t/${slug}`, { headers: { origin: "https://queue.danpowerhouse.com" } });
    expect(ok.status).toBe(401);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://queue.danpowerhouse.com");
    const other = await call(`/t/${slug}`, { headers: { origin: "https://outro.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    const adm = await call("/admin/tenants", { headers: { origin: "https://queue.danpowerhouse.com" } });
    expect(adm.headers.get("access-control-allow-origin")).toBeNull();

    const pre = await call(`/t/${slug}/entities`, {
      method: "OPTIONS",
      headers: { origin: "https://queue.danpowerhouse.com", "access-control-request-method": "POST" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toContain("authorization");
    const preBad = await call(`/t/${slug}/entities`, { method: "OPTIONS", headers: { origin: "https://outro.example" } });
    expect(preBad.headers.get("access-control-allow-origin")).toBeNull();
    expect(env.CORS_ORIGINS).toBe("https://queue.danpowerhouse.com");
  });

  it("limite de uso nativo: passou de 300 por minuto, 429 com Retry-After", async () => {
    const headers = { "cf-connecting-ip": `203.0.113.${Math.floor(Math.random() * 250)}` };
    let last: Response | null = null;
    for (let i = 0; i < 301; i++) last = await call("/.well-known/mcp/server-card.json", { headers });
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBe("60");
    expect(((await last!.json()) as any).code).toBe("RATE_LIMITED");
    expect((await call("/.well-known/mcp/server-card.json", { headers: { "cf-connecting-ip": "198.51.100.7" } })).status).toBe(200);
  });

  it("método errado responde 405 com Allow", async () => {
    const r = await call("/openapi.json", { method: "DELETE" });
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("GET");
    expect(((await r.json()) as any).code).toBe("METHOD_NOT_ALLOWED");
  });
});
