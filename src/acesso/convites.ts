// =====================================================================
// POWERHOUSE LAB · CONVITES
// Pede ao mini-ID um convite por e-mail (POST <MINI_ID_URL>/api/invite,
// com o token do Lab). O mini-ID cria a conta e manda o e-mail; o Lab
// recebe o id da conta, que vira o id da pessoa no tenant.
// =====================================================================
import type { Env } from "../shared/util";

export type InviteResult = { user_id: string; status: "invited" | "already_has_account" };

/** Erro de convite com código do vocabulário do MCP. */
export class InviteError extends Error {
  constructor(public code: "INVITES_UNAVAILABLE" | "INVALID", detail: string) { super(detail); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function requestInvite(env: Env, email: string, invitedBy: string): Promise<InviteResult> {
  if (!env.LAB_INVITE_TOKEN || !env.MINI_ID_URL) throw new InviteError("INVITES_UNAVAILABLE", "LAB_INVITE_TOKEN não configurado no Worker");
  let res: Response;
  try {
    res = await fetch(new URL("/api/invite", env.MINI_ID_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${env.LAB_INVITE_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ email, invited_by: invitedBy }),
      redirect: "manual",
    });
  } catch {
    throw new InviteError("INVITES_UNAVAILABLE", "mini-ID fora do ar");
  }
  const body = (await res.json().catch(() => ({}))) as { user_id?: unknown; error?: unknown };
  const id = typeof body.user_id === "string" && UUID.test(body.user_id) ? body.user_id.toLowerCase() : null;
  if (res.status === 201 && id) return { user_id: id, status: "invited" };
  if (res.status === 409 && id) return { user_id: id, status: "already_has_account" };
  if (res.status === 400) throw new InviteError("INVALID", "e-mail inválido");
  throw new InviteError("INVITES_UNAVAILABLE", `mini-ID respondeu ${res.status}${typeof body.error === "string" ? ` (${body.error})` : ""}`);
}
