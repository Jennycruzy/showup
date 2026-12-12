// A host invoice made from a hash only, paid by a guest, then settled or cancelled later.
// Run: pnpm --filter @showup/devkit hold
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, rpcCall } from "@showup/wallet";
import { network, randomKey, sleep, until, withPeople, type Person } from "./lib.js";

const log: Record<string, unknown> = {};
const t0 = Date.now();
const mark = (label: string, extra: Record<string, unknown> = {}) => {
  const at = Date.now() - t0;
  log[label] = { at_ms: at, ...extra };
  console.log(`${String(at).padStart(7)} ms  ${label}`, Object.keys(extra).length ? JSON.stringify(extra) : "");
};

function secretAndHash() {
  const secret = randomKey();
  const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
  return { secret, hash };
}

async function holdOnce(net: Awaited<ReturnType<typeof network>>, guest: Person, host: Person, mode: "settle" | "cancel") {
  const { secret, hash } = secretAndHash();
  const amount = 50n * CKB;
  const made = await host.client.createInvoice({
    channelId: host.channelId,
    amount,
    paymentHash: hash,
    expirySeconds: 1800,
    finalTlcExpiryDeltaMs: 3 * 86_400_000,
  });
  mark(`${mode}: host invoice made from hash`, { status: made.status });
  const sent = Date.now();
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: 1n * CKB });
  const received = await until("host sees the held payment", async () => {
    const inv = await host.client.getPayment({ paymentHash: hash, direction: "incoming" });
    return inv?.status === "Received" ? inv : undefined;
  }, 60_000, 200);
  mark(`${mode}: locked (host invoice Received)`, { ms_since_pay: Date.now() - sent, status: received.status });
  await sleep(3000);
  const stillHeld = await host.client.getPayment({ paymentHash: hash, direction: "incoming" });
  mark(`${mode}: still held after 3 s`, { host: stillHeld?.status });

  if (mode === "settle") {
    const s = Date.now();
    await host.client.settleInvoice({ paymentHash: hash, preimage: secret });
    const paid = await until("host paid", async () => {
      const inv = await host.client.getPayment({ paymentHash: hash, direction: "incoming" });
      return inv?.status === "Paid" ? inv : undefined;
    }, 60_000, 100);
    mark("settle: host invoice Paid", { ms_since_settle: Date.now() - s, status: paid.status });
    const guestPay = await until("guest success", async () => {
      const p = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
      return p?.status === "Success" ? p : undefined;
    }, 60_000, 100);
    mark("settle: guest payment Success", { complete: guestPay.complete, fee: String(guestPay.fee) });
  } else {
    const s = Date.now();
    await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: hash }, host.token);
    mark("cancel: cancel_invoice sent");
    const host2 = await until("host invoice cancelled", async () => {
      const inv = await host.client.getPayment({ paymentHash: hash, direction: "incoming" });
      return inv?.status === "Cancelled" ? inv : undefined;
    }, 60_000, 100);
    mark("cancel: host invoice Cancelled", { ms_since_cancel: Date.now() - s, status: host2.status });
    await sleep(8000);
    const g = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
    const channels = await guest.client.listChannels();
    const before = channels[0]!.localBalance;
    mark("cancel: guest after 8 s, no fix", { status: g?.status, complete: g?.complete, local: String(before) });
    const fixed = Date.now();
    await guest.client.approveRefund({ paymentHash: hash });
    const back = await until("refund visible", async () => {
      const ch = (await guest.client.listChannels())[0]!;
      return ch.localBalance > before ? ch : undefined;
    }, 60_000, 100);
    mark("cancel: refund visible after approval", { ms_since_approval: Date.now() - fixed, local: String(back.localBalance) });
    const done = await until("guest payment finished", async () => {
      const p = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
      return p?.complete ? p : undefined;
    }, 60_000, 200).catch(() => undefined);
    const last = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
    mark("cancel: guest payment after fix", { status: last?.status, complete: last?.complete, finished_in_60s: !!done });
  }
}

const net = await network();
mark("network read", { name: net.name });
await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  mark("guest and host ready (registered, funded, channel open)");
  await holdOnce(net, guest, host, "settle");
  await holdOnce(net, guest, host, "cancel");
});

const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `hold-${net.name}.json`), JSON.stringify(log, null, 2));
console.log("record written to", dir);
process.exit(0);
