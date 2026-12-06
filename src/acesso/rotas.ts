// =====================================================================
// POWERHOUSE LAB · TABELA DE ROTAS HTTP
// Cada rota declara método, caminho, quem pode chamar, o que recebe e o
// que faz. O roteador e o /openapi.json leem esta mesma tabela: rota nova
// só existe se estiver aqui, e aparece documentada sozinha.
// =====================================================================
import type { z } from "zod";
import { type Env, HttpError, type Tenant } from "../shared/util";
import type { Person } from "./auth";
import type { Role } from "./papeis";

/** Quem chama uma rota de tenant: papel no tenant, ator gravado no log e, se for pessoa, o id do mini-ID. */
export type Caller = { role: Role; actor: string; sub: string | null };

/**
 * Quem pode chamar:
 * - public: qualquer um, sem login;
 * - admin: secret ADMIN_TOKEN;
 * - tenant: token do tenant, ADMIN_TOKEN ou pessoa do mini-ID com papel no tenant;
 * - person: pessoa do mini-ID com algum acesso ao Lab.
 */
export type Auth = "public" | "admin" | "tenant" | "person";

export type Ctx = {
  req: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  query: Record<string, any>;
  /** Corpo já validado pelo esquema da rota (ou {} quando é opcional e veio vazio). */
  body: any;
  tenant?: Tenant;
  /** Rotas de tenant: quem chama e com qual papel. */
  caller?: Caller;
  /** Rotas de pessoa (/me): quem entrou pelo mini-ID. */
  person?: Person;
};

export type Route = {
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Caminho com parâmetros entre chaves: /t/{tenant}/entities/{id} */
  path: string;
  auth: Auth;
  /** Rotas de tenant que pedem papel de admin (escrita no registro, eventos, log). Membro recebe 403 FORBIDDEN. */
  need?: "admin";
  tag: string;
  summary: string;
  description?: string;
  body?: z.ZodType;
  /** Corpo pode faltar (vira {}). */
  optionalBody?: boolean;
  /** Corpo binário (upload): não é JSON e não é validado. */
  rawBody?: string;
  query?: z.ZodObject<any>;
  response?: { status?: number; description: string; contentType?: string; schema?: z.ZodType };
  handler: (c: Ctx) => Promise<Response> | Response;
};

const segments = (path: string) => path.split("/").filter(Boolean);

/** Procura a rota do pedido. Devolve a rota e os parâmetros, ou os métodos aceitos naquele caminho. */
export function match(routes: Route[], method: string, pathname: string) {
  const parts = segments(pathname).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  const allowed = new Set<string>();
  for (const r of routes) {
    const tpl = segments(r.path);
    if (tpl.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < tpl.length; i++) {
      const t = tpl[i]!;
      if (t.startsWith("{") && t.endsWith("}")) params[t.slice(1, -1)] = parts[i]!;
      else if (t !== parts[i]) { ok = false; break; }
    }
    if (!ok) continue;
    if (r.method === method || (method === "HEAD" && r.method === "GET")) return { route: r, params };
    allowed.add(r.method);
  }
  return { route: null, params: {}, allowed: [...allowed] };
}

/** Valida query e corpo com os esquemas da rota. Erro de validação = 400 com a lista do que falhou. */
export async function readInput(r: Route, req: Request, url: URL) {
  let query: Record<string, any> = Object.fromEntries(url.searchParams);
  if (r.query) {
    const q = r.query.safeParse(query);
    if (!q.success) throw new HttpError(400, `consulta inválida: ${issues(q.error)}`, "INVALID");
    query = q.data;
  }
  let body: any = undefined;
  if (r.body) {
    const text = await req.text();
    if (!text.trim()) {
      if (!r.optionalBody) throw new HttpError(400, "corpo JSON obrigatório", "INVALID");
      body = {};
    } else {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new HttpError(400, "corpo JSON inválido", "INVALID");
      }
      const b = r.body.safeParse(raw);
      if (!b.success) throw new HttpError(400, issues(b.error), "INVALID");
      body = b.data;
    }
  }
  return { query, body };
}

const issues = (e: z.ZodError) =>
  e.issues.map((i) => `${i.path.length ? i.path.join(".") : "corpo"}: ${i.message}`).join("; ");
