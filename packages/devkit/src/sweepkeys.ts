// Sends everything held by the wallet keys saved in a folder (files ending in .key) back to the faucet wallet.
//   PEOPLE_DIR=... NETWORK=testnet tsx src/sweepkeys.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "fiber-lsp-sdk";
import { lockForKey } from "@showup/wallet";
import { network, sweepTo } from "./lib.js";

const net = await network();
const dir = process.env.PEOPLE_DIR;
if (!dir) throw new Error("set PEOPLE_DIR");
for (const file of readdirSync(dir).filter((f) => f.endsWith(".key"))) {
  const key = readFileSync(join(dir, file), "utf8").trim() as Hex;
  try {
    await sweepTo(net, key, lockForKey(net.faucetKey));
    console.log(`${file}: swept`);
  } catch (error) {
    console.log(`${file}: ${String(error).slice(0, 90)}`);
  }
}
process.exit(0);
