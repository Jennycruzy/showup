// Closes the channels of wallets we no longer need and sends their money back to the faucet wallet.
// The wallets are copied to a folder first (never run this on wallets a running server has open).
//   PEOPLE_DIR=/folder/with/copies NAMES=a,b,c NETWORK=testnet DATA_PASSWORD=... tsx src/reclaim.ts
import { Person } from "@showup/wallet/node";
import { lockForKey } from "@showup/wallet";
import { network } from "./lib.js";

const dir = process.env.PEOPLE_DIR;
const names = (process.env.NAMES ?? "").split(",").filter(Boolean);
const password = process.env.DATA_PASSWORD;
if (!dir || names.length === 0 || !password) throw new Error("set PEOPLE_DIR, NAMES and DATA_PASSWORD");
const net = await network();
const env = { net: { label: net.name, fiberLsp: net.fiberLsp, funding: net.funding }, lspRpcUrl: net.lspRpcUrl, operatorToken: net.operatorToken, dir, password, fund: async () => {} };
const to = lockForKey(net.faucetKey);
let next = 0;
const results: string[] = [];
await Promise.all(
  Array.from({ length: Number(process.env.PARALLEL ?? 4) }, async () => {
    for (let i = next++; i < names.length; i = next++) {
      const name = names[i]!;
      try {
        const person = await Person.restore(env, name);
        await person.closeAndSweep(to, net.ckbRpcUrl, net.funding.lockCellDep, 600_000);
        results.push(`${name}: closed and swept`);
      } catch (error) {
        results.push(`${name}: ${String(error).slice(0, 100)}`);
      }
      console.log(results.at(-1));
    }
  }),
);
console.log(`${results.filter((r) => r.endsWith("swept")).length} of ${names.length} closed`);
process.exit(0);
