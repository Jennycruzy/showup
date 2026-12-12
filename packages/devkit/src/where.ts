// Which part of a wallet's saved state grows with each deposit.
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, releaseHeld, until, withPeople } from "./lib.js";

const net = await network();
const size = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))?.length ?? 0;
await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  for (let i = 1; i <= 5; i++) {
    const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
    const made = await host.client.createInvoice({ channelId: host.channelId, amount: 10n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
    await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
    await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 60_000, 100);
    await releaseHeld(net, guest, host, hash);
    const entries = await guest.storage.list<Record<string, unknown>>("");
    for (const e of entries) {
      const r = e.value as Record<string, any>;
      // The saved signer state is "v2:" and hex of: entry count, then (key length, key, value length, value) with 8-byte little-endian lengths.
      const bytes = Buffer.from(String(r.signer?.snapshot ?? "").slice(3), "hex");
      const snap: Record<string, Buffer> = {};
      let at = 8;
      for (let n = 0; n < Number(bytes.readBigUInt64LE(0)); n++) {
        const kl = Number(bytes.readBigUInt64LE(at)); at += 8;
        const key = bytes.subarray(at, at + kl).toString(); at += kl;
        const vl = Number(bytes.readBigUInt64LE(at)); at += 8;
        snap[key] = bytes.subarray(at, at + vl); at += vl;
      }
      console.log(JSON.stringify({ cycle: i, key: e.key.slice(0, 30), total: size(r), signer_snapshot_chars: r.signer?.snapshot?.length, session_chars: r.signer?.session?.length, payments: size(r.payments), openings: size(r.openings), submissions: size(r.submissions), channels: size(r.channels), snapshot_top: Object.fromEntries(Object.entries(snap).map(([k, v]) => [k.slice(14, 60), v.length]).sort((a, b) => (b[1] as number) - (a[1] as number)).slice(0, 4)) }));
    }
  }
});
process.exit(0);
