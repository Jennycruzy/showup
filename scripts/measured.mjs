// Writes the "Measured" section of the README from the files in evidence/.
//   node scripts/measured.mjs           print the section
//   node scripts/measured.mjs --write   put it into README.md between the two marker lines
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const door = JSON.parse(readFileSync(join(root, "evidence", "door-testnet.json"), "utf8"));
const growth = JSON.parse(readFileSync(join(root, "evidence", "wallet-growth.json"), "utf8"));
const app = JSON.parse(readFileSync(join(root, "evidence", "guestapp-testnet.json"), "utf8"));
const off = JSON.parse(readFileSync(join(root, "evidence", "engine-off-testnet.json"), "utf8"));
const day = (iso) => iso.replace("T", " ").replace(/:\d\dZ$/, " UTC");
const hours = (a, b) => `${Math.round((Date.parse(b) - Date.parse(a)) / 360000) / 10} h`;
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const stat = (xs) => `${secs(median(xs))} (fastest ${secs(Math.min(...xs))}, slowest ${secs(Math.max(...xs))})`;
const lines = [
  `Measured on the CKB test network, ${door.length} check-ins one after another, host wallet and guest wallets open:`,
  "",
  "| Step | Middle value |",
  "|---|---|",
  `| The check-in is answered with the decision and a signed notice | ${stat(door.map((r) => r.answered_ms))} |`,
  `| The deposit shows "Released" | ${stat(door.map((r) => r.released_state_ms))} |`,
  `| The money is back in the guest's wallet | ${stat(door.map((r) => r.total_ms))} |`,
  "",
  ...app.flatMap((r) => [
    `In a ${r.profile}-sized browser (${r.width} px) on the hosted app (one run): ${secs((r["locked, not spent"] - r["wallet made"]) * 1000)} from choosing a PIN to "Locked, not spent", including test coins and setting up the wallet; ${secs(r.pin_to_money_back_s * 1000)} from entering the PIN on the door link to the money back, including opening the wallet again.`,
    "",
  ]),
  "A lock on the test network, one guest wallet and a host wallet, by how many deposits the host wallet has already held:",
  "",
  "| Deposit number | Lock time |",
  "|---|---|",
  ...growth.test_network_by_deposit_number.map((r) => `| ${r.deposit} | ${secs(r.lock_ms)} |`),
  "",
  "A lock that nobody resolves does not come back sooner than about 2 days after it was made, because each network hop adds its own safety margin. Three deposits on the test network, asked to last 160, 300 and 480 minutes:",
  "",
  "| Asked to last | Locked | Guest's side ends | Time after the lock | Back with the guest |",
  "|---|---|---|---|---|",
  ...off.deposits.map((d) => `| ${d.asked_minutes} min | ${day(d.locked_at)} | ${day(d.guest_side_expiry)} | ${hours(d.locked_at, d.guest_side_expiry)} | ${d.back_with_guest_at ? day(d.back_with_guest_at) : "not yet"} |`),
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
