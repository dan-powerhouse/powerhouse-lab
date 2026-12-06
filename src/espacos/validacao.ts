// Regras de uma definição de workflow (workflow.json): passos e schema da entrada.
import { z } from "zod";
import { ACTIONS } from "../executor/passos";
import { HttpError } from "../shared/util";
import type { Definition, InputSchema } from "./tipos";

export function validateDefinition(def: Definition) {
  if (!def || !Array.isArray(def.steps) || def.steps.length === 0)
    throw new HttpError(400, "definition.steps precisa ser uma lista com pelo menos 1 passo");
  const seen = new Set<string>();
  for (const s of def.steps) {
    if (!s?.id || !/^[A-Za-z0-9_-]{1,64}$/.test(s.id)) throw new HttpError(400, `passo com id inválido: ${s?.id}`);
    if (seen.has(s.id)) throw new HttpError(400, `id de passo repetido: ${s.id}`);
    if (!(ACTIONS as readonly string[]).includes(s.do))
      throw new HttpError(400, `ação desconhecida no passo ${s.id}: ${s.do} (use ${ACTIONS.join(", ")})`);
    seen.add(s.id);
  }
  if (def.input !== undefined) inputValidator(def.input);
}

const validators = new WeakMap<object, z.ZodType>();

/** O schema `input` precisa ser um JSON Schema de objeto que o Lab sabe conferir. */
function inputValidator(schema: InputSchema): z.ZodType {
  const cached = validators.get(schema);
  if (cached) return cached;
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || schema.type !== "object")
    throw new HttpError(400, "input precisa ser um JSON Schema com type: object");
  let v: z.ZodType;
  try {
    v = z.fromJSONSchema(schema as any);
  } catch (err) {
    throw new HttpError(400, `input não é um JSON Schema que o Lab entende: ${err instanceof Error ? err.message : err}`);
  }
  validators.set(schema, v);
  return v;
}

/** Confere a entrada de uma execução contra o schema `input`. Sem schema, aceita qualquer objeto. */
export function checkInput(def: Definition, input: unknown, workflow: string) {
  if (!def.input) return;
  const r = inputValidator(def.input).safeParse(input ?? {});
  if (!r.success) {
    const what = r.error.issues.map((i) => `${i.path.length ? i.path.join(".") : "entrada"}: ${i.message}`).join("; ");
    throw new HttpError(400, `entrada inválida para ${workflow}: ${what}`);
  }
}
