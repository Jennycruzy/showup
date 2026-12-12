// Paying a guest who is asleep: the guest makes several small invoices ahead, closes the wallet, the host pays them
// one after another, and the guest finds every one paid on waking.
//   COUNT=20 tsx src/payout.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, until, withPeople } from "./lib.js";

const COUNT = Number(process.env.COUNT ?? 20);
const net = await network();
const log: Record<string, unknown>[] = [];
const t0 = Date.now();
const note = (event: string, extra: Record<string, unknown> = {}) => {
  const row = { at_ms: Date.now() - t0, event, ...extra };
  log.push(row);
  console.log(JSON.stringify(row));
};

await withPeople(net, ["attendee", "host"] as const, async ({ attendee, host }) => {
  note("ready");
  const secrets: { secret: Hex; hash: Hex; invoice: string }[] = [];
  const made = Date.now();
  for (let i = 0; i < COUNT; i++) {
    const secret = randomKey();
    const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
    const inv = await attendee.client.createInvoice({ channelId: attendee.channelId, amount: 1n * CKB, paymentHash: hash, expirySeconds: 6 * 3600, finalTlcExpiryDeltaMs: 2 * 86_400_000 });
    secrets.push({ secret, hash, invoice: inv.invoice });
  }
  note("attendee made the invoices ahead", { count: COUNT, ms: Date.now() - made });
  await attendee.lsp.cleanup(attendee.tenantId);
  note("attendee wallet closed");

  // The host pays every invoice while the guest sleeps, many on their way at once.
  const paid = Date.now();
  let sent = 0;
  for (const s of secrets) {
    await host.client.payInvoice({ channelId: host.channelId, invoice: s.invoice, maxFee: CKB, concurrent: true });
    sent++;
  }
  note("host payments while the guest sleeps", { sent, ms: Date.now() - paid, ms_each: Math.round((Date.now() - paid) / sent) });
  if (sent !== COUNT) {
    console.error(`FAIL: only ${sent} of ${COUNT} payments could be sent`);
    process.exit(1);
  }

  const woke = Date.now();
  attendee.client = attendee.lsp.createClient(attendee.tenantId);
  const received = await until("attendee sees the held payments", async () => {
    const list = await attendee.client.listPayments();
    return list.filter((p) => p.status === "Received").length === COUNT ? true : undefined;
  }, 180_000, 500);
  note("attendee woke and every payment is waiting", { ok: received, ms_since_wake: Date.now() - woke });
  const settled = Date.now();
  for (const s of secrets) await attendee.client.settleInvoice({ paymentHash: s.hash, preimage: s.secret });
  await until("paid ones settled", async () => (await attendee.client.listPayments()).filter((p) => p.status === "Paid").length === COUNT || undefined, 180_000, 500);
  note("attendee settled every invoice", { ms: Date.now() - settled });
  console.log("OK: every payout to the sleeping guest arrived");
});

const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `payout-${net.name}.json`), JSON.stringify(log, null, 2));
process.exit(0);
