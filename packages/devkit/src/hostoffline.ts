// What happens to a guest's deposit when the host's wallet is closed: at the moment of locking, and after it.
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, rpcCall } from "@showup/wallet";
import { network, randomKey, sleep, until, withPeople, type Person } from "./lib.js";

const net = await network();
const terms = { amount: 10n * CKB, expirySeconds: 3600, finalTlcExpiryDeltaMs: 3 * 86_400_000 };
const newHash = () => ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;

async function guestState(guest: Person, hash: Hex) {
  return (await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" }))?.status;
}

await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  // A. The host's wallet is closed when the guest pays.
  const a = newHash();
  const madeA = await host.client.createInvoice({ channelId: host.channelId, paymentHash: a, ...terms });
  await host.lsp.cleanup(host.tenantId);
  const t = Date.now();
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: madeA.invoice, maxFee: CKB });
  await sleep(6000);
  const delivery = await rpcCall<unknown>(net.lspRpcUrl, "lsp_get_payment_delivery", { payment_hash: a }, net.operatorToken).catch((e) => String(e));
  console.log("A. host closed at lock: guest sees", await guestState(guest, a), "after", Date.now() - t, "ms; LSP delivery:", JSON.stringify(delivery).slice(0, 200));
  await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: a }, host.token);
  const t2 = Date.now();
  let refunded = false;
  for (let i = 0; i < 15 && !refunded; i++) {
    await guest.client.approveRefund({ paymentHash: a }).catch(() => undefined);
    refunded = (await guest.client.getPayment({ paymentHash: a, direction: "outgoing" }))?.complete === true;
    if (!refunded) await sleep(2000);
  }
  console.log("A. cancelled while the host stayed closed: guest refunded =", refunded, "after", Date.now() - t2, "ms");
  const info = (await guest.client.listChannels()).find((c) => c.channelId === guest.channelId)!;
  const after = await rpcCall<unknown>(net.lspRpcUrl, "lsp_get_payment_delivery", { payment_hash: a }, net.operatorToken).catch((e) => String(e));
  const raw = info.raw as { local_balance: string; offered_tlc_balance: string; pending_tlcs: unknown[] };
  console.log("A. after cancel: delivery", JSON.stringify(after).slice(0, 400));
  console.log("A. guest channel: local", BigInt(raw.local_balance) / CKB, "offered", BigInt(raw.offered_tlc_balance) / CKB, "pending", JSON.stringify(raw.pending_tlcs).slice(0, 300), "payment", await guestState(guest, a));
});
process.exit(0);
