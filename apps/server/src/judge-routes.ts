import type { FastifyInstance } from "fastify";
import type { JudgePool } from "./judge-pool.js";
import { RateLimit } from "./limits.js";

/** Judge test wallets: how many are ready, and the one-time handover to a judge's browser. */
export function registerJudgeRoutes(app: FastifyInstance, pool: JudgePool, now: () => number = Date.now, perHour = 10): void {
  const limit = new RateLimit(perHour, 3600_000, now);

  app.get("/api/judge/status", async () => ({ ...pool.status(), network: "CKB testnet" }));

  app.post("/api/judge/take", async (req, reply) => {
    // The wallet's key is in this answer: never cached, never kept.
    void reply.header("cache-control", "no-store");
    if (!limit.hit(req.ip)) return reply.code(429).send({ error: "SLOW_DOWN", message: "Too many test wallets from this connection this hour. You can make your own wallet instead." });
    const bundle = await pool.take();
    if (!bundle) return reply.code(503).send({ error: "NONE_READY", message: "All the ready test wallets are in use. Try again in a minute, or make your own wallet." });
    return { ...bundle, network: "CKB testnet", note: "This test wallet was made by our server and is handed to your browser now. It is removed from our server in this request." };
  });
}
