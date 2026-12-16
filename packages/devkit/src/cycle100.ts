// A hundred wallets that lock, release and then sit idle, in waves, with the janitor keeping the LSP under its limit.
// Reports how many wallets the LSP had awake at most and how much memory its process used. Local network only.
//   WAVES=10 WAVE_SIZE=10 tsx src/cycle100.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { FiberRpc, sleepIdleWallets } from "@showup/fiber";
import { CKB } from "@showup/wallet";
import { network, randomKey, releaseHeld, until, withPeopleList } from "./lib.js";

const WAVES = Number(process.env.WAVES ?? 10);
const SIZE = Number(process.env.WAVE_SIZE ?? 10);
const net = await network();
if (net.name !== "devnet") throw new Error("local network only");
const rpc = new FiberRpc({ url: net.lspRpcUrl, token: net.operatorToken });
const rssMb = () => {
  const pid = execFileSync("pgrep", ["-f", "fnn.*nodes/3/config.yml"], { encoding: "utf8" }).trim().split("\n")[0]!;
  return Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", pid], { encoding: "utf8" }).trim()) / 1024);
};
const sample: Record<string, number>[] = [];
let peakAwake = 0;
let peakRss = rssMb();
const janitor = setInterval(() => void sleepIdleWallets({ rpc, threshold: 30 }).catch(() => undefined), 15_000);
const watch = setInterval(async () => {
  const status = await rpc.call<{ active_tenants: string; registered_tenants: string }>("lsp_get_status", []).catch(() => null);
  if (!status) return;
  peakAwake = Math.max(peakAwake, Number(BigInt(status.active_tenants)));
  peakRss = Math.max(peakRss, rssMb());
}, 3000);

let wallets = 0;
for (let wave = 1; wave <= WAVES; wave++) {
  const names = Array.from({ length: SIZE }, (_, i) => `w${wave}-${i}`);
  await withPeopleList(net, [...names, `h${wave}`], async (people) => {
    const host = people.at(-1)!;
    const guests = people.slice(0, -1);
    for (const g of guests) {
      const hash = ccc.hashCkb(ccc.bytesFrom(randomKey())) as Hex;
      const made = await host.client.createInvoice({ channelId: host.channelId, amount: 5n * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
      // A wallet that was just put to sleep or is still settling its channel can turn a payment away once; a real wallet asks again.
      for (let attempt = 1; ; attempt++) {
        try {
          await g.client.payInvoice({ channelId: g.channelId, invoice: made.invoice, maxFee: CKB });
          break;
        } catch (error) {
          // The first try can leave a payment record behind before it fails; asking again then finds the record.
          if ((error as { code?: string }).code === "CONFLICT") break;
          if (attempt >= 6) throw error;
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
      await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 90_000, 200);
      await releaseHeld(net, g, host, hash);
    }
    wallets += people.length;
  });
  const status = await rpc.call<{ active_tenants: string; registered_tenants: string }>("lsp_get_status", []);
  const row = { wave, wallets_made: wallets, registered: Number(BigInt(status.registered_tenants)), awake_now: Number(BigInt(status.active_tenants)), peak_awake: peakAwake, lsp_rss_mb_now: rssMb(), lsp_rss_mb_peak: peakRss };
  sample.push(row);
  console.log(JSON.stringify(row));
}
clearInterval(janitor);
clearInterval(watch);
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "cycle100-devnet.json"), JSON.stringify(sample, null, 2));
const nodeLimit = Number(process.env.NODE_LIMIT ?? 320);
if (peakAwake >= nodeLimit) {
  console.error(`FAIL: the LSP reached its limit of ${nodeLimit} awake wallets`);
  process.exit(1);
}
console.log(`OK: ${wallets} wallets, at most ${peakAwake} awake, LSP memory peak ${peakRss} MB`);
process.exit(0);
