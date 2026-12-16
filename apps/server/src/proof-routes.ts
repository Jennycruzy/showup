import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { RateLimit } from "./limits.js";
import { MAX_PROOF, summarize, type ProofRunner } from "./proof-run.js";

/** The stress proof over the web: start a run, watch its table fill, read the history of past runs. */
export function registerProofRunRoutes(app: FastifyInstance, runner: ProofRunner, options: { walletsReady: () => number; walletsWanted: number; now?: () => number; perHour?: number; adminKey?: string }): void {
  const limit = new RateLimit(options.perHour ?? 6, 3600_000, options.now);

  const view = (id: string) => {
    const run = runner.get(id);
    return run ? { ...run, summary: summarize(run) } : undefined;
  };

  app.get("/api/proof/status", async () => ({ ready: options.walletsReady(), wanted: options.walletsWanted, busy: runner.busy(), max: MAX_PROOF, network: "CKB testnet" }));

  app.post("/api/proof/run", async (req, reply) => {
    const body = z.object({ n: z.number().int() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "BAD_REQUEST", message: `Choose a number between 1 and ${MAX_PROOF}.` });
    if (runner.busy()) return reply.code(409).send({ error: "BUSY", message: "A run is going. Watch it below; it takes a few minutes." });
    if (!limit.hit(req.ip)) return reply.code(429).send({ error: "SLOW_DOWN", message: "Too many runs from this connection this hour." });
    try {
      const run = runner.start(body.data.n);
      return { id: run.id };
    } catch (error) {
      limit.release(req.ip);
      return reply.code(409).send({ error: "NOT_READY", message: error instanceof Error ? error.message : "The proof could not start." });
    }
  });

  /** A bigger scripted run of ours (labelled OURS), started by the people who run this server. */
  app.post("/api/admin/proof/run", async (req, reply) => {
    if (!options.adminKey || req.headers["x-admin-key"] !== options.adminKey) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That is not allowed." });
    const body = z.object({ n: z.number().int(), deposit: z.number().int().optional() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "BAD_REQUEST", message: "Choose a number of deposits." });
    try {
      return { id: runner.start(body.data.n, { admin: true, deposit: body.data.deposit }).id };
    } catch (error) {
      return reply.code(409).send({ error: "NOT_READY", message: error instanceof Error ? error.message : "The proof could not start." });
    }
  });

  app.get("/api/proof/runs", async () => ({ runs: runner.list().map((r) => ({ id: r.id, n: r.n, stage: r.stage, startedAt: r.startedAt, finishedAt: r.finishedAt, summary: summarize(r) })) }));

  app.get("/api/proof/runs/:id", async (req, reply) => {
    const v = view((req.params as { id: string }).id);
    return v ?? reply.code(404).send({ error: "BAD_REQUEST", message: "There is no such run." });
  });
}
