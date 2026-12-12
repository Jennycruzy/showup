// Brings back wallets the checks saved, closes their channels and sends the money back to the faucet wallet.
//   PEOPLE_DIR=... tsx src/recover.ts [name ...]
import { readdirSync } from "node:fs";
import { lockForKey } from "@showup/wallet";
import { Person } from "@showup/wallet/node";
import { network } from "./lib.js";

const net = await network();
const dir = process.env.PEOPLE_DIR;
if (!dir) throw new Error("set PEOPLE_DIR");
const env = { net: { label: net.name, fiberLsp: net.fiberLsp, funding: net.funding }, lspRpcUrl: net.lspRpcUrl, operatorToken: net.operatorToken, dir, password: process.env.PEOPLE_PASSWORD ?? "check-wallet", fund: async () => {} };
const wanted = process.argv.slice(2);
const names = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).filter((n) => wanted.length === 0 || wanted.includes(n));
for (const name of names) {
  try {
    const person = await Person.restore(env, name);
    for (const p of (await person.client.listPayments()).filter((x) => !x.complete && x.paymentHash)) {
      if (p.direction === "outgoing") await person.client.approveRefund({ paymentHash: p.paymentHash! }).catch(() => undefined);
      else await person.cancelInvoice(p.paymentHash!).catch(() => undefined);
    }
    await new Promise((r) => setTimeout(r, 4000));
    await person.closeAndSweep(lockForKey(net.faucetKey), net.ckbRpcUrl, net.funding.lockCellDep);
    console.log(`${name}: closed and swept`);
  } catch (error) {
    console.error(`${name}: ${String(error)}`);
  }
}
process.exit(0);
