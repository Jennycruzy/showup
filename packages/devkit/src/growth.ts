// How lock time and saved size change as one wallet pair goes through more and more deposits.
//   CYCLES=40 tsx src/growth.ts      (add node --cpu-prof to see where the time goes)
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, releaseHeld, until, withPeople } from "./lib.js";

const CYCLES = Number(process.env.CYCLES ?? 40);
const net = await network();
const rows: Record<string, number>[] = [];
await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  for (let i = 1; i <= CYCLES; i++) {
    const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
    const made = await host.client.createInvoice({ channelId: host.channelId, amount: 10n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
    const t = Date.now();
    await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
    const payCall = Date.now() - t;
    await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 120_000, 100);
    const lock = Date.now() - t;
    const release = await releaseHeld(net, guest, host, hash);
    const size = (await guest.storage.exportBackup("x")).length;
    const row = { cycle: i, pay_call_ms: payCall, lock_ms: lock, release_ms: release, guest_saved_bytes: size, heap_mb: Math.round(process.memoryUsage().heapUsed / 1e6) };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `growth-${net.name}-${process.env.TAG ?? "run"}.json`), JSON.stringify(rows, null, 2));
process.exit(0);
