// Fifty deposits held at once on one host wallet. The host's wallet is closed between the locks and the settling;
// afterwards half are paid to the host and half are released and refunded, each on its own.
//   GUESTS=5 PER=10 tsx src/fifty.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, finishRefunds, rpcCall } from "@showup/wallet";
import { network, randomKey, until, withPeopleList, type Person } from "./lib.js";

const GUESTS = Number(process.env.GUESTS ?? 5);
const PER = Number(process.env.PER ?? 10);
const net = await network();
const log: Record<string, unknown>[] = [];
const t0 = Date.now();
const note = (event: string, extra: Record<string, unknown> = {}) => {
  const row = { at_s: Math.round((Date.now() - t0) / 1000), event, ...extra };
  log.push(row);
  console.log(JSON.stringify(row));
};
const fail = (m: string): never => {
  console.error(`FAIL: ${m}`);
  process.exit(1);
};

await withPeopleList(net, [...Array.from({ length: GUESTS }, (_, i) => `guest${i + 1}`), "host"], async (people) => {
  const host = people.at(-1)!;
  const guests = people.slice(0, -1);
  const holds: { hash: Hex; secret: Hex; invoice: string; guest: Person }[] = [];
  for (const guest of guests) {
    for (let i = 0; i < PER; i++) {
      const secret = randomKey();
      const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
      const made = await host.client.createInvoice({ channelId: host.channelId, amount: 5n * CKB, paymentHash: hash, expirySeconds: 3600, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
      holds.push({ hash, secret, invoice: made.invoice, guest });
    }
  }
  note("host made the invoices", { count: holds.length });
  // Every guest pays all of theirs at once.
  await Promise.all(guests.map(async (g) => {
    for (const h of holds.filter((x) => x.guest === g)) await g.client.payInvoice({ channelId: g.channelId, invoice: h.invoice, maxFee: CKB, concurrent: true });
  }));
  // A payment the node turned away because the channel was busy (TemporaryChannelFailure) is a failed payment, not a lost
  // deposit: the guest's wallet pays that invoice again, as a real wallet does.
  let retried = 0;
  await until("all held", async () => {
    const list = await host.client.listPayments();
    if (list.filter((p) => p.status === "Received").length === holds.length) return true;
    for (const g of guests) {
      const failed = new Set((await g.client.listPayments()).filter((p) => p.status === "Failed").map((p) => p.paymentHash));
      for (const h of holds.filter((x) => x.guest === g && failed.has(x.hash))) {
        await g.client.payInvoice({ channelId: g.channelId, invoice: h.invoice, maxFee: CKB, concurrent: true }).then(() => retried++, () => undefined);
      }
    }
    return undefined;
  }, 900_000, 5000);
  note("payments paid again after a busy channel", { retried });
  note("every deposit is held", { count: holds.length });

  // The host's wallet is closed while nothing is decided.
  await host.lsp.cleanup(host.tenantId);
  note("host wallet closed");
  await new Promise((r) => setTimeout(r, 20_000));
  host.client = host.lsp.createClient(host.tenantId);
  note("host wallet opened again");

  const pay = holds.filter((_, i) => i % 2 === 0);
  const give = holds.filter((_, i) => i % 2 === 1);
  for (const h of pay) await host.client.settleInvoice({ paymentHash: h.hash, preimage: h.secret });
  for (const h of give) await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: h.hash }, host.token);
  await until("host records finished", async () => (await host.client.listPayments()).every((p) => p.complete) || undefined, 900_000, 2000);
  note("host: every record finished", { paid: pay.length, released: give.length });
  for (const g of guests) {
    await finishRefunds(g.client, give.filter((x) => x.guest === g).map((h) => h.hash), { timeoutMs: 600_000 });
  }
  await until("guest records finished", async () => (await Promise.all(guests.map((g) => g.client.listPayments()))).every((l) => l.every((p) => p.complete)) || undefined, 900_000, 2000);
  const succeeded = (await Promise.all(guests.map((g) => g.client.listPayments()))).flat().filter((p) => p.status === "Success").length;
  if (succeeded !== pay.length) fail(`expected ${pay.length} paid deposits, got ${succeeded}`);
  note("OK: every deposit decided on its own", { paid: succeeded, refunded: give.length });
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `fifty-${net.name}.json`), JSON.stringify(log, null, 2));
process.exit(0);
