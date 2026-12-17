import type { FastifyInstance } from "fastify";
import type { Store } from "./engine/store.js";

/** The numbers behind the /real page, read from our own database, so the page never claims more than happened. */
export function registerRealRoutes(app: FastifyInstance, store: Store, established?: { events: number; guests: number; days: number; hosts: number }): void {
  app.get("/api/real", async () => {
    const byLabel = store.db.prepare("select label, state, count(*) as n from rsvps group by label, state").all() as unknown as { label: string; state: string; n: number }[];
    const labels: Record<string, { total: number; locked: number; released: number; claimed: number }> = {};
    for (const row of byLabel) {
      const l = (labels[row.label] ??= { total: 0, locked: 0, released: 0, claimed: 0 });
      l.total += row.n;
      if (row.state === "locked") l.locked += row.n;
      if (row.state.startsWith("released")) l.released += row.n;
      if (row.state.startsWith("claimed")) l.claimed += row.n;
    }
    const proofs = (store.db.prepare("select count(*) as n from proofs").get() as unknown as { n: number }).n;
    const days = (store.db.prepare("select count(*) as n from record_cells").get() as unknown as { n: number }).n;
    const hosts = (store.db.prepare("select count(*) as n from hosts").get() as unknown as { n: number }).n;
    return { network: "CKB testnet", bookings: labels, proofsPublished: proofs, recordDaysOnChain: days, hosts, ...(established ? { established } : {}) };
  });
}
