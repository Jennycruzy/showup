import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { JudgePool, type PoolWallet } from "./judge-pool.js";
import { registerJudgeRoutes } from "./judge-routes.js";

async function setup(ready: number, perHour = 10) {
  const forgotten: string[] = [];
  const pool = new JudgePool({
    size: ready,
    make: async (name) => ({ name, handover: async (pw) => ({ key: `0xkey-${name}`, tenantId: `t-${name}`, channelId: "0xc", token: "tok", backup: `b-${pw}` }), forget: async () => void forgotten.push(name) }) as PoolWallet,
  });
  pool.refill();
  await new Promise((r) => setTimeout(r, 30));
  const app = Fastify();
  registerJudgeRoutes(app, pool, () => 1_000_000, perHour);
  return { app, pool, forgotten };
}

describe("judge wallets over the web", () => {
  it("says how many are ready", async () => {
    const s = await setup(2);
    expect((await s.app.inject({ url: "/api/judge/status" })).json()).toMatchObject({ ready: 2, target: 2, network: "CKB testnet" });
  });

  it("hands one over, never cached, and forgets it", async () => {
    const s = await setup(2);
    const res = await s.app.inject({ method: "POST", url: "/api/judge/take" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toMatchObject({ key: expect.stringContaining("0xkey-"), tenantId: expect.any(String), password: expect.any(String) });
    expect(s.forgotten).toHaveLength(1);
  });

  it("says plainly when none is ready", async () => {
    const s = await setup(0);
    const res = await s.app.inject({ method: "POST", url: "/api/judge/take" });
    expect(res.statusCode).toBe(503);
    expect(res.json().message).toMatch(/in use/);
  });

  it("limits one connection", async () => {
    const s = await setup(5, 2);
    expect((await s.app.inject({ method: "POST", url: "/api/judge/take" })).statusCode).toBe(200);
    expect((await s.app.inject({ method: "POST", url: "/api/judge/take" })).statusCode).toBe(200);
    expect((await s.app.inject({ method: "POST", url: "/api/judge/take" })).statusCode).toBe(429);
  });
});
