// Deposits left with nobody to release or pay them: when and how does each go back to the guest?
//   part 1:  tsx src/engineoff.ts lock      (testnet; makes wallets, locks three deposits, keeps the wallets saved, stops)
//   part 2:  tsx src/engineoff.ts check     (run now and then: restores the guest, reports each deposit and the money)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB } from "@showup/wallet";
import { Person } from "@showup/wallet/node";
import { fundWallet, network, randomKey, until } from "./lib.js";

const [mode] = process.argv.slice(2);
const dir = process.env.PEOPLE_DIR;
if (!dir) throw new Error("set PEOPLE_DIR");
const net = await network();
const env = { net: { label: net.name, fiberLsp: net.fiberLsp, funding: net.funding }, lspRpcUrl: net.lspRpcUrl, operatorToken: net.operatorToken, dir, password: "check-wallet", fund: async () => {} };
const notes = join(dir, "engineoff.json");
const MINUTES = [160, 300, 480];

if (mode === "lock") {
  const make = (name: string) => Person.create({ ...env, fund: (lock, amount) => fundWallet(net, lock, amount) }, name, 300n);
  const resume = Person.exists(env, "eo-guest");
  const [guest, host] = resume ? await Promise.all([Person.restore(env, "eo-guest"), Person.restore(env, "eo-host")]) : await Promise.all([make("eo-guest"), make("eo-host")]);
  const rows: { hash: Hex; requested_minutes: number; locked_at: number }[] = process.env.FIRST_HASH ? [{ hash: process.env.FIRST_HASH as Hex, requested_minutes: MINUTES[0]!, locked_at: Number(process.env.FIRST_AT) }] : [];
  for (const minutes of resume ? MINUTES.slice(1) : MINUTES) {
    const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
    const made = await host.client.createInvoice({ channelId: host.channelId, amount: 10n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: minutes * 60_000 });
    await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB, concurrent: true });
    await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 120_000, 300);
    rows.push({ hash, requested_minutes: minutes, locked_at: Date.now() });
    console.log(`locked ${minutes} min deposit ${hash}`);
  }
  await guest.save();
  await host.save();
  writeFileSync(notes, JSON.stringify({ rows }, null, 2));
  console.log("saved; the wallets are left open on purpose. Run `check` later.");
  process.exit(0);
} else {
  const { rows } = JSON.parse(readFileSync(notes, "utf8")) as { rows: { hash: Hex; requested_minutes: number; locked_at: number }[] };
  const guest = await Person.restore(env, "eo-guest");
  await new Promise((r) => setTimeout(r, 15_000));
  const channel = (await guest.client.listChannels()).find((c) => c.channelId === guest.channelId);
  console.log(`now ${new Date().toISOString()}; guest channel ${channel?.state} local ${channel?.localBalance === undefined ? "?" : Number(channel.localBalance / CKB)} CKB`);
  for (const row of rows) {
    const p = (await guest.client.listPayments()).find((x) => x.paymentHash === row.hash);
    console.log(JSON.stringify({ requested_minutes: row.requested_minutes, minutes_since_lock: Math.round((Date.now() - row.locked_at) / 60000), status: p?.status, complete: p?.complete }));
  }
  process.exit(0);
}
