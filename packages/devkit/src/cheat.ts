// A held deposit that was released and then settled anyway: does the guest's wallet get the secret?
// Awake and asleep, on the local network. The "settled anyway" step is a test-only action here.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { network, randomKey, sleep, until, withPeople, type Person } from "./lib.js";

const log: Record<string, unknown>[] = [];
const t0 = Date.now();
const note = (event: string, extra: Record<string, unknown> = {}) => {
  const row = { at_ms: Date.now() - t0, event, ...extra };
  log.push(row);
  console.log(JSON.stringify(row));
};

const net = await network();
let guest!: Person;
let host!: Person;

async function settledAndReady(person: Person) {
  await until(`${person.name} ready for the next operation`, async () => {
    const ch = (await person.client.listChannels()).find((c) => c.channelId === person.channelId);
    const open = (await person.client.listPayments()).filter((p) => !p.complete);
    return ch?.ready && open.length === 0;
  }, 60_000, 300);
}

async function lockOne(): Promise<{ secret: Hex; hash: Hex }> {
  await settledAndReady(host);
  await settledAndReady(guest);
  const secret = randomKey();
  const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
  const made = await host.client.createInvoice({ channelId: host.channelId, amount: 20n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
  await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 60_000, 200);
  return { secret, hash };
}


async function awake() {
  const { secret, hash } = await lockOne();
  const settled = Date.now();
  await host.client.settleInvoice({ paymentHash: hash, preimage: secret });
  const seen = await until("guest sees the secret", async () => {
    const p = await guest.client.getPayment({ paymentHash: hash, direction: "outgoing" });
    return p?.status === "Success" ? p : undefined;
  }, 60_000, 100);
  const pre = (await guest.client.revealedSecret({ paymentHash: hash })) ?? undefined;
  note("awake: guest payment Success after the host settled", {
    ms_since_settle: Date.now() - settled,
    preimage_present: !!pre,
    hash_matches: !!pre && (ccc.hashCkb(ccc.bytesFrom(pre)) as string) === hash,
    algorithm: "ckb_hash (invoice hash_algorithm read from the invoice)",
  });
}

async function asleep() {
  const { secret, hash } = await lockOne();
  await guest.lsp.cleanup(guest.tenantId);
  note("asleep: guest wallet closed");
  await host.client.settleInvoice({ paymentHash: hash, preimage: secret });
  await until("host paid", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Paid", 60_000, 100);
  note("asleep: host paid while the guest wallet was closed");
  await sleep(5000);
  const woke = Date.now();
  guest.client = guest.lsp.createClient(guest.tenantId);
  const pre = await until("guest sees the secret after waking", async () => (await guest.client.revealedSecret({ paymentHash: hash })) ?? undefined, 60_000, 100);
  const seen = (await guest.client.listPayments()).find((x) => x.paymentHash === hash)!;
  note("asleep: guest woke and holds the secret", {
    ms_since_wake: Date.now() - woke,
    status: seen.status,
    hash_matches: (ccc.hashCkb(ccc.bytesFrom(pre)) as string) === hash,
  });
  await until("guest payment finished", async () => (await guest.client.listPayments()).find((x) => x.paymentHash === hash)?.complete === true, 60_000, 200);
  note("asleep: guest payment complete after wake");
}

await withPeople(net, ["guest", "host"] as const, async (people) => {
  guest = people.guest;
  host = people.host;
  note("ready");
  await awake();
  await asleep();
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `cheat-${net.name}.json`), JSON.stringify(log, null, 2));
process.exit(0);
