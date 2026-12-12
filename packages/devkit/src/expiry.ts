// How long each leg of a held deposit really lasts, for a requested hold of 1, 3 and 6 days.
// Reads the expiry of the guest-to-LSP and LSP-to-host transfers after each lock, then releases it.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, releaseHeld, until, withPeople, type Person } from "./lib.js";

const SAMPLES = Number(process.env.SAMPLES ?? 20);
const DAYS = (process.env.DAYS ?? "1,3,6").split(",").map(Number);
const HOUR = 3_600_000;

interface Sample {
  days: number;
  guest_leg_h: number;
  host_leg_h: number;
  lock_ms: number;
  release_ms: number;
}

async function legExpiry(p: Person, hash: Hex): Promise<number | undefined> {
  const channel = (await p.client.listChannels()).find((c) => c.channelId === p.channelId);
  const tlcs = ((channel?.raw as { pending_tlcs?: { payment_hash: string; expiry: string }[] } | undefined)?.pending_tlcs ?? []).filter((t) => t.payment_hash === hash);
  return tlcs.length ? Number(BigInt(tlcs[0]!.expiry)) : undefined;
}

const summary = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { n: sorted.length, min: sorted[0], p10: at(0.1), median: at(0.5), max: sorted.at(-1) };
};

const net = await network();
const samples: Sample[] = [];
// A fresh pair for every setting: a wallet slows down as its own history grows.
for (const days of DAYS) {
  await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
    for (let i = 0; i < SAMPLES; i++) {
      const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
      const made = await host.client.createInvoice({ channelId: host.channelId, amount: 10n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: days * 24 * HOUR });
      const t0 = Date.now();
      await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
      await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 90_000, 200);
      const lockMs = Date.now() - t0;
      const now = Date.now();
      const guestLeg = await legExpiry(guest, hash);
      const hostLeg = await legExpiry(host, hash);
      const releaseMs = await releaseHeld(net, guest, host, hash);
      if (guestLeg === undefined || hostLeg === undefined) {
        console.log(JSON.stringify({ days, i, error: "expiry not visible" }));
        continue;
      }
      const row = { days, guest_leg_h: +((guestLeg - now) / HOUR).toFixed(2), host_leg_h: +((hostLeg - now) / HOUR).toFixed(2), lock_ms: lockMs, release_ms: releaseMs };
      samples.push(row);
      console.log(JSON.stringify(row));
    }
  });
}

const result = {
  samples_per_setting: SAMPLES,
  by_days: Object.fromEntries(
    DAYS.map((d) => [
      d,
      {
        guest_leg_h: summary(samples.filter((s) => s.days === d).map((s) => s.guest_leg_h)),
        host_leg_h: summary(samples.filter((s) => s.days === d).map((s) => s.host_leg_h)),
        lock_ms: summary(samples.filter((s) => s.days === d).map((s) => s.lock_ms)),
      },
    ]),
  ),
  samples,
};
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `expiry-${net.name}.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result.by_days, null, 1));
process.exit(0);
