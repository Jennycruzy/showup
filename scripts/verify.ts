// Re-reads what the README and the evidence folder claim.
//   pnpm verify            checks the files, then asks the live site and the CKB test network
//   pnpm verify --offline  checks the files only
//   pnpm verify --write    writes evidence/manifest.json (after new evidence has been added)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { decodeCell, matches, type DayRecord } from "@showup/record";

const root = join(import.meta.dirname, "..");
const evidence = join(root, "evidence");
const offline = process.argv.includes("--offline");
const SITE = process.env.SITE ?? "https://showup.38-49-216-59.sslip.io";
const CKB_RPC = process.env.CKB_RPC_URL ?? "https://testnet.ckbapp.dev/";

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const files = () => readdirSync(evidence).filter((f) => f !== "manifest.json").sort();
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` (${detail})` : ""}`);
};

if (process.argv.includes("--write")) {
  const manifest = Object.fromEntries(files().map((f) => [f, sha(join(evidence, f))]));
  writeFileSync(join(evidence, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`wrote evidence/manifest.json for ${Object.keys(manifest).length} files`);
  process.exit(0);
}

// 1. Every evidence file is the one that was recorded.
const manifest = JSON.parse(readFileSync(join(evidence, "manifest.json"), "utf8")) as Record<string, string>;
const bad = files().filter((f) => manifest[f] !== sha(join(evidence, f)));
const missing = Object.keys(manifest).filter((f) => !files().includes(f));
check("every evidence file matches its recorded hash", bad.length === 0 && missing.length === 0, bad.length || missing.length ? `changed: ${bad.join(", ")} missing: ${missing.join(", ")}` : `${files().length} files`);

// 2. Every number in the README's Measured section is what the evidence gives.
const generated = execFileSync("node", [join(root, "scripts", "measured.mjs")], { encoding: "utf8" }).trim();
const readme = readFileSync(join(root, "README.md"), "utf8");
const section = readme.slice(readme.indexOf("<!-- measured:start -->") + 23, readme.indexOf("<!-- measured:end -->")).trim();
check("the README's Measured section is exactly what the evidence gives", section === generated);

// 3. The host record: the rows on the live site hash to the cell on the chain.
if (!offline) {
  try {
    const rec = JSON.parse(readFileSync(join(evidence, "record-testnet.json"), "utf8")) as { host: string; cell_tx: string };
    const list = (await (await fetch(`${SITE}/api/hosts/${rec.host}/record`)).json()) as { days: { day: string; tx: string; index: number }[] };
    const day = list.days.find((d) => d.tx === rec.cell_tx);
    check("the recorded cell is listed for its host on the live site", !!day);
    if (day) {
      const rows = (await (await fetch(`${SITE}/h/${rec.host}/record/${day.day}.json`)).json()) as DayRecord;
      const client = new ccc.ClientPublicTestnet({ url: CKB_RPC, fallbacks: [] });
      const tx = await client.getTransaction(rec.cell_tx);
      check("the cell is committed on the CKB test network", tx?.status === "committed");
      const cell = decodeCell(ccc.bytesFrom(tx!.transaction.outputsData[day.index]!));
      check("the day's rows hash to the root held in the cell", matches({ host: rows.host, day: rows.day, rows: rows.rows }, cell), `${rows.rows.length} rows`);
    }
    // 4. The key that signs release receipts and webhooks is published.
    const key = (await (await fetch(`${SITE}/.well-known/showup-engine.json`)).json()) as { publicKey: string; algorithm: string };
    check("the engine's signing key is published", /^[0-9a-f]{64}$/.test(key.publicKey) && key.algorithm === "ed25519");
    // 5. The site says it is on the test network.
    const net = (await (await fetch(`${SITE}/api/network`)).json()) as { label: string };
    check("the site names the network", net.label === "CKB testnet");
  } catch (error) {
    check("the live checks could run", false, String(error).slice(0, 120));
  }
}

const failed = results.filter((r) => !r.ok).length;
console.log(failed === 0 ? `All ${results.length} checks passed` : `${failed} of ${results.length} checks failed`);
process.exit(failed === 0 ? 0 : 1);
