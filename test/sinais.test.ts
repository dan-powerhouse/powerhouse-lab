import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { call, member, newTenant } from "./helpers";

const HOOK = { authorization: `Bearer ${env.MINI_ID_HOOK_SECRET}`, "content-type": "application/json" };
const msg = (id: string, body: unknown) => ({ id, timestamp: new Date(), attempts: 1, body });

describe("sinais do mini-ID (lado simpático)", () => {
  it("POST /hooks/mini-id: só com o secret do mini-ID e com um aviso válido", async () => {
    const aviso = { type: "session.started", user_id: crypto.randomUUID(), session_id: crypto.randomUUID(), at: new Date().toISOString() };
    expect((await call("/hooks/mini-id", { method: "POST", body: JSON.stringify(aviso) })).status).toBe(401);
    expect((await call("/hooks/mini-id", { method: "POST", headers: { ...HOOK, authorization: "Bearer errado" }, body: JSON.stringify(aviso) })).status).toBe(401);
    expect((await call("/hooks/mini-id", { method: "POST", headers: HOOK, body: JSON.stringify({ ...aviso, type: "voar" }) })).status).toBe(400);
    expect((await call("/hooks/mini-id", { method: "POST", headers: HOOK, body: JSON.stringify({ ...aviso, email: "x@y.pt" }) })).status).toBe(400);
    const ok = await call("/hooks/mini-id", { method: "POST", headers: HOOK, body: JSON.stringify(aviso) });
    expect(ok.status).toBe(202);
    expect(await ok.json()).toEqual({ accepted: true });
  });

  it("o consumidor acorda cada tenant ativo onde a pessoa está, e só esses", async () => {
    const sub = crypto.randomUUID();
    const a = await newTenant("sa");
    const b = await newTenant("sb");
    const fora = await newTenant("sc");
    await member(sub, a.id, "member");
    await member(sub, b.id, "admin");
    await env.DB.prepare("UPDATE tenants SET status = 'suspended' WHERE id = ?").bind(b.id).run();
    await env.DB.prepare("INSERT INTO identities (user_id, email, name, last_seen_at) VALUES (?, 'p@x.pt', 'P', '2000-01-01T00:00:00Z')").bind(sub).run();

    const session = crypto.randomUUID();
    const batch = createMessageBatch<unknown>("powerhouse-lab-sinais", [
      msg("s1", { type: "session.refreshed", user_id: sub, session_id: session, at: "2026-12-07T10:00:00Z" }),
      msg("lixo", { type: "session.refreshed", user_id: "nao-e-uuid" }),
    ]);
    const ctx = createExecutionContext();
    await worker.queue(batch, env);
    expect((await getQueueResult(batch, ctx)).explicitAcks.sort()).toEqual(["lixo", "s1"]);

    const tipos = async (stub: any) => (await stub.events(50)).map((e: any) => e.type);
    expect(await tipos(a.stub)).toContain("session.refreshed");
    expect(await tipos(b.stub)).not.toContain("session.refreshed");
    expect(await tipos(fora.stub)).not.toContain("session.refreshed");
    const ev = (await a.stub.events(50)).find((e: any) => e.type === "session.refreshed");
    expect(ev.actor).toBe("mini-id");
    expect(JSON.parse(typeof ev.payload === "string" ? ev.payload : JSON.stringify(ev.payload))).toMatchObject({ user_id: sub, session_id: session });
    const seen = await env.DB.prepare("SELECT last_seen_at FROM identities WHERE user_id = ?").bind(sub).first<string>("last_seen_at");
    expect(seen! > "2026").toBe(true);
  });
});
