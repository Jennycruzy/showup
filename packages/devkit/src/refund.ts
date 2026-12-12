// What the guest's channel looks like after a host cancel and the refund approval.
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, rpcCall } from "@showup/wallet";
import { devnet, newPerson, randomKey, sleep } from "./lib.js";

const net = await devnet();
const [guest, host] = await Promise.all([newPerson(net, "guest"), newPerson(net, "host")]);
const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
const made = await host.client.createInvoice({ channelId: host.channelId, amount: 50n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
await sleep(4000);
await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: hash }, host.token);
await sleep(4000);
await guest.client.approveRefund({ paymentHash: hash });
for (let i = 0; i < 5; i++) {
  await guest.client.approveRefund({ paymentHash: hash });
  const p = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
  console.log(i, p?.status, "complete:", p?.complete);
  if (p?.complete) break;
  await sleep(2000);
}
// The guest can lock again on the same channel.
const { hash: hash2 } = { hash: ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex };
const again = await host.client.createInvoice({ channelId: host.channelId, amount: 50n * CKB, paymentHash: hash2, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
await guest.client.payInvoice({ channelId: guest.channelId, invoice: again.invoice, maxFee: CKB });
await sleep(3000);
console.log("second lock:", (await host.client.getPayment({ paymentHash: hash2, direction: "incoming" }))?.status);
process.exit(0);
