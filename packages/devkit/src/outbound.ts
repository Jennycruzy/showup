// A host pays several guests who are asleep, with many payments on their way at once.
// Checks: never more in flight than can be spent; every payment finishes on its own; guests wake in any order.
//   ATTENDEES=5 PER=4 tsx src/outbound.ts
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, rpcCall } from "@showup/wallet";
import { network, randomKey, until, withPeopleList, type Person } from "./lib.js";

const ATTENDEES = Number(process.env.ATTENDEES ?? 5);
const PER = Number(process.env.PER ?? 4);
const net = await network();
const fail = (message: string): never => {
  console.error(`FAIL: ${message}`);
  process.exit(1);
};
const secretHash = () => {
  const secret = randomKey();
  return { secret, hash: ccc.hashCkb(ccc.bytesFrom(secret)) as Hex };
};
const shuffle = <T>(list: T[]) => [...list].sort(() => Math.random() - 0.5);

const names = [...Array.from({ length: ATTENDEES }, (_, i) => `attendee${i + 1}`), "host"];
await withPeopleList(net, names, async (people) => {
  const host = people.at(-1)!;
  const attendees = people.slice(0, -1);

  // Each guest makes its invoices ahead of time, then goes to sleep.
  const owed: { who: Person; secret: Hex; hash: Hex; invoice: string }[] = [];
  for (const who of attendees) {
    for (let i = 0; i < PER; i++) {
      const { secret, hash } = secretHash();
      const made = await who.client.createInvoice({ channelId: who.channelId, amount: 1n * CKB, paymentHash: hash, expirySeconds: 6 * 3600, finalTlcExpiryDeltaMs: 2 * 86_400_000 });
      owed.push({ who, secret, hash, invoice: made.invoice });
    }
  }
  for (const who of attendees) await who.lsp.cleanup(who.tenantId);
  console.log(`${owed.length} invoices made, ${attendees.length} guests asleep`);

  // 1. Spending guard: three big payments that together are more than the host can spend. The third must be refused.
  const big: typeof owed = [];
  const spendable = (await host.client.listChannels()).find((c) => c.channelId === host.channelId)!.localBalance;
  const bigAmount = (spendable * 4n) / 10n / CKB;
  console.log(`host can spend ${spendable / CKB} CKB; trying three payments of ${bigAmount} CKB`);
  const asleep = attendees[0]!;
  asleep.client = asleep.lsp.createClient(asleep.tenantId);
  for (let i = 0; i < 3; i++) {
    const { secret, hash } = secretHash();
    const made = await asleep.client.createInvoice({ channelId: asleep.channelId, amount: bigAmount * CKB, paymentHash: hash, expirySeconds: 6 * 3600, finalTlcExpiryDeltaMs: 2 * 86_400_000 });
    big.push({ who: asleep, secret, hash, invoice: made.invoice });
  }
  await asleep.lsp.cleanup(asleep.tenantId);
  let refused: string | undefined;
  let accepted = 0;
  for (const b of big) {
    try {
      await host.client.payInvoice({ channelId: host.channelId, invoice: b.invoice, maxFee: CKB, concurrent: true });
      accepted++;
      const raw = (await host.client.listChannels()).find((c) => c.channelId === host.channelId)!.raw as Record<string, string>;
      console.log(`after ${accepted} payment(s): local ${BigInt(raw.local_balance!) / CKB} offered ${BigInt(raw.offered_tlc_balance!) / CKB}`);
    } catch (error) {
      refused = (error as { code?: string }).code;
    }
  }
  if (accepted !== 2 || refused !== "INSUFFICIENT_BALANCE") fail(`expected 2 accepted and the third refused with INSUFFICIENT_BALANCE, got ${accepted} / ${refused}`);
  await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: big[2]!.hash }, asleep.token);
  console.log("spending guard: two accepted, the third refused (INSUFFICIENT_BALANCE)");

  // 2. All the small payouts at once, to guests who are asleep.
  const t = Date.now();
  for (const o of owed) await host.client.payInvoice({ channelId: host.channelId, invoice: o.invoice, maxFee: CKB, concurrent: true });
  console.log(`${owed.length} payouts sent while the guests sleep: ${Date.now() - t} ms`);

  // 3. Guests wake in random order, each settles its own; each payout finishes on its own.
  const everyone = [...attendees];
  for (const who of shuffle(everyone)) {
    who.client = who.lsp.createClient(who.tenantId);
    const mine = [...owed.filter((o) => o.who === who), ...(who === asleep ? big.slice(0, 2) : [])];
    await until(`${who.name} sees its payments`, async () => {
      const list = await who.client.listPayments();
      return mine.every((m) => list.find((p) => p.paymentHash === m.hash)?.status === "Received") || undefined;
    }, 180_000, 500);
    for (const m of mine) await who.client.settleInvoice({ paymentHash: m.hash, preimage: m.secret });
    await until(`${who.name} paid`, async () => (await who.client.listPayments()).filter((p) => mine.some((m) => m.hash === p.paymentHash)).every((p) => p.status === "Paid") || undefined, 120_000, 500);
    const finished = (await host.client.listPayments()).filter((p) => mine.some((m) => m.hash === p.paymentHash) && p.status === "Success").length;
    console.log(`${who.name} woke and was paid (${mine.length} payments); host sees ${finished} of them finished`);
  }
  await until("every payout finished on the host", async () => (await host.client.listPayments()).every((p) => p.complete) || undefined, 180_000, 500);
  console.log("OK: every payout finished on its own");
});
process.exit(0);
