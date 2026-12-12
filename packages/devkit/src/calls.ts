// How many calls to the signer one lock and one release make, and which ones.
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, releaseHeld, until, withPeople } from "./lib.js";

const net = await network();
const tally = (calls: string[]) => Object.entries(calls.reduce<Record<string, number>>((m, c) => ((m[c] = (m[c] ?? 0) + 1), m), {})).map(([k, v]) => `${k}:${v}`).join(" ");
await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  for (let i = 1; i <= 3; i++) {
    const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
    (globalThis as { __signerCalls?: string[] }).__signerCalls = [];
    const made = await host.client.createInvoice({ channelId: host.channelId, amount: 10n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
    await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
    await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 60_000, 100);
    const lock = (globalThis as { __signerCalls?: string[] }).__signerCalls!;
    console.log(`cycle ${i} lock (both wallets): ${lock.length} calls  ${tally(lock)}`);
    (globalThis as { __signerCalls?: string[] }).__signerCalls = [];
    await releaseHeld(net, guest, host, hash);
    const rel = (globalThis as { __signerCalls?: string[] }).__signerCalls!;
    console.log(`cycle ${i} release (both wallets): ${rel.length} calls  ${tally(rel)}`);
  }
});
process.exit(0);
