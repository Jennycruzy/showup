// A host cancel, the guest's refund approval, and a second lock on the same channel.
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, rpcCall } from "@showup/wallet";
import { network, randomKey, releaseHeld, sleep, withPeople } from "./lib.js";

const hashOfNewSecret = () => ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
const invoiceTerms = { amount: 50n * CKB, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 };

const net = await network();
await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  const hash = hashOfNewSecret();
  const made = await host.client.createInvoice({ channelId: host.channelId, paymentHash: hash, ...invoiceTerms });
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
  await sleep(4000);
  await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: hash }, host.token);
  await sleep(4000);
  for (let i = 0; i < 6; i++) {
    await guest.client.approveRefund({ paymentHash: hash });
    const p = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
    console.log(i, p?.status, "complete:", p?.complete);
    if (p?.complete) break;
    await sleep(2000);
  }
  const hash2 = hashOfNewSecret();
  const again = await host.client.createInvoice({ channelId: host.channelId, paymentHash: hash2, ...invoiceTerms });
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: again.invoice, maxFee: CKB });
  await sleep(3000);
  console.log("second lock:", (await host.client.getPayment({ paymentHash: hash2, direction: "incoming" }))?.status);
  console.log("second lock released in", await releaseHeld(net, guest, host, hash2), "ms");
});
process.exit(0);
