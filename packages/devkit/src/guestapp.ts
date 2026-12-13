// The hosted guest app in a real headless browser, on the test network, at phone width and at desktop width:
// hold a spot, make a wallet, lock the deposit, scan the host's door code, get the money back.
//   ADMIN_KEY=... HOST_ID=ours-xxxx [SHOTS=/dir] [PEOPLE=/dir] BASE_URL=... tsx src/guestapp.ts
// The wallet lives only in the browser, so after every run its state (key included) is saved under PEOPLE (mode 600) and can be swept.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { doorLink } from "../../../apps/web/src/app/logic.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const hostId = process.env.HOST_ID ?? "";
if (!admin || !hostId) throw new Error("set ADMIN_KEY and HOST_ID");
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
const people = process.env.PEOPLE ?? join(tmpdir(), "people");
mkdirSync(shots, { recursive: true, mode: 0o700 });
mkdirSync(people, { recursive: true, mode: 0o700 });

const profiles = [
  { name: "phone", viewport: { width: 390, height: 800 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36", isMobile: true, hasTouch: true },
  { name: "desktop", viewport: { width: 1280, height: 800 }, userAgent: undefined, isMobile: false, hasTouch: false },
] as const;

const browser = await chromium.launch();
const evidence: Record<string, unknown>[] = [];

for (const p of profiles) {
  const out: Record<string, unknown> = { profile: p.name, width: p.viewport.width, label: "OURS" };
  const t0 = Date.now();
  const mark = (what: string) => {
    const at = Math.round((Date.now() - t0) / 100) / 10;
    out[what] = at;
    console.log(`${p.name.padEnd(7)} ${String(at).padStart(6)} s  ${what}`);
  };
  const eventId = `g3-${p.name}-${Date.now().toString(36)}`;
  const made = await fetch(`${base}/api/admin/ours/hosts/${hostId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-key": admin },
    body: JSON.stringify({ id: eventId, title: `Check on a ${p.name}`, place: "Test room", start: Date.now() + 25 * 60_000, spots: 5, deposit: 10, graceMin: 10, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 40, label: "OURS" }),
  }).then((r) => r.json() as Promise<Record<string, any>>);
  if (made.error) throw new Error(String(made.message));
  mark("event made");

  const context: BrowserContext = await browser.newContext({ viewport: p.viewport, userAgent: p.userAgent, isMobile: p.isMobile, hasTouch: p.hasTouch });
  const saveState = async () => {
    const file = join(people, `guestapp-${eventId}.json`);
    await context.storageState({ path: file, indexedDB: true }).catch(() => undefined);
    chmodSync(file, 0o600);
  };
  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => console.log("page error:", e.message));
    const shot = (name: string, target = page) => target.screenshot({ path: join(shots, `${p.name}-${name}.png`), fullPage: true });
    const text = () => page.locator("main").innerText();

    await page.goto(`${base}/e/${eventId}`);
    await page.getByRole("button", { name: "Hold my spot" }).waitFor();
    await shot("1-event");
    await page.getByRole("button", { name: "Hold my spot" }).click();
    mark("spot held");
    await page.getByLabel("PIN").fill("123456");
    await shot("2-pin");
    await page.getByRole("button", { name: "Make my wallet" }).click();
    mark("wallet made");
    await page.getByText("Locked, not spent").first().waitFor({ timeout: 600_000 });
    mark("locked, not spent");
    await shot("3-locked");
    out.locked_screen = await text();
    await saveState();

    const door = await context.newPage();
    await door.goto(`${base}/app/host/${eventId}/door`);
    await door.locator("#qr svg").waitFor({ timeout: 30_000 });
    await shot("4-door", door);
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
      await shot("5-failed");
      console.log("the screen says:\n" + (await text()));
      throw error;
    }
    out.pin_to_money_back_s = Math.round((Date.now() - scanned) / 100) / 10;
    mark("released, money back");
    await shot("5-released");
    out.released_screen = await text();
    console.log(out.released_screen);
    evidence.push(out);
  } finally {
    await saveState();
    await context.close();
  }
}
await browser.close();
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
const publicRows = evidence.map(({ locked_screen, released_screen, ...row }) => row);
writeFileSync(join(dir, "guestapp-testnet.json"), JSON.stringify(publicRows, null, 2));
process.exit(0);
