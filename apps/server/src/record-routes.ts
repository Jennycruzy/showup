import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Recorder } from "./record.js";
import { dayBounds, dayOf } from "./record.js";
import type { Store } from "./engine/store.js";

export const EXPLORER = "https://pudge.explorer.nervos.org/transaction";

/** A host's public record: the rows of each day and the CKB cell that holds their hash. */
export function registerRecordRoutes(app: FastifyInstance, store: Store, recorder: Recorder, options: { adminKey: string; now?: () => number }): void {
  const now = options.now ?? Date.now;
  const known = (host: string) => !!store.host(host);

  app.get("/api/hosts/:host/record", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!known(host)) return reply.code(404).send({ error: "BAD_REQUEST", message: "There is no host with that name." });
    return {
      host,
      days: recorder.days(host).map((d) => ({ day: d.day, root: d.root, counts: d.counts, rows: d.rows, tx: d.txHash, index: d.index, explorer: `${EXPLORER}/${d.txHash}` })),
      network: "CKB testnet",
    };
  });

  /** The rows of one day, exactly as they were hashed, with the cell that holds the hash. Anyone can re-hash them. */
  app.get("/h/:host/record/:file", async (req, reply) => {
    const { host, file } = req.params as { host: string; file: string };
    const day = file.replace(/\.json$/, "");
    if (!known(host) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return reply.code(404).send({ error: "BAD_REQUEST", message: "There is no such record." });
    const record = recorder.record(host, day);
    const cell = recorder.published(host, day);
    return { ...record, cell: cell ? { tx: cell.txHash, index: cell.index, root: cell.root, explorer: `${EXPLORER}/${cell.txHash}` } : null, network: "CKB testnet" };
  });

  /** Writes a day's cell now instead of waiting for the daily run. For the people who run this server. */
  app.post("/api/admin/record/publish", async (req, reply) => {
    if (req.headers["x-admin-key"] !== options.adminKey) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That is not allowed." });
    const body = z.object({ host: z.string().min(1), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(dayOf(now())) }).safeParse(req.body);
    if (!body.success || !known(body.data.host)) return reply.code(400).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    dayBounds(body.data.day);
    try {
      const done = await recorder.publishDay(body.data.host, body.data.day);
      return done ? { ...done, explorer: `${EXPLORER}/${done.txHash}` } : { message: "Nothing happened on that day." };
    } catch (error) {
      return reply.code(502).send({ error: "NODE_DOWN", message: `The record could not be written: ${String(error).slice(0, 160)}` });
    }
  });
}
