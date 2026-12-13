// The hosted guest app in a real headless phone-sized browser, on the test network:
// hold a spot, make a wallet, lock the deposit, scan the host's door code, get the money back.
//   ADMIN_KEY=... HOST_ID=ours-xxxx BASE_URL=... tsx src/guestapp.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { doorLink } from "../../../apps/web/src/app/logic.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const hostId = process.env.HOST_ID ?? "";
if (!admin || !hostId) throw new Error("set ADMIN_KEY and HOST_ID");
const out: Record<string, unknown> = {};
const mark = (what: string) => {
  const at = Math.round((Date.now() - t0) / 100) / 10;
  out[what] = at;
  console.log(`${String(at).padStart(6)} s  ${what}`);
};
const t0 = Date.now();

const eventId = `g3-${Date.now().toString(36)}`;
const made = await fetch(`${base}/api/admin/ours/hosts/${hostId}/events`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-admin-key": admin },
  body: JSON.stringify({ id: eventId, title: "Phone check", start: Date.now() + 25 * 60_000, spots: 5, deposit: 10, graceMin: 10, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 40, label: "OURS" }),
}).then((r) => r.json() as Promise<Record<string, any>>);
if (made.error) throw new Error(String(made.message));
mark("event made");

const browser = await chromium.launch();
const phone = await browser.newContext({ viewport: { width: 390, height: 800 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36" });
const page = await phone.newPage();
page.on("pageerror", (e) => console.log("page error:", e.message));
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 200)));
const text = () => page.locator("main").innerText();
// The wallet lives only in this browser: on a failure its state is saved (when KEEP_STATE is set) so the test money can be recovered.
process.on("uncaughtException", async (error) => {
  if (process.env.KEEP_STATE) await phone.storageState({ path: process.env.KEEP_STATE, indexedDB: true }).catch(() => undefined);
  console.error(error);
  process.exit(1);
});

await page.goto(`${base}/e/${eventId}`);
await page.getByRole("button", { name: "Hold my spot" }).click();
mark("spot held");
await page.getByLabel("PIN").fill("123456");
await page.getByRole("button", { name: "Make my wallet" }).click();
mark("wallet made");
await page.getByText("Locked, not spent").first().waitFor({ timeout: 600_000 });
mark("locked, not spent");
out.locked_screen = await text();

// The host's door screen: the code the guest scans.
const door = await phone.newPage();
await door.goto(`${base}/app/host/${eventId}/door`);
await door.locator("#qr svg").waitFor({ timeout: 30_000 });
mark("door code on screen");
const pass = (await fetch(`${base}/api/ours/events/${eventId}/door`).then((r) => r.json())) as { event: string; t: number; sig: string };
await door.close();

// A fresh page, as if the phone camera had opened the link: the wallet has to open again with the PIN.
await page.goto(doorLink(base, pass));
await page.getByLabel("PIN").fill("123456");
const scanned = Date.now();
await page.getByRole("button", { name: "Open my wallet" }).click();
try {
  await page.getByText(/Released\. 10 CKB is back/).waitFor({ timeout: 120_000 });
} catch (error) {
  console.log("the screen says:\n" + (await text()));
  throw error;
}
out.pin_to_money_back_s = Math.round((Date.now() - scanned) / 100) / 10;
mark("released, money back");
out.released_screen = await text();
console.log(out.released_screen);
if (process.env.KEEP_STATE) await phone.storageState({ path: process.env.KEEP_STATE, indexedDB: true });
await browser.close();
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "guestapp-testnet.json"), JSON.stringify(out, null, 2));
process.exit(0);
