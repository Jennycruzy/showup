// Check in at the door on the test network, a few guests one after another: how long until the money is back?
//   HOST_ID=ours-xxxx BASE_URL=... ADMIN_KEY=... NETWORK=testnet tsx src/door.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, finishRefund } from "@showup/wallet";
import { network, sleep, withPeopleList } from "./lib.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const hostId = process.env.HOST_ID ?? "";
if (!admin || !hostId) throw new Error("set ADMIN_KEY and HOST_ID");
const net = await network();
const api = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return (await res.json()) as Record<string, any>;
};
const rows: Record<string, unknown>[] = [];

await withPeopleList(net, ["door-1", "door-2", "door-3"], async (guests) => {
  const start = Date.now() + 6 * 60_000;
  const eventId = `door-${Date.now().toString(36)}`;
  const made = await api(`/api/admin/ours/hosts/${hostId}/events`, { id: eventId, title: "Door timing", start, spots: 10, deposit: 10, graceMin: 5, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 6, label: "OURS" }, { "x-admin-key": admin });
  if (made.error) throw new Error(String(made.message));
  const rsvps: string[] = [];
  const hashes: string[] = [];
  for (const g of guests) {
    const r = await api(`/api/events/${eventId}/rsvp`, { guestRef: g.name, label: "OURS" });
    rsvps.push(r.id);
    hashes.push(r.hash);
    let prep = await api(`/api/rsvps/${r.id}/prepare`, {});
    for (let i = 0; i < 100 && !prep.invoice && !prep.error; i++) {
      await sleep(3000);
      prep = await api(`/api/rsvps/${r.id}/prepare`, {});
    }
    await g.client.payInvoice({ channelId: g.channelId, invoice: prep.invoice, maxFee: CKB });
    for (let i = 0; i < 60 && (await api(`/api/rsvps/${r.id}/paid`, {})).state !== "locked"; i++) await sleep(1500);
  }
  console.log("all locked; waiting for the start");
  await sleep(Math.max(0, start - Date.now() + 3000));
  for (let i = 0; i < guests.length; i++) {
    const pass = (await api(`/api/ours/events/${eventId}/door`)) as { event: string; t: number; sig: string };
    const t0 = Date.now();
    const answer = await api(`/api/rsvps/${rsvps[i]}/checkin`, { pass });
    const answered = Date.now() - t0;
    // The guest's wallet starts at once: the signed notice is in the answer, so it does not wait for the state to change.
    const t1 = Date.now();
    const back = finishRefund(guests[i]!.client, hashes[i] as Hex, { timeoutMs: 120_000, intervalMs: 150 }).then(() => Date.now() - t0);
    let finalMs = -1;
    for (let k = 0; k < 400; k++) {
      const v = await api(`/api/rsvps/${rsvps[i]}`);
      if (v.state === "released_checkin") {
        finalMs = Date.now() - t0;
        break;
      }
      await sleep(50);
    }
    const totalMs = await back;
    const view = await api(`/api/rsvps/${rsvps[i]}`);
    const row = { guest: guests[i]!.name, answered_ms: answered, decision: answer.decision, released_state_ms: finalMs, guest_wallet_ms: Date.now() - t1, total_ms: totalMs, steps: view.history?.at(-1)?.steps };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "door-testnet.json"), JSON.stringify(rows, null, 2));
process.exit(0);
