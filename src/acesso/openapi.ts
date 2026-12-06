// =====================================================================
// POWERHOUSE LAB · OPENAPI 3.1
// Gerado da tabela de rotas (./rotas.ts) e dos esquemas Zod que validam
// cada rota. Nada é escrito à mão aqui: rota nova aparece sozinha.
// =====================================================================
import { createHash } from "node:crypto";
import { z } from "zod";
import { ERROR_CODES } from "../shared/erros";
import type { Env } from "../shared/util";
import { LAB_VERSION } from "./descoberta";
import type { Route } from "./rotas";

/**
 * JSON Schema de um esquema Zod, com as definições internas ($defs) levadas para
 * components.schemas: num documento OpenAPI, "#/..." aponta para a raiz do documento.
 */
function schemaOf(s: z.ZodType, defs: Record<string, unknown>, io: "input" | "output" = "input") {
  const { $schema: _, $defs, ...rest } = z.toJSONSchema(s, { target: "draft-2020-12", io, unrepresentable: "any" }) as Record<string, any>;
  if (!$defs) return rest;
  // Nomes gerados (__schema0) mudam de uma chamada para outra: o nome final vem do conteúdo.
  const names: Record<string, string> = {};
  for (const [k, v] of Object.entries($defs)) {
    names[k] = k.startsWith("__") ? (JSON.stringify(v).includes('"anyOf":[{"type":"string"},{"type":"number"}') ? "Json" : `S${createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 8)}`) : k;
  }
  const fix = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/"#\/\$defs\/([^"]+)"/g, (_m, k: string) => `"#/components/schemas/${names[k] ?? k}"`));
  for (const [k, v] of Object.entries($defs)) defs[names[k]!] = fix(v);
  return fix(rest);
}

const Problem = {
  type: "object",
  description: "Problem Details (RFC 9457) com o código do Lab",
  required: ["type", "title", "status", "code"],
  properties: {
    type: { type: "string", format: "uri" },
    title: { type: "string" },
    status: { type: "integer" },
    code: { type: "string", enum: ERROR_CODES },
    detail: { type: "string" },
    next_action: { type: "string" },
  },
};

const SECURITY: Record<Route["auth"], Record<string, string[]>[]> = {
  public: [],
  admin: [{ adminToken: [] }],
  tenant: [{ miniId: [] }, { tenantToken: [] }, { adminToken: [] }],
  person: [{ miniId: [] }],
};

const AUTH_NOTE: Record<Route["auth"], string> = {
  public: "Sem login.",
  admin: "Só com o secret ADMIN_TOKEN.",
  tenant: "Token do mini-ID (a resposta respeita o papel da pessoa no tenant), token de app do tenant (vale como admin do tenant) ou ADMIN_TOKEN.",
  person: "Token do mini-ID.",
};

let cache: { origin: string; doc: unknown } | null = null;

export function openapiDocument(routes: Route[], env: Env, origin: string) {
  if (cache?.origin === origin) return cache.doc;
  const defs: Record<string, unknown> = {};
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    if (r.method === "HEAD") continue;
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const query = r.query
      ? Object.entries((schemaOf(r.query, defs).properties ?? {}) as Record<string, unknown>).map(([name, schema]) => ({ name, in: "query", required: false, schema }))
      : [];
    const ok = r.response ?? { description: "ok" };
    const op: Record<string, unknown> = {
      tags: [r.tag],
      summary: r.summary,
      description: [r.description, AUTH_NOTE[r.auth]].filter(Boolean).join("\n\n"),
      operationId: `${r.method.toLowerCase()}${r.path.replace(/[{}]/g, "").replace(/[^A-Za-z0-9]+(.)?/g, (_, ch: string | undefined) => (ch ? ch.toUpperCase() : ""))}`,
      ...(params.length || query.length ? { parameters: [...params, ...query] } : {}),
      security: SECURITY[r.auth],
      responses: {
        [String(ok.status ?? 200)]: {
          description: ok.description,
          content: { [ok.contentType ?? "application/json"]: ok.schema ? { schema: schemaOf(ok.schema, defs, "output") } : {} },
        },
        default: { description: "erro", content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } } },
      },
    };
    if (r.body) op.requestBody = { required: !r.optionalBody, content: { "application/json": { schema: schemaOf(r.body, defs) } } };
    if (r.rawBody) op.requestBody = { required: true, content: { [r.rawBody]: { schema: { type: "string", format: "binary" } } } };
    (paths[r.path] ??= {})[r.method.toLowerCase()] = op;
  }
  const doc = {
    openapi: "3.1.0",
    info: {
      title: "Powerhouse Lab",
      version: LAB_VERSION,
      description:
        "Registro multitenant de pessoas, agentes, máquinas, objetos, apps e workflows, com execução de workflows. " +
        "O mesmo backend atende o MCP (/mcp, para LLMs e agentes) e esta API HTTP (para apps e frontends). " +
        "Erros: Problem Details (RFC 9457) com `code` estável. Limite de uso por token ou IP: 429 com Retry-After.",
    },
    servers: [{ url: origin }],
    tags: [
      { name: "Descoberta", description: "Sem login: o que um frontend ou agente lê para se montar" },
      { name: "Eu", description: "Quem chama e o que pode fazer" },
      { name: "Tenant" }, { name: "Registro" }, { name: "Workflows" }, { name: "Eventos" }, { name: "Admin" },
    ],
    paths,
    components: {
      schemas: { Problem, ...defs },
      securitySchemes: {
        miniId: {
          type: "oauth2",
          description: "Login do mini-ID (OAuth 2.1 com PKCE). O token precisa ser de um cliente aceito pelo Lab.",
          flows: {
            authorizationCode: {
              authorizationUrl: `${env.AUTH_ISSUER}/oauth/authorize`,
              tokenUrl: `${env.AUTH_ISSUER}/oauth/token`,
              refreshUrl: `${env.AUTH_ISSUER}/oauth/token`,
              scopes: { openid: "identidade", email: "e-mail", profile: "nome", offline_access: "refresh token" },
            },
          },
        },
        tenantToken: { type: "http", scheme: "bearer", description: "Token de app de um tenant (comando issue_token)" },
        adminToken: { type: "http", scheme: "bearer", description: "Secret ADMIN_TOKEN do Worker" },
      },
    },
  };
  cache = { origin, doc };
  return doc;
}
