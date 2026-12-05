// =====================================================================
// POWERHOUSE LAB · GATILHOS
// O que inicia ou retoma execuções: eventos (emit) e agenda (alarme do
// Durable Object para os workflows com trigger schedule).
// =====================================================================
import { type TenantCore, blank } from "../tenant/core";
import type { Execucoes } from "./execucoes";
import { HttpError, eventKey } from "../shared/util";

export class Gatilhos {
  constructor(private readonly c: TenantCore, private readonly execucoes: Execucoes) {}

  /** Registra o evento no log, inicia quem escuta e retoma quem espera. */
  async emit(type: string, payload: Record<string, unknown> = {}, actor = "api") {
    if (blank(type)) throw new HttpError(400, "type é obrigatório");
    const entityId = typeof payload?.entity_id === "string" ? payload.entity_id : null;
    this.c.log(type, entityId, payload, actor);

    // 1) workflows disparados por este evento (sem disparar a si mesmo)
    const origin = actor.startsWith("run:") ? this.c.one("SELECT workflow_id FROM runs WHERE id = ?", actor.slice(4))?.workflow_id : null;
    const started: unknown[] = [];
    const listeners = this.c.q(
      `SELECT w.entity_id FROM workflows w JOIN entities e ON e.id = w.entity_id
       WHERE w.trigger_type = 'event' AND w.event_type = ? AND w.enabled = 1 AND e.status = 'active'`,
      type,
    );
    for (const l of listeners) {
      if (l.entity_id === origin) continue;
      started.push(await this.execucoes.startRun(l.entity_id, { event: { type, payload } }, `event:${type}`));
    }

    // 2) execuções paradas em wait_for_event
    const key = eventKey(type);
    const waits = this.c.q("SELECT run_id FROM waits WHERE event_type = ?", key);
    for (const w of waits) {
      try {
        const instance = await this.c.env.AUTOMATION.get(w.run_id);
        await instance.sendEvent({ type: key, payload });
      } catch (err) {
        console.error("sendEvent falhou", w.run_id, err);
      }
      this.c.sql.exec("DELETE FROM waits WHERE run_id = ? AND event_type = ?", w.run_id, key);
      this.c.sql.exec("UPDATE runs SET status = 'running' WHERE id = ? AND status = 'waiting'", w.run_id);
    }
    return { type, started, delivered: waits.length };
  }

  /** Alarme do Durable Object: roda os workflows agendados que venceram. */
  async alarm() {
    const t = Date.now();
    const due = this.c.q(
      `SELECT w.entity_id, w.schedule_every_seconds FROM workflows w JOIN entities e ON e.id = w.entity_id
       WHERE w.trigger_type = 'schedule' AND w.enabled = 1 AND e.status = 'active' AND w.next_run_at <= ?`,
      t,
    );
    for (const w of due) {
      try {
        await this.execucoes.startRun(w.entity_id, {}, "schedule");
      } catch (err) {
        console.error("execução agendada falhou", w.entity_id, err);
      }
      this.c.sql.exec("UPDATE workflows SET next_run_at = ? WHERE entity_id = ?", t + Number(w.schedule_every_seconds) * 1000, w.entity_id);
    }
    await this.rearm();
  }

  /** Programa o alarme para o próximo workflow agendado (ou apaga, se não há nenhum). */
  async rearm() {
    const r = this.c.one(
      `SELECT min(w.next_run_at) AS n FROM workflows w JOIN entities e ON e.id = w.entity_id
       WHERE w.trigger_type = 'schedule' AND w.enabled = 1 AND e.status = 'active'`,
    );
    if (r?.n) await this.c.ctx.storage.setAlarm(Number(r.n));
    else await this.c.ctx.storage.deleteAlarm();
  }
}
