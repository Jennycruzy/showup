// One host, several guests, deposits held at the same time: settle some, cancel others.
//   GUESTS=3 tsx src/many.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, releaseHeld, until, withPeopleList, type Person } from "./lib.js";

const GUESTS = Number(process.env.GUESTS ?? 3);
const net = await network();
const names = [...Array.from({ length: GUESTS }, (_, i) => `guest${i + 1}`), "host"];
const log: Record<string, unknown>[] = [];
const t0 = Date.now();
const note = (event: string, extra: Record<string, unknown> = {}) => {
  const row = { at_ms: Date.now() - t0, event, ...extra };
  log.push(row);
  console.log(JSON.stringify(row));
};

await withPeopleList(net, names, async (people) => {
  const host = people.at(-1)!;
  const guests = people.slice(0, -1);
  note("ready", { guests: guests.length });

  // The host makes one invoice per guest, one after the other, while earlier ones are still unpaid.
  const holds = [] as { hash: Hex; secret: Hex; guest: Person; invoice: string }[];
  for (const guest of guests) {
    const secret = randomKey();
    const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
    const made = await host.client.createInvoice({ channelId: host.channelId, amount: 20n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
    holds.push({ hash, secret, guest, invoice: made.invoice });
  }
  note("host has one open invoice per guest", { open: holds.length });

  // All guests pay at the same moment.
  const paid = Date.now();
  await Promise.all(holds.map((h) => h.guest.client.payInvoice({ channelId: h.guest.channelId, invoice: h.invoice, maxFee: CKB })));
  await until("every deposit held", async () => {
    const states = await Promise.all(holds.map((h) => host.client.getPayment({ paymentHash: h.hash, direction: "incoming" })));
    return states.every((s) => s?.status === "Received");
  }, 120_000, 300);
  note("all deposits held at once", { ms_since_pay: Date.now() - paid });

  // First is paid to the host, the rest are given back.
  const [first, ...rest] = holds;
  const s = Date.now();
  await host.client.settleInvoice({ paymentHash: first!.hash, preimage: first!.secret });
  await until("first paid", async () => (await host.client.getPayment({ paymentHash: first!.hash, direction: "incoming" }))?.status === "Paid", 90_000, 200);
  note("first deposit paid to the host", { ms: Date.now() - s });
  const released = await Promise.all(rest.map((h) => releaseHeld(net, h.guest, host, h.hash)));
  note("the others were released and refunded", { ms_each: released });

  await until("every record finished", async () => {
    const mine = await host.client.listPayments();
    const theirs = await Promise.all(guests.map((g) => g.client.listPayments()));
    return mine.every((p) => p.complete) && theirs.every((l) => l.every((p) => p.complete));
  }, 120_000, 500);
  note("every record finished on both sides");

  // And the host can keep taking deposits afterwards.
  const secret = randomKey();
  const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
  const again = await host.client.createInvoice({ channelId: host.channelId, amount: 20n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
  await guests[1]!.client.payInvoice({ channelId: guests[1]!.channelId, invoice: again.invoice, maxFee: CKB });
  await until("another deposit held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 90_000, 200);
  note("a new deposit is held after the earlier ones finished");
  await releaseHeld(net, guests[1]!, host, hash);
});

const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `many-${net.name}.json`), JSON.stringify(log, null, 2));
process.exit(0);
