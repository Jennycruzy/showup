// The refund cases: the guest's wallet is closed for a while before it takes its deposit back, the page is closed
// half way through, and two deposits are released at once.
//   ONLY=awake,asleep,closed,two SLEEP_SECONDS=60 tsx src/refunds.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, finishRefund, rpcCall } from "@showup/wallet";
import { network, randomKey, until, withPeople, type Person } from "./lib.js";

const only = (process.env.ONLY ?? "awake,asleep,closed,two").split(",");
const sleepSeconds = Number(process.env.SLEEP_SECONDS ?? 60);
const net = await network();
const results: Record<string, unknown>[] = [];
const say = (name: string, extra: Record<string, unknown>) => {
  const row = { case: name, ...extra };
  results.push(row);
  console.log(JSON.stringify(row));
};
const terms = { amount: 10n * CKB, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 };

async function lock(host: Person, guest: Person, concurrent = false): Promise<Hex> {
  const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
  const made = await host.client.createInvoice({ channelId: host.channelId, paymentHash: hash, ...terms });
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB, concurrent });
  await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 120_000, 200);
  return hash;
}
async function hostCancels(host: Person, hash: Hex) {
  await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: hash }, host.token);
  await until("host sees the cancel", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Cancelled", 60_000, 200);
}
const localBalance = async (p: Person) => (await p.client.listChannels()).find((c) => c.channelId === p.channelId)!.localBalance;

await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  if (only.includes("awake")) {
    const before = await localBalance(guest);
    const hash = await lock(host, guest);
    await hostCancels(host, hash);
    const t = Date.now();
    await finishRefund(guest.client, hash);
    say("awake", { refund_ms: Date.now() - t, money_back: (await localBalance(guest)) === before });
  }
  if (only.includes("asleep")) {
    const before = await localBalance(guest);
    const hash = await lock(host, guest);
    await guest.lsp.cleanup(guest.tenantId);
    await hostCancels(host, hash);
    await new Promise((r) => setTimeout(r, sleepSeconds * 1000));
    guest.client = guest.lsp.createClient(guest.tenantId);
    const t = Date.now();
    await finishRefund(guest.client, hash);
    say("asleep", { asleep_seconds: sleepSeconds, refund_ms_after_waking: Date.now() - t, money_back: (await localBalance(guest)) === before });
  }
  if (only.includes("closed")) {
    const before = await localBalance(guest);
    const hash = await lock(host, guest);
    await hostCancels(host, hash);
    // The page is closed right after the approval starts, then opened again and asked again.
    const first = guest.client.approveRefund({ paymentHash: hash }).catch(() => undefined);
    await guest.lsp.cleanup(guest.tenantId).catch(() => undefined);
    await first;
    guest.client = guest.lsp.createClient(guest.tenantId);
    const t = Date.now();
    await finishRefund(guest.client, hash);
    say("closed_during_approval", { refund_ms_after_reopen: Date.now() - t, money_back: (await localBalance(guest)) === before });
  }
  if (only.includes("two")) {
    const before = await localBalance(guest);
    const a = await lock(host, guest, true);
    const b = await lock(host, guest, true);
    await Promise.all([hostCancels(host, a), hostCancels(host, b)]);
    const t = Date.now();
    await Promise.all([finishRefund(guest.client, a), finishRefund(guest.client, b)]);
    say("two_at_once", { refund_ms: Date.now() - t, money_back: (await localBalance(guest)) === before });
  }
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `refunds-${net.name}-${sleepSeconds}s.json`), JSON.stringify(results, null, 2));
if (results.some((r) => r.money_back !== true)) {
  console.error("FAIL: money did not come back in every case");
  process.exit(1);
}
console.log("OK: money came back in every case");
process.exit(0);
