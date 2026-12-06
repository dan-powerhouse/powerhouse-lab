// Gera src/espacos/catalogo.gen.ts com as SKILLs de skills/system e skills/catalog.
// Também deixa cada workflow.json no formato que vai para o R2.
// Rodar depois de criar, mudar, renomear ou apagar uma SKILL do catálogo: npm run build:skills
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const lines = [
  "// Gerado a partir de skills/ por: npm run build:skills (não editar à mão).",
  "// O catálogo do Lab: SKILLs de sistema e capacidades que vão para o R2 no deploy.",
  "",
];
const entries = [];
for (const space of ["system", "catalog"]) {
  for (const name of readdirSync(join(root, space)).sort()) {
    const id = `${space}_${name}`.replaceAll("-", "_");
    // workflow.json no formato exato que vai para o R2 (2 espaços, quebra de linha no fim).
    const wfPath = join(root, space, name, "workflow.json");
    writeFileSync(wfPath, `${JSON.stringify(JSON.parse(readFileSync(wfPath, "utf8")), null, 2)}\n`);
    lines.push(`import ${id}_md from "../../skills/${space}/${name}/SKILL.md";`);
    lines.push(`import ${id}_wf from "../../skills/${space}/${name}/workflow.json";`);
    entries.push(`  { space: "${space}", name: "${name}", markdown: ${id}_md, definition: ${id}_wf },`);
  }
}
lines.push(
  "",
  'export type BundledSkill = { space: "system" | "catalog"; name: string; markdown: string; definition: unknown };',
  "",
  "export const CATALOG: readonly BundledSkill[] = [",
  ...entries,
  "];",
  "",
);
writeFileSync(join(root, "..", "src", "espacos", "catalogo.gen.ts"), lines.join("\n"));
console.log(`catálogo: ${entries.length} SKILLs`);
