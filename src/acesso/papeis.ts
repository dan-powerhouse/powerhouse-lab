// =====================================================================
// POWERHOUSE LAB · PAPÉIS
// Quem vê e faz o quê dentro de um tenant. Fonte: `lab_admins` e
// `memberships` no D1 (lidos em ./auth.ts). As regras ficam só aqui.
// =====================================================================

/** Papel de quem chama dentro de um tenant. `lab` = admin do Lab. */
export type Role = "lab" | "admin" | "member";

type WorkflowView = { visibility: string; owner_id?: string | null };
type RunView = { trigger?: string | null };

/** Ver o workflow (lista e SKILL). Sistema: só o admin do Lab. Admin do tenant vê também os modelos privados. */
export function seesWorkflow(role: Role, me: string, w: WorkflowView) {
  if (role === "lab") return true;
  if (w.visibility === "lab") return false;
  if (role === "admin") return true;
  return w.visibility === "members" || (w.visibility === "private" && w.owner_id === me);
}

/**
 * Rodar o workflow. Admin do tenant roda os de sistema (cadastro e saída de
 * entidades) e os do tenant; workflow privado só o dono roda.
 */
export function runsWorkflow(role: Role, me: string, w: WorkflowView) {
  if (role === "lab") return true;
  if (w.visibility === "private") return w.owner_id === me;
  if (role === "admin") return true;
  return w.visibility === "members";
}

/** Quem iniciou uma execução, pelo MCP ou pelo HTTP com login (o `trigger` guarda o ator). */
const startedBy = (run: RunView, me: string) => run.trigger === `mcp:${me}` || run.trigger === `http:${me}`;

/** Ver uma execução. De workflow privado: só o dono. Membro vê as que ele iniciou. */
export function seesRun(role: Role, me: string, run: RunView, w: WorkflowView | null) {
  if (role === "lab") return true;
  if (w?.visibility === "private") return w.owner_id === me;
  if (role === "admin") return true;
  return startedBy(run, me);
}

/** Escrever no registro, emitir eventos, mudar visibilidade, convidar e ler o log. */
export const isAdmin = (role: Role) => role !== "member";

/**
 * Salvar um workflow: membro só salva o próprio workflow privado (e não mexe no de outros).
 * Devolve o motivo da recusa, ou null quando pode.
 */
export function workflowSaveDenied(
  role: Role, me: string, w: { visibility?: string; owner_id?: string | null }, existing: WorkflowView | null,
): string | null {
  if (isAdmin(role)) return null;
  if ((w.visibility ?? "private") !== "private") return "membro só salva workflows private";
  if (w.owner_id && w.owner_id !== me) return "membro só salva workflows dele mesmo";
  if (existing && !(existing.visibility === "private" && existing.owner_id === me)) return "esse workflow não é seu";
  return null;
}

/** O que o papel permite, para quem monta uma tela ou um agente decidir o que oferecer. */
export function permissions(role: Role) {
  const admin = isAdmin(role);
  return {
    read_registry: true,
    write_registry: admin,
    register: admin,
    emit_events: admin,
    save_workflow: admin ? ["private", "members", "admins"] : ["private"],
    set_visibility: admin,
    invite: admin,
    read_log: admin,
    see_system_workflows: role === "lab",
  };
}
