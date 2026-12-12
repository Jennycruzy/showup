// Writes a day's root into a chain cell on the test network, reads it back, then writes the next day into the same cell.
import { ccc } from "@ckb-ccc/core";
import { publishRoot, readRoot, rootOf, matches, type DayRecord, type Published } from "@showup/record";
import { network, sleep } from "./lib.js";

const net = await network();
const client = new ccc.ClientPublicTestnet({ url: net.ckbRpcUrl, fallbacks: [] });
const signer = new ccc.SignerCkbPrivateKey(client, net.faucetKey);
const record = (day: string, n: number): DayRecord => ({
  host: "check-host",
  day,
  rows: Array.from({ length: n }, (_, i) => ({ booking: `0x${(i + 1).toString(16).padStart(4, "0")}`, outcome: i % 5 === 0 ? ("claimed" as const) : ("released" as const), at: 1_790_000_000 + i })),
});

async function waitCommitted(txHash: string) {
  for (let i = 0; i < 90; i++) {
    const tx = await client.getTransaction(txHash);
    if (tx?.status === "committed") return;
    await sleep(2000);
  }
  throw new Error("not committed in 3 minutes");
}

const out: Record<string, unknown>[] = [];
let previous: Published | undefined;
for (const [day, n] of [["2026-12-12", 12], ["2026-12-13", 30]] as const) {
  const rec = record(day, n);
  const t = Date.now();
  const published: Published = await publishRoot(client, signer, rootOf(rec), previous);
  await waitCommitted(published.txHash);
  const cell = await readRoot(client, published.txHash);
  const row = { day, rows: n, tx: published.txHash, capacity_ckb: Number(published.capacity / 100_000_000n), ms_to_commit: Date.now() - t, readback_matches: matches(rec, cell), edited_rows_match: matches(record(day, n - 1), cell) };
  console.log(JSON.stringify(row));
  out.push(row);
  previous = published;
}
process.exit(0);
