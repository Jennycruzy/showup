// Gets the wallet keys out of saved browser states (the files the browser runs keep under PEOPLE), writes each key next to its state
// as a private .key file, and sends whatever plain CKB the key holds back to the faucet wallet. Money inside an open channel is not
// touched: that wallet is opened in the app and its channel closed there.
//   Only states nobody has written to for MIN_AGE_MIN minutes (default 45) are touched, so a run in progress is left alone.
//   PEOPLE=/dir/with/the/states NETWORK=testnet PIN=123456 tsx src/sweepbrowser.ts
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "fiber-lsp-sdk";
import { lockForKey } from "@showup/wallet";
import { openKey } from "../../../apps/web/src/app/logic.js";
import { network, sweepTo } from "./lib.js";

const dir = process.env.PEOPLE;
if (!dir) throw new Error("set PEOPLE to the folder with the saved browser states");
const pin = process.env.PIN ?? "123456";
const minAgeMs = Number(process.env.MIN_AGE_MIN ?? 45) * 60_000;
const net = await network();
const names = [
  { sealed: "showup-wallet-key", meta: "showup-unlock", label: "guest" },
  { sealed: "showup-host-key", meta: "showup-host-unlock", label: "host" },
];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && /^(guestapp|hostapp|cheatapp|payoutapp)-/.test(f) && Date.now() - statSync(join(dir, f)).mtimeMs > minAgeMs)) {
  const state = JSON.parse(readFileSync(join(dir, file), "utf8")) as { origins?: { localStorage: { name: string; value: string }[] }[] };
  const items = new Map((state.origins ?? []).flatMap((o) => o.localStorage).map((i) => [i.name, i.value] as const));
  for (const n of names) {
    const sealed = items.get(n.sealed);
    const meta = items.get(n.meta);
    if (!sealed || !meta) continue;
    const opened = await openKey(sealed, pin, (JSON.parse(meta) as { salt: string }).salt);
    if (!opened) {
      console.log(`${file} ${n.label}: the PIN did not open the key`);
      continue;
    }
    const key = opened.split(":")[0] as Hex;
    const keyFile = join(dir, `${file.replace(/\.json$/, "")}-${n.label}.key`);
    writeFileSync(keyFile, `${key}\n`, { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    try {
      await sweepTo(net, key, lockForKey(net.faucetKey));
      console.log(`${file} ${n.label}: swept`);
    } catch (error) {
      console.log(`${file} ${n.label}: ${String(error).slice(0, 100)}`);
    }
  }
}
process.exit(0);
