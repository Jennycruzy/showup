// A released payment is settled anyway while the guest is away and the channel is force-closed.
// Can the guest's wallet read the secret from the chain afterwards? Local network only.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, findSecretOnChain, rpcCall } from "@showup/wallet";
import { network, randomKey, sleep, until, withPeople } from "./lib.js";

const net = await network();
if (net.name !== "devnet") throw new Error("local network only");
// A wider token for this one call, made from the local network's own key. It never leaves this process.
execFileSync("node", [join(import.meta.dirname, "../../../ops/biscuit.mjs"), "admin-token", "/opt/showup/devnet-operator"], { stdio: "ignore" });
const admin = readFileSync("/opt/showup/devnet-operator/admin.token", "utf8").trim();
const out: Record<string, unknown> = {};

await withPeople(net, ["guest", "host"] as const, async ({ guest, host }) => {
  const secret = randomKey();
  const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
  const made = await host.client.createInvoice({ channelId: host.channelId, amount: BigInt(process.env.DEPOSIT_CKB ?? 300) * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
  await guest.client.payInvoice({ channelId: guest.channelId, invoice: made.invoice, maxFee: CKB });
  await until("held", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Received", 60_000, 200);
  await guest.lsp.cleanup(guest.tenantId);
  await host.client.settleInvoice({ paymentHash: hash, preimage: secret });
  await until("host paid", async () => (await host.client.getPayment({ paymentHash: hash, direction: "incoming" }))?.status === "Paid", 60_000, 200);
  const tip = async () => Number(BigInt((await rpcCall<{ number: string }>(net.ckbRpcUrl, "get_tip_header", [])).number));
  const startBlock = await tip();
  await rpcCall(net.lspRpcUrl, "shutdown_channel", { channel_id: guest.channelId, force: true }, admin);
  const closedAt = Date.now();
  out.guest_wallet = "closed the whole time";
  let found: Awaited<ReturnType<typeof findSecretOnChain>> = null;
  let scanned = startBlock;
  while (!found && Date.now() - closedAt < Number(process.env.WAIT_MS ?? 1_200_000)) {
    await sleep(3000);
    const now = await tip();
    found = await findSecretOnChain(net.ckbRpcUrl, hash, scanned, now);
    scanned = now;
  }
  out.found = found ? { block: found.block, tx: found.txHash, matches: found.secret === secret, seconds_after_force_close: Math.round((Date.now() - closedAt) / 1000) } : "not found in the time given";
  console.log(JSON.stringify(out));
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "forceclose-devnet.json"), JSON.stringify(out, null, 2));
process.exit(0);
