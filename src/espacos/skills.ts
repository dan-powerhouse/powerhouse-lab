// =====================================================================
// POWERHOUSE LAB · SKILLS
// Todo workflow é uma SKILL no padrão aberto Agent Skills: uma pasta com
// SKILL.md (nome, descrição, instruções para pessoas e agentes) e
// workflow.json (os passos que o motor roda). O MCP, os agentes do Agents
// SDK e o executor leem os mesmos arquivos. Leitura e escrita do SKILL.md
// usam o parser oficial do Agents SDK (agents/skills).
//
// Cada SKILL existe uma vez só e é lida na fonte na hora de usar.
// Bucket R2 SKILLS (powerhouse-lab-skills):
//   system/<nome>/             workflows de sistema (catálogo do Lab, compartilhados)
//   catalog/<nome>/            capacidades oferecidas (catálogo do Lab, compartilhadas)
//   tenants/<tenant>/<nome>/   workflows do tenant e dos seus usuários, num lugar só;
//                              quem vê e quem edita sai das marcas (metadata)
// =====================================================================
import { type Skill, formatSkill, parseSkill } from "agents/skills";
import { HttpError, sha256 } from "../shared/util";
import { type StepDefinition, TRIGGERS, VISIBILITIES, type Visibility, type WorkflowType, typeOf } from "./tipos";

export const SKILL_FILE = "SKILL.md";
export const WORKFLOW_FILE = "workflow.json";

export type Definition = { steps: StepDefinition[] };

/** O que o Lab lê do cabeçalho (metadata) de uma SKILL. */
export type SkillMeta = {
  title: string;
  visibility: Visibility;
  type: WorkflowType;
  trigger: (typeof TRIGGERS)[number];
  eventType: string | null;
  scheduleSeconds: number | null;
  /** Só no catálogo: entra sozinha em todo tenant novo. */
  isDefault: boolean;
  /** Quem criou (pessoa ou agente). Obrigatório em private. */
  owner: string | null;
  /** De onde veio: catalog/<nome>@<versão> ou promoted:<dono>. */
  origin: string | null;
};

export type SkillPackage = {
  skill: Skill;
  meta: SkillMeta;
  definition: Definition;
  markdown: string;
  workflow: string;
  /** Versão = hash do conteúdo dos dois arquivos. */
  version: string;
};

const NAME_RE = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,62}[a-z0-9]?$/;

export const skillPrefix = {
  system: (name: string) => `system/${name}/`,
  catalog: (name: string) => `catalog/${name}/`,
  tenant: (tenantId: string, name: string) => `tenants/${tenantId}/${name}/`,
};

const dirName = (prefix: string) => prefix.replace(/\/$/, "").split("/").pop()!;

export const versionOf = (markdown: string, workflow: string) => sha256(`${markdown}\n${workflow}`).slice(0, 16);

function readMeta(skill: Skill): SkillMeta {
  const m = skill.metadata;
  const visibility = m["lab-visibility"] as Visibility;
  const trigger = (m["lab-trigger"] ?? "manual") as SkillMeta["trigger"];
  if (!(VISIBILITIES as readonly string[]).includes(visibility))
    throw new HttpError(400, `SKILL ${skill.name}: metadata lab-visibility deve ser ${VISIBILITIES.join(", ")} (veio ${m["lab-visibility"] ?? "vazio"})`);
  if (visibility === "private" && !m["lab-owner"])
    throw new HttpError(400, `SKILL ${skill.name}: workflow private precisa de lab-owner`);
  if (!(TRIGGERS as readonly string[]).includes(trigger))
    throw new HttpError(400, `SKILL ${skill.name}: metadata lab-trigger deve ser manual, schedule ou event`);
  const every = m["lab-schedule-seconds"] ? Number(m["lab-schedule-seconds"]) : null;
  if (trigger === "schedule" && !(every && every >= 60))
    throw new HttpError(400, `SKILL ${skill.name}: trigger schedule precisa de lab-schedule-seconds >= 60`);
  if (trigger === "event" && !m["lab-event-type"])
    throw new HttpError(400, `SKILL ${skill.name}: trigger event precisa de lab-event-type`);
  return {
    title: m["lab-title"] || skill.name,
    visibility,
    type: typeOf(visibility),
    trigger,
    eventType: trigger === "event" ? m["lab-event-type"]! : null,
    scheduleSeconds: trigger === "schedule" ? every : null,
    isDefault: m["lab-default"] === "true",
    owner: m["lab-owner"] || null,
    origin: m["lab-origin"] || null,
  };
}

/**
 * Lê e confere um pacote SKILL. Recusa qualquer regra quebrada do padrão
 * (o parser aceita com aviso; aqui aviso também é erro) e passos inválidos.
 */
export function parsePackage(
  markdown: string,
  workflow: string,
  directory: string,
  validateSteps: (d: Definition) => void,
): SkillPackage {
  const parsed = parseSkill(markdown, { directory });
  if (!parsed.ok) throw new HttpError(400, `SKILL ${directory} inválida: ${parsed.error.message}`);
  if (parsed.warnings.length)
    throw new HttpError(400, `SKILL ${directory} fora do padrão Agent Skills: ${parsed.warnings.map((w) => w.message).join("; ")}`);
  let definition: Definition;
  try {
    definition = JSON.parse(workflow);
  } catch {
    throw new HttpError(400, `SKILL ${directory}: ${WORKFLOW_FILE} não é JSON válido`);
  }
  validateSteps(definition);
  return { skill: parsed.value, meta: readMeta(parsed.value), definition, markdown, workflow, version: versionOf(markdown, workflow) };
}

export type SkillInput = {
  name: string;
  title: string;
  description: string;
  visibility: Visibility;
  trigger: SkillMeta["trigger"];
  eventType?: string | null;
  scheduleSeconds?: number | null;
  owner?: string | null;
  origin?: string | null;
  isDefault?: boolean;
  /** Instruções em Markdown. Sem elas, o Lab escreve um resumo dos passos. */
  instructions?: string;
  definition: Definition;
};

/** Monta os dois arquivos de uma SKILL (o SKILL.md sai pelo formatador oficial). */
export function buildPackage(input: SkillInput): { markdown: string; workflow: string } {
  if (!NAME_RE.test(input.name)) throw new HttpError(400, `nome de SKILL inválido: ${input.name} (minúsculas, números e hífen)`);
  const metadata: Record<string, string> = { "lab-title": input.title, "lab-visibility": input.visibility, "lab-trigger": input.trigger };
  if (input.eventType) metadata["lab-event-type"] = input.eventType;
  if (input.scheduleSeconds) metadata["lab-schedule-seconds"] = String(input.scheduleSeconds);
  if (input.owner) metadata["lab-owner"] = input.owner;
  if (input.origin) metadata["lab-origin"] = input.origin;
  if (input.isDefault !== undefined) metadata["lab-default"] = String(input.isDefault);
  const body = input.instructions?.trim() || defaultInstructions(input);
  const skill: Skill = {
    name: input.name as Skill["name"],
    description: input.description.trim() || input.title,
    metadata,
    allowedTools: [],
    extraFields: {},
    body: `\n${body}\n`,
  };
  return { markdown: formatSkill(skill), workflow: `${JSON.stringify(input.definition, null, 2)}\n` };
}

function defaultInstructions(input: SkillInput) {
  const steps = input.definition.steps.map((s, i) => `${i + 1}. \`${s.id}\` (\`${s.do}\`)${s.if ? " — condicional" : ""}`);
  return [`# ${input.title}`, "", input.description.trim() || input.title, "", "## Passos", "", "Definidos em [workflow.json](workflow.json):", "", ...steps].join("\n");
}

// ------------------------------------------------------------ R2

export async function readPackage(
  bucket: R2Bucket,
  prefix: string,
  validateSteps: (d: Definition) => void,
): Promise<SkillPackage | null> {
  const [md, wf] = await Promise.all([bucket.get(prefix + SKILL_FILE), bucket.get(prefix + WORKFLOW_FILE)]);
  if (!md || !wf) return null;
  return parsePackage(await md.text(), await wf.text(), dirName(prefix), validateSteps);
}

export async function writePackage(bucket: R2Bucket, prefix: string, files: { markdown: string; workflow: string }) {
  const version = versionOf(files.markdown, files.workflow);
  await Promise.all([
    bucket.put(prefix + SKILL_FILE, files.markdown, { httpMetadata: { contentType: "text/markdown; charset=utf-8" }, customMetadata: { version } }),
    bucket.put(prefix + WORKFLOW_FILE, files.workflow, { httpMetadata: { contentType: "application/json" }, customMetadata: { version } }),
  ]);
  return version;
}

/** Os campos de uma SKILL lida, para regravar com alguma marca trocada. */
export function inputOf(pkg: SkillPackage): SkillInput {
  return {
    name: pkg.skill.name,
    title: pkg.meta.title,
    description: pkg.skill.description,
    visibility: pkg.meta.visibility,
    trigger: pkg.meta.trigger,
    eventType: pkg.meta.eventType,
    scheduleSeconds: pkg.meta.scheduleSeconds,
    owner: pkg.meta.owner,
    origin: pkg.meta.origin,
    instructions: pkg.skill.body,
    definition: pkg.definition,
  };
}
