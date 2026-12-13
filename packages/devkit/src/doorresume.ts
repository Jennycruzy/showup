// Picks up the door timing check after the lock step stopped early: restores the saved guests and checks in every deposit that is locked.
//   EVENT=door-xxxx PEOPLE_DIR=... HOST_ID=... ADMIN_KEY=... NETWORK=testnet tsx src/doorresume.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "fiber-lsp-sdk";
import { finishRefund } from "@showup/wallet";
import { Person } from "@showup/wallet/node";
import { network } from "./lib.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const eventId = process.env.EVENT ?? "";
const dir = process.env.PEOPLE_DIR ?? "";
if (!eventId || !dir) throw new Error("set EVENT and PEOPLE_DIR");
const net = await network();
const env = { net: { label: net.name, fiberLsp: net.fiberLsp, funding: net.funding }, lspRpcUrl: net.lspRpcUrl, operatorToken: net.operatorToken, dir, password: "check-wallet", fund: async () => {} };
const api = async (path: string, body?: unknown) => (await (await fetch(`${base}${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as Record<string, any>;

const names = ["door-1", "door-2", "door-3", "door-4"];
const guests = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await Person.restore(env, n)] as const)));
const list = (await api(`/api/events/${eventId}`)) as Record<string, any>;
console.log("event", list.title, "spots left", list.spotsLeft);
// The rsvps of this event, read from the server's own admin-free view: they are in the saved file written by the lock step? Not saved, so the caller passes them.
const rsvps = JSON.parse(process.env.RSVPS ?? "[]") as { id: string; guest: string; hash: Hex }[];
const rows: Record<string, unknown>[] = [];
for (const r of rsvps) {
  const pass = (await api(`/api/ours/events/${eventId}/door`)) as { event: string; t: number; sig: string };
  const t0 = Date.now();
  const answer = await api(`/api/rsvps/${r.id}/checkin`, { pass });
  const answered = Date.now() - t0;
  const back = finishRefund(guests[r.guest]!.client, r.hash, { timeoutMs: 120_000, intervalMs: 150 }).then(() => Date.now() - t0);
  let finalMs = -1;
  for (let k = 0; k < 400; k++) {
    if ((await api(`/api/rsvps/${r.id}`)).state === "released_checkin") {
      finalMs = Date.now() - t0;
      break;
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const row = { guest: r.guest, answered_ms: answered, decision: answer.decision, released_state_ms: finalMs, total_ms: await back };
  rows.push(row);
  console.log(JSON.stringify(row));
}
const out = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "door-testnet.json"), JSON.stringify(rows, null, 2));
process.exit(0);
