// =====================================================================
// POWERHOUSE LAB · CATÁLOGO DE SKILLS
// As SKILLs de sistema e as capacidades oferecidas são escritas no
// repositório (skills/system, skills/catalog) e publicadas no R2 no deploy:
// a primeira chamada de cada isolate deixa system/ e catalog/ iguais ao
// repositório (grava o que mudou, apaga o que saiu). Em uso, o Lab lê o
// catálogo só do R2. Tenants nunca escrevem em system/ nem em catalog/.
// =====================================================================
import type { Env } from "../shared/util";
import { CATALOG } from "./catalogo.gen";
import { type SkillPackage, parsePackage, readPackage, skillPrefix, writePackage } from "./skills";
import { validateDefinition } from "./validacao";

const SPACES = ["system", "catalog"] as const;
type Space = (typeof SPACES)[number];

let packages: Map<string, SkillPackage> | null = null;

/** O catálogo como está no repositório (só para publicar e para os testes). */
export function catalog(): Map<string, SkillPackage> {
  if (!packages) {
    packages = new Map();
    for (const b of CATALOG) {
      const workflow = `${JSON.stringify(b.definition, null, 2)}\n`;
      packages.set(`${b.space}/${b.name}`, parsePackage(b.markdown, workflow, b.name, validateDefinition));
    }
  }
  return packages;
}

/** O catálogo publicado no R2 (a fonte em uso). */
export async function catalogFromR2(env: Env, space: Space): Promise<SkillPackage[]> {
  const names = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await env.SKILLS.list({ prefix: `${space}/`, delimiter: "/", cursor });
    for (const p of page.delimitedPrefixes) names.add(p.slice(space.length + 1, -1));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const out: SkillPackage[] = [];
  for (const n of [...names].sort()) {
    const pkg = await readPackage(env.SKILLS, space === "system" ? skillPrefix.system(n) : skillPrefix.catalog(n), validateDefinition);
    if (pkg) out.push(pkg);
  }
  return out;
}

let synced: Promise<void> | null = null;

/** Deixa system/ e catalog/ no R2 iguais ao repositório (uma vez por isolate). */
export function ensureCatalog(env: Env): Promise<void> {
  synced ??= syncCatalog(env).catch((err) => {
    synced = null;
    throw err;
  });
  return synced;
}

/** Sincroniza agora (o deploy usa ensureCatalog; isto é para testes e manutenção). */
export async function syncCatalog(env: Env) {
  const wanted = new Set<string>();
  for (const [key, pkg] of catalog()) {
    const [space, name] = key.split("/") as [Space, string];
    const prefix = space === "system" ? skillPrefix.system(name) : skillPrefix.catalog(name);
    wanted.add(prefix);
    const head = await env.SKILLS.head(`${prefix}SKILL.md`);
    if (head?.customMetadata?.version !== pkg.version) await writePackage(env.SKILLS, prefix, pkg);
  }
  for (const space of SPACES) {
    let cursor: string | undefined;
    do {
      const page = await env.SKILLS.list({ prefix: `${space}/`, cursor });
      const stale = page.objects.map((o) => o.key).filter((k) => !wanted.has(k.slice(0, k.indexOf("/", space.length + 1) + 1)));
      if (stale.length) await env.SKILLS.delete(stale);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
}
