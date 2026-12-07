// =====================================================================
// POWERHOUSE LAB · CATÁLOGO DE SKILLS
// As SKILLs de sistema e as capacidades oferecidas são escritas no
// repositório (skills/system, skills/catalog) e entram no bundle do Worker
// (catalogo.gen.ts). Cada deploy traz o catálogo junto com o código que o
// usa: nada para sincronizar. O R2 guarda só as SKILLs dos tenants.
// =====================================================================
import { type SkillSource, manifest } from "agents/skills";
import { CATALOG } from "./catalogo.gen";
import { type SkillPackage, parsePackage, skillPrefix } from "./skills";
import { validateDefinition } from "./validacao";

type Space = "system" | "catalog";

let packages: Map<string, SkillPackage> | null = null;

/** O catálogo do Lab, por chave (system/<nome>/ ou catalog/<nome>/). */
function all(): Map<string, SkillPackage> {
  if (!packages) {
    packages = new Map();
    for (const b of CATALOG) {
      const workflow = `${JSON.stringify(b.definition, null, 2)}\n`;
      packages.set(skillPrefix[b.space](b.name), parsePackage(b.markdown, workflow, b.name, validateDefinition));
    }
  }
  return packages;
}

/** A chave é do catálogo do Lab (e não de um tenant)? */
export const isCatalogKey = (key: string) => key.startsWith("system/") || key.startsWith("catalog/");

/** Uma SKILL do catálogo pela chave; null se não existe. */
export const catalogPackage = (key: string): SkillPackage | null => all().get(key) ?? null;

/** As SKILLs de um espaço do catálogo, em ordem de nome. */
export const catalogPackages = (space: Space): SkillPackage[] =>
  [...all()].filter(([k]) => k.startsWith(`${space}/`)).sort(([a], [b]) => a.localeCompare(b)).map(([, p]) => p);

/** O catálogo como fonte de SKILLs do Agents SDK (manifest): agentes leem as mesmas SKILLs que o motor roda. */
export const catalogSkillSource = (space: Space): SkillSource =>
  manifest({
    id: `powerhouse-lab/${space}`,
    skills: catalogPackages(space).map((p) => ({
      name: p.skill.name as string,
      description: p.skill.description,
      body: p.skill.body,
      metadata: p.skill.metadata,
      resources: [{ path: "workflow.json", content: p.workflow }],
    })),
  });
