// =====================================================================
// POWERHOUSE LAB · DESCOBERTA PÚBLICA
// O que qualquer frontend, app ou agente lê, sem login, para achar o Lab
// e se montar:
//   /                                  ponto de partida, com cabeçalho Link
//   /health                            situação
//   /.well-known/api-catalog           catálogo das APIs (RFC 9727)
//   /openapi.json e /docs              contrato HTTP (chanfana, em ./api.ts)
//   /.well-known/mcp/server-card.json  o servidor MCP
//   /.well-known/agent-skills/...      a SKILL pública "como usar o Lab"
// SKILLs de sistema e dos tenants não entram aqui: têm visibilidade e
// pedem login (MCP read_skill, HTTP /t/{tenant}/workflows/{ref}/skill).
// =====================================================================
import { createHash } from "node:crypto";
import publicSkill from "../../skills/publicas/powerhouse-lab/SKILL.md";
import { json } from "../shared/util";
import { throughMcpGate } from "./mcp";
import type { LabRoute } from "./endpoint";

export const LAB_VERSION = "1.0.0";
const DOCS = "https://github.com/dan-powerhouse/powerhouse-lab/tree/main/docs";
const SKILL_PATH = "/.well-known/agent-skills/powerhouse-lab/SKILL.md";
const skillDigest = `sha256:${createHash("sha256").update(publicSkill).digest("hex")}`;

const origin = (url: URL) => url.origin;

/** Cabeçalho Link (RFC 8288) que aponta para a descoberta. */
const discoveryLinks = (url: URL) =>
  [
    `<${origin(url)}/.well-known/api-catalog>; rel="api-catalog"`,
    `<${origin(url)}/openapi.json>; rel="service-desc"; type="application/openapi+json"`,
    `<${origin(url)}/.well-known/mcp/server-card.json>; rel="mcp-server-card"`,
    `<${origin(url)}/.well-known/agent-skills/index.json>; rel="agent-skills"`,
    `<${DOCS}>; rel="service-doc"`,
  ].join(", ");

const cached = (seconds: number) => ({ "cache-control": `public, max-age=${seconds}` });

export const publicRoutes: LabRoute[] = [
  {
    method: "GET", path: "/", auth: "public", tag: "Descoberta", summary: "Ponto de partida",
    handler: (c) =>
      json(
        {
          service: "Powerhouse Lab",
          version: LAB_VERSION,
          discovery: {
            api_catalog: `${origin(c.url)}/.well-known/api-catalog`,
            openapi: `${origin(c.url)}/openapi.json`,
            mcp: `${origin(c.url)}/mcp`,
            mcp_server_card: `${origin(c.url)}/.well-known/mcp/server-card.json`,
            agent_skills: `${origin(c.url)}/.well-known/agent-skills/index.json`,
            docs: DOCS,
          },
        },
        200,
        { link: discoveryLinks(c.url), ...cached(300) },
      ),
  },
  {
    method: "GET", path: "/health", auth: "public", tag: "Descoberta", summary: "Situação do Lab",
    description: "Confere o banco de controle (D1). 200 = ok; 503 = fora.",
    handler: async (c) => {
      const t = Date.now();
      await c.env.DB.prepare("SELECT 1").first();
      return json({ status: "ok", version: LAB_VERSION, d1_ms: Date.now() - t, time: new Date().toISOString() }, 200, { "cache-control": "no-store" });
    },
  },
  {
    method: "GET", path: "/.well-known/api-catalog", auth: "public", tag: "Descoberta", summary: "Catálogo das APIs (RFC 9727)",
    response: { description: "Linkset", contentType: "application/linkset+json" },
    handler: (c) => {
      const o = origin(c.url);
      const body = {
        linkset: [
          {
            anchor: `${o}/`,
            "service-desc": [{ href: `${o}/openapi.json`, type: "application/openapi+json" }],
            "service-doc": [{ href: DOCS, type: "text/html" }],
            status: [{ href: `${o}/health`, type: "application/json" }],
          },
          {
            anchor: `${o}/mcp`,
            "service-desc": [{ href: `${o}/.well-known/mcp/server-card.json`, type: "application/json" }],
            "service-doc": [{ href: `${o}${SKILL_PATH}`, type: "text/markdown" }],
            status: [{ href: `${o}/health`, type: "application/json" }],
          },
        ],
      };
      return new Response(c.req.method === "HEAD" ? null : JSON.stringify(body, null, 2), {
        headers: {
          "content-type": 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
          link: `<${o}/.well-known/api-catalog>; rel="api-catalog"`,
          ...cached(300),
        },
      });
    },
  },
  {
    method: "GET", path: "/.well-known/mcp/server-card.json", auth: "public", tag: "Descoberta", summary: "Cartão do servidor MCP",
    handler: (c) => {
      const o = origin(c.url);
      return json(
        {
          name: "powerhouse-lab",
          serverInfo: { name: "powerhouse-lab", title: "Powerhouse Lab", version: LAB_VERSION },
          description: "Registro multitenant de pessoas, agentes, máquinas, objetos, apps e workflows, com execução de workflows. As capacidades de cada tenant são SKILLs.",
          transport: { type: "streamable-http", endpoint: `${o}/mcp` },
          capabilities: { tools: {}, resources: {} },
          authentication: {
            required: true,
            schemes: ["oauth2"],
            protected_resource_metadata: `${o}/.well-known/oauth-protected-resource/mcp`,
          },
          instructions: "Comece por lab_overview. Acesso só por convite (mini-ID).",
          documentation: `${o}${SKILL_PATH}`,
        },
        200,
        cached(300),
      );
    },
  },
  {
    method: "GET", path: "/.well-known/agent-skills/index.json", auth: "public", tag: "Descoberta", summary: "Índice de SKILLs públicas (Agent Skills Discovery 0.2.0)",
    handler: () =>
      json(
        {
          $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
          skills: [
            {
              name: "powerhouse-lab",
              type: "skill-md",
              description: "Como usar o Powerhouse Lab pelo MCP e pela API HTTP: entrar, descobrir, cadastrar, ler SKILLs e rodar workflows.",
              url: SKILL_PATH,
              digest: skillDigest,
            },
          ],
        },
        200,
        cached(300),
      ),
  },
  {
    method: "GET", path: SKILL_PATH, auth: "public", tag: "Descoberta", summary: "A SKILL pública do Lab",
    response: { description: "SKILL.md", contentType: "text/markdown" },
    handler: () => new Response(publicSkill, { headers: { "content-type": "text/markdown; charset=utf-8", ...cached(300) } }),
  },
  {
    method: "GET", path: "/.well-known/oauth-protected-resource/mcp", auth: "public", tag: "Descoberta", summary: "Metadados de recurso protegido do /mcp (RFC 9728)",
    handler: (c) => throughMcpGate(c.req, c.env, c.c.executionCtx),
  },
  {
    method: "GET", path: "/.well-known/oauth-protected-resource", auth: "public", tag: "Descoberta", summary: "Metadados de recurso protegido (RFC 9728)",
    // A API HTTP aceita os mesmos tokens do /mcp: aponta para os mesmos metadados.
    handler: (c) => {
      const u = new URL(c.env.MCP_RESOURCE_URL);
      return throughMcpGate(new Request(`${u.origin}/.well-known/oauth-protected-resource${u.pathname}`), c.env, c.c.executionCtx);
    },
  },
];
