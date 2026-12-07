// =====================================================================
// POWERHOUSE LAB · SINAIS DO MINI-ID (lado simpático)
// O mini-ID (Supabase, sempre ligado) avisa o Lab quando algo acontece com
// uma identidade: conta criada, mudada ou apagada; sessão aberta, renovada
// (troca de token) ou encerrada. O aviso vem de um gatilho no banco do
// mini-ID (pg_net), só com ids e o tipo; nada de e-mail.
//
//   POST /hooks/mini-id  →  Queue powerhouse-lab-sinais  →  evento em cada
//   tenant onde a pessoa está (TenantDO.emit), que pode disparar workflows.
//
// O lado parassimpático (agenda) são os alarmes de cada TenantDO.
// =====================================================================
import { z } from "zod";
import { type Env, HttpError, json, sha256, tenantStub } from "../shared/util";
import type { LabRoute, Mw } from "./endpoint";
import { bearer } from "./http";

export const SIGNAL_TYPES = [
  "identity.created", "identity.updated", "identity.deleted",
  "session.started", "session.refreshed", "session.ended",
] as const;

export const Signal = z.object({
  type: z.enum(SIGNAL_TYPES),
  user_id: z.uuid(),
  session_id: z.uuid().nullish(),
  client_id: z.uuid().nullish(),
  banned: z.boolean().optional(),
  at: z.string().min(1).max(64),
}).strict().meta({ id: "MiniIdSignal" });
export type Signal = z.infer<typeof Signal>;

/** Só o mini-ID chama: Bearer com o secret MINI_ID_HOOK_SECRET (o mesmo guardado no Vault do Supabase). */
export const hookAuth: Mw = (c, next) => {
  const secret = c.env.MINI_ID_HOOK_SECRET;
  const token = bearer(c.req.raw);
  if (!secret || !token || sha256(token) !== sha256(secret)) throw new HttpError(401, "aviso do mini-ID sem o secret certo", "UNAUTHENTICATED");
  return next();
};

export const hookRoutes: LabRoute[] = [
  {
    method: "POST", path: "/hooks/mini-id", auth: "hook", tag: "Sinais", summary: "Aviso de identidade vindo do mini-ID",
    description: `Gatilho do banco do mini-ID (pg_net). Tipos: ${SIGNAL_TYPES.join(", ")}. O aviso entra na Queue powerhouse-lab-sinais e vira evento em cada tenant onde a pessoa está.`,
    body: Signal,
    response: { status: 202, description: "aceito na fila" },
    handler: async (c) => {
      await c.env.SINAIS.send(c.body as Signal, { contentType: "json" });
      return json({ accepted: true }, 202);
    },
  },
];

/** Consumidor da Queue powerhouse-lab-sinais: um evento em cada tenant ativo onde a pessoa tem lugar. */
export async function consumeSignals(batch: MessageBatch<unknown>, env: Env) {
  for (const msg of batch.messages) {
    const parsed = Signal.safeParse(msg.body);
    if (!parsed.success) {
      console.error(JSON.stringify({ sinal: msg.id, status: "invalid" }));
      msg.ack();
      continue;
    }
    const s = parsed.data;
    try {
      if (s.type.startsWith("session.")) {
        await env.DB.prepare("UPDATE identities SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ?").bind(s.user_id).run();
      }
      const { results } = await env.DB.prepare(
        `SELECT t.id FROM memberships m JOIN tenants t ON t.id = m.tenant_id
         WHERE m.user_id = ? AND m.revoked_at IS NULL AND t.status = 'active'`,
      ).bind(s.user_id).all<{ id: string }>();
      const payload = { user_id: s.user_id, session_id: s.session_id ?? null, client_id: s.client_id ?? null, at: s.at, ...(s.banned === undefined ? {} : { banned: s.banned }) };
      for (const t of results) await tenantStub(env, t.id).emit(s.type, payload, "mini-id");
      msg.ack();
    } catch (err) {
      console.error(JSON.stringify({ sinal: msg.id, type: s.type, status: "retry", attempts: msg.attempts, error: err instanceof Error ? err.message : String(err) }));
      msg.retry();
    }
  }
}
