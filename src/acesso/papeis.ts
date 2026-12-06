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

/** Ver uma execução. De workflow privado: só o dono. Membro vê as que ele iniciou. */
export function seesRun(role: Role, me: string, run: RunView, w: WorkflowView | null) {
  if (role === "lab") return true;
  if (w?.visibility === "private") return w.owner_id === me;
  if (role === "admin") return true;
  return run.trigger === `mcp:${me}`;
}

/** Escrever no registro, emitir eventos, mudar visibilidade e convidar. */
export const isAdmin = (role: Role) => role !== "member";
