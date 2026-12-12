// Writes the "Measured" section of the README from the files in evidence/.
//   node scripts/measured.mjs           print the section
//   node scripts/measured.mjs --write   put it into README.md between the two marker lines
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const door = JSON.parse(readFileSync(join(root, "evidence", "door-testnet.json"), "utf8"));
const growth = JSON.parse(readFileSync(join(root, "evidence", "wallet-growth.json"), "utf8"));
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const lines = [
  "Measured on the CKB test network, three guests in a row, host wallet and guest wallets open:",
  "",
  "| Step | Time |",
  "|---|---|",
  `| The check-in is answered with the decision and a signed notice | ${secs(Math.min(...door.map((r) => r.answered_ms)))} to ${secs(Math.max(...door.map((r) => r.answered_ms)))} |`,
  `| The deposit shows "Released" | ${secs(Math.min(...door.map((r) => r.released_state_ms)))} to ${secs(Math.max(...door.map((r) => r.released_state_ms)))} (middle: ${secs(median(door.map((r) => r.released_state_ms)))}) |`,
  `| The money is back in the guest's wallet | ${secs(Math.min(...door.map((r) => r.total_ms)))} to ${secs(Math.max(...door.map((r) => r.total_ms)))} (middle: ${secs(median(door.map((r) => r.total_ms)))}) |`,
  "",
  "A lock on the test network, one guest wallet and a host wallet, by how many deposits the host wallet has already held:",
  "",
  "| Deposit number | Lock time |",
  "|---|---|",
  ...growth.test_network_by_deposit_number.map((r) => `| ${r.deposit} | ${secs(r.lock_ms)} |`),
];
const section = lines.join("\n");
if (process.argv.includes("--write")) {
  const path = join(root, "README.md");
  const text = readFileSync(path, "utf8");
  const start = "<!-- measured:start -->";
  const end = "<!-- measured:end -->";
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a < 0 || b < a) throw new Error("README.md has no measured section markers");
  writeFileSync(path, `${text.slice(0, a + start.length)}\n${section}\n${text.slice(b)}`);
} else console.log(section);
