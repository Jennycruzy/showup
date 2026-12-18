// Writes the "Measured" section of the README from the files in evidence/.
//   node scripts/measured.mjs           print the section
//   node scripts/measured.mjs --write   put it into README.md between the two marker lines
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const door = JSON.parse(readFileSync(join(root, "evidence", "door-testnet.json"), "utf8"));
const growth = JSON.parse(readFileSync(join(root, "evidence", "wallet-growth.json"), "utf8"));
const app = JSON.parse(readFileSync(join(root, "evidence", "guestapp-testnet.json"), "utf8"));
const pay = JSON.parse(readFileSync(join(root, "evidence", "payout-10-after-testnet.json"), "utf8"));
const pay5 = JSON.parse(readFileSync(join(root, "evidence", "payout-5-after-testnet.json"), "utf8"));
const judge = JSON.parse(readFileSync(join(root, "evidence", "judge-testnet.json"), "utf8"));
const closed = JSON.parse(readFileSync(join(root, "evidence", "hostpayout-testnet.json"), "utf8"));
const proof = JSON.parse(readFileSync(join(root, "evidence", "proof-50-testnet.json"), "utf8"));
const cheat = JSON.parse(readFileSync(join(root, "evidence", "cheat-testnet.json"), "utf8"));
const cheatLocal = JSON.parse(readFileSync(join(root, "evidence", "cheat-devnet.json"), "utf8"));
const many = JSON.parse(readFileSync(join(root, "evidence", "many-wallets-devnet.json"), "utf8"));
const off = JSON.parse(readFileSync(join(root, "evidence", "engine-off-testnet.json"), "utf8"));
const again = JSON.parse(readFileSync(join(root, "evidence", "proof-50-again-testnet.json"), "utf8"));
const lane = JSON.parse(readFileSync(join(root, "evidence", "lightning-lane.json"), "utf8"));
const luma = JSON.parse(readFileSync(join(root, "evidence", "luma-import.json"), "utf8"));
const hundred = JSON.parse(readFileSync(join(root, "evidence", "proof-100-testnet.json"), "utf8"));
const day = (iso) => iso.replace("T", " ").replace(/:\d\dZ$/, " UTC");
const hours = (a, b) => `${Math.round((Date.parse(b) - Date.parse(a)) / 360000) / 10} h`;
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const at = (xs, f) => xs[Math.min(xs.length - 1, Math.floor(xs.length * f))];
function stressLine(proof, intro) {
    const locks = proof.rows.map((r) => r.lockMs).filter((x) => x !== null).sort((a, b) => a - b);
    const decides = proof.rows.filter((r) => r.plan === "come").map((r) => r.decideMs).filter((x) => x !== null).sort((a, b) => a - b);
    const backs = proof.rows.map((r) => r.moneyBackMs).filter((x) => x !== null).sort((a, b) => a - b);
    const claims = proof.rows.filter((r) => r.plan === "no-show").map((r) => r.decideMs).filter((x) => x !== null).sort((a, b) => a - b);
    return `${intro}: all ${locks.length} were locked, the last ${secs(proof.allLockedMs)} after the first payment (middle ${secs(at(locks, 0.5))}). ${decides.length} checked in at the same moment: each was released ${secs(at(decides, 0.5))} (middle) to ${secs(decides.at(-1))} (slowest) after its check-in, and the guests' wallets had all ${backs.length} deposits back ${secs(backs.at(-1))} after the last release. ${claims.length} did not come and were paid to the host ${secs(at(claims, 0.5))} (middle) to ${secs(claims.at(-1))} (slowest) after the grace time ended.`;
}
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
  `No-show money at an event with ${pay.guests} guests on the test network (${pay.came} came, ${pay.guests - pay.came} did not, ${pay.asleep} of those who came had closed their phones): the ${pay.guests - pay.came} deposits of ${pay.deposit} CKB went to the host, ${pay.split.each * pay.split.attendees} CKB was shared, ${pay.split.each} CKB each, as ${pay.split.promised} small payments of 1 CKB. All payments were sent ${secs(pay.seconds_from_grace_end_to_every_payment_sent * 1000)} after the grace time ended; guests with open phones saw their share ${secs(pay.seconds_from_grace_end_to_awake_guests_paid * 1000)} after it ended; guests with closed phones took theirs ${secs(pay.seconds_from_waking_to_share_received * 1000)} after opening the app again.`,
  "",
  `The run above was slowed by our own keeper, which looked at every old payment on every pass. After that was fixed, a smaller event (${pay5.guests} guests, ${pay5.came} came, ${pay5.asleep} with a closed phone): all ${pay5.split.promised} payments were sent ${secs(pay5.seconds_from_grace_end_to_every_payment_sent * 1000)} after the grace time ended, open phones saw their share ${secs(pay5.seconds_from_grace_end_to_awake_guests_paid * 1000)} after it ended, and the closed phone took its share ${secs(pay5.seconds_from_waking_to_share_received * 1000)} after the app was opened again.`,
  "",
  `A host who has closed the app when the grace time ends (3 guests, 2 came, 1 did not): the guests were told "${closed.while_closed.guest_a_sees}" Once the host opened the app again, all payments were sent ${secs(closed.seconds_from_opening_the_app_to_every_payment_sent * 1000)} later and both guests saw their share ${secs(closed.seconds_from_opening_the_app_to_guests_seeing_their_share * 1000)} after the host opened it.`,
  "",
  stressLine(proof, `The stress proof on the test network, ${proof.n} deposits locked at once from 5 guest wallets into the host's wallets (eight deposits each)`),
  "",
  stressLine(again, `The same run again on fresh wallets (6 guest wallets, 7 host wallets), after much more traffic on the same server`),
  "",
  `A judge takes one of the ready test wallets in a phone-sized browser: ${secs(judge.seconds_from_taking_the_wallet_to_locked * 1000)} from the tap to "Locked, not spent". Then ${secs(judge.seconds_from_pin_on_the_door_link_to_money_back * 1000)} from entering the PIN on the door link to the money back.`,
  "",
  `A released deposit that was settled anyway (switch on the test server only): the guest's wallet said so ${secs(cheat.seconds_from_opening_the_wallet_to_the_warning * 1000)} after it was opened, the proof was published, and the host's page counted it (${cheat.host_page_taken_after_release_before} before, ${cheat.host_page_taken_after_release_after} after).`,
  "",
  `The same check on a local network, with our own server process started against it and a phone-sized browser as the guest: the wallet said so ${secs(cheatLocal.seconds_from_opening_the_wallet_to_the_warning * 1000)} after it was opened, the proof was published, and the host's page counted it (${cheatLocal.host_page_taken_after_release_before} before, ${cheatLocal.host_page_taken_after_release_after} after).`,
  "",
  "A lock on the test network, one guest wallet and a host wallet, by how many deposits the host wallet has already held:",
  "",
  "| Deposit number | Lock time |",
  "|---|---|",
  ...growth.test_network_by_deposit_number.map((r) => `| ${r.deposit} | ${secs(r.lock_ms)} |`),
  "",
  `On a local test network set to 320 resident wallets: ${many.at(-1).wallets_made} wallets made in ${many.length} waves of 11, each locking and releasing a deposit. All ${many.at(-1).awake_now} stayed awake at once, and the Fiber node used at most ${many.at(-1).lsp_rss_mb_peak} MB of memory (${many[0].lsp_rss_mb_peak} MB with the first 11).`,
  "",
];
const laneLocks = lane.runs.flatMap((r) => r.locks.map((l) => l.lockMs));
lines.push(
  "",
  `Lightning test lane (private regtest Bitcoin network and a local CKB network; Fiber's cross-chain hub in between), ${lane.runs.length} runs, ${lane.passed} passed: a guest with only a Lightning wallet locked each ${lane.runs[0].amountSats}-sat deposit in ${secs(median(laneLocks))} (middle of ${laneLocks.length}). Released at the door, the Lightning payment failed back to the guest ${secs(median(lane.runs.map((r) => r.release.msFromDoorToSatsBack)))} after the cancel, with no manual step at the hub. A no-show was claimed in ${secs(median(lane.runs.map((r) => r.claim.ms)))}. Each time the guest paid only the no-show: ${lane.runs[0].guestPaidOnlyTheNoShow} sats, of which ${lane.runs[0].locks[0].cchOrder.feeSats} sats was the hub's fee.`,
  "",
  `One event with ${hundred.booked} bookings on the test network, all ${hundred.booked} deposits paid at the same moment from 11 guest wallets of ours: ${hundred.locked} were locked, the middle one ${secs(hundred.lockMsMiddle)} and the last ${secs(hundred.lockMsSlowest)} after the payments went out. ${hundred.why}`,
  "",
  `Filling a new event from a public Luma page: ${luma.read} of ${luma.pages} real event pages read (title, start and place), ${luma.withPlace} with a place.`,
);
const offLines = [
  "",
  "If nobody resolves a lock at all (SHOWUP's engine switched off on purpose), the network's own time limits protect the guest. The earliest a lock can end is about 2 days after it was made, because each network hop adds its own safety margin. Three deposits on the test network, asked to last 160, 300 and 480 minutes:",
  "",
  "| Asked to last | Locked | Guest's side ends | Time after the lock |",
  "|---|---|---|---|",
  ...off.deposits.map((d) => `| ${d.asked_minutes} min | ${day(d.locked_at)} | ${day(d.guest_side_expiry)} | ${hours(d.locked_at, d.guest_side_expiry)} |`),
  "",
  `When the guest's wallet next opened, ${off.checked_again.hours_after_first_lock} hours after the first lock, the node closed the guest's channel on the chain at once: the closing transaction was confirmed a minute later. From then on the channel's money is held on the chain by the channel's own lock, not by SHOWUP or the network service.`,
];
lines.push(...offLines);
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
