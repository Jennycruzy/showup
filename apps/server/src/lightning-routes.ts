import { existsSync, readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";

/** GET /api/lightning-lane: the recorded runs of the Lightning test lane (evidence/lightning-lane.json), for the /lightning page. */
export function registerLightningRoutes(app: FastifyInstance, file: string): void {
  const runs = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : null;
  app.get("/api/lightning-lane", async (_req, reply) => (runs ? runs : reply.code(404).send({ error: "NOT_FOUND", message: "No Lightning lane run is recorded here." })));
}
