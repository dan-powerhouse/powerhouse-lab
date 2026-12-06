// Regras de uma definição de workflow (os passos de workflow.json).
import { ACTIONS } from "../executor/passos";
import { HttpError } from "../shared/util";
import type { WorkflowInput } from "./tipos";

export function validateDefinition(def: WorkflowInput["definition"]) {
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
}
