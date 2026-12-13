// The host's side of the hosted app, with two real browsers on the test network:
// a host makes an event and keeps the door screen open; one guest checks in with the door code, another is marked Arrived.
//   [SHOTS=/dir] [PEOPLE=/dir] BASE_URL=... tsx src/hostapp.ts
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
const people = process.env.PEOPLE ?? join(tmpdir(), "people");
mkdirSync(shots, { recursive: true, mode: 0o700 });
mkdirSync(people, { recursive: true, mode: 0o700 });
const out: Record<string, unknown> = { label: "PUBLIC (made through the public host screens by our test run)" };
const t0 = Date.now();
const mark = (what: string) => {
  const at = Math.round((Date.now() - t0) / 100) / 10;
  out[what] = at;
  console.log(`${String(at).padStart(6)} s  ${what}`);
};
const phone = { viewport: { width: 390, height: 800 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36", isMobile: true, hasTouch: true };
const browser = await chromium.launch();
const contexts: { name: string; context: BrowserContext }[] = [];
const newContext = async (name: string) => {
  const context = await browser.newContext(phone);
  contexts.push({ name, context });
  return context;
};
const save = async () => {
  for (const { name, context } of contexts) {
    const file = join(people, `hostapp-${name}-${stamp}.json`);
    await context.storageState({ path: file, indexedDB: true }).catch(() => undefined);
    try {
      chmodSync(file, 0o600);
    } catch {
      /* not written */
    }
  }
};
const stamp = Date.now().toString(36);
const shot = (page: Page, name: string) => page.screenshot({ path: join(shots, `host-${name}.png`), fullPage: true });

async function guestLocks(context: BrowserContext, event: string, label: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`${label} page error:`, e.message));
  await page.goto(`${base}/e/${event}`);
  await page.getByRole("button", { name: "Hold my spot" }).click();
  await page.getByLabel("PIN").fill("123456");
  await page.getByRole("button", { name: "Make my wallet" }).click();
  await page.getByText("Locked, not spent").first().waitFor({ timeout: 600_000 });
  return page;
}

try {
  // The host: a new wallet, a new event.
  const hostCtx = await newContext("host");
  const host = await hostCtx.newPage();
  host.on("pageerror", (e) => console.log("host page error:", e.message));
  await host.goto(`${base}/app/host/new`);
  await host.getByLabel("PIN").fill("123456");
  await shot(host, "1-pin");
  await host.getByRole("button", { name: "Make my wallet" }).click();
  await host.getByLabel("Your name or group").fill("Test host");
  await host.getByLabel("Event title").fill("Host side check");
  await host.getByLabel("Place").fill("Test room");
  const start = new Date(Date.now() + 40 * 60_000);
  await host.getByLabel("Starts").fill(new Date(start.getTime() - start.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  await host.getByLabel("Spots").fill("5");
  await host.getByLabel("Deposit (CKB, test money)").fill("10");
  await host.getByLabel("Grace time after the start (minutes)").fill("30");
  await host.getByLabel("Free cancel until (hours before the start)").fill("0");
  await host.getByLabel("Lock closes (minutes before the start)").fill("5");
  await host.getByLabel("Door opens (minutes before the start)").fill("60");
  await shot(host, "2-form");
  await host.getByRole("button", { name: "Make the event" }).click();
  await host.getByText("Your wallet is open").first().waitFor({ timeout: 600_000 });
  mark("event made, host wallet open");
  await shot(host, "3-list-empty");
  const event = decodeURIComponent(new URL(host.url()).pathname.split("/").pop()!);
  out.event = event;

  // The door screen is a second page of the host's browser; it keeps the wallet round running too.
  const door = await hostCtx.newPage();
  await door.goto(`${base}/app/host/${event}/door`);
  await door.getByLabel("PIN").fill("123456");
  await door.getByRole("button", { name: "Open my wallet" }).click();
  await door.locator("#qr[data-link]").waitFor({ timeout: 300_000 });
  await shot(door, "4-door");
  mark("door code on screen");

  // Guest one locks and checks in with the door code.
  const guest1 = await newContext("guest1");
  const g1 = await guestLocks(guest1, event, "guest1");
  mark("guest 1 locked");
  await host.getByText("Locked, not spent").first().waitFor({ timeout: 60_000 });
  await shot(host, "5-list-locked");
  mark("host sees guest 1 locked");
  const link = await door.locator("#qr").getAttribute("data-link");
  await g1.goto(link!);
  await g1.getByLabel("PIN").fill("123456");
  const scanned = Date.now();
  await g1.getByRole("button", { name: "Open my wallet" }).click();
  await g1.getByText(/Released\. 10 CKB is back/).waitFor({ timeout: 180_000 });
  out.guest1_pin_to_money_back_s = Math.round((Date.now() - scanned) / 100) / 10;
  mark("guest 1 released with the door code");
  await shot(g1, "6-guest-released");

  // Guest two locks; the host taps Arrived.
  const guest2 = await newContext("guest2");
  const g2 = await guestLocks(guest2, event, "guest2");
  mark("guest 2 locked");
  await host.getByRole("button", { name: "Arrived" }).first().waitFor({ timeout: 60_000 });
  await shot(host, "7-list-two");
  const tapped = Date.now();
  await host.getByRole("button", { name: "Arrived" }).first().click();
  await g2.getByText(/Released\. 10 CKB is back/).waitFor({ timeout: 180_000 });
  out.arrived_tap_to_released_page_s = Math.round((Date.now() - tapped) / 100) / 10;
  mark("guest 2 released after Arrived");
  await shot(g2, "8-guest2-released");
  await host.locator("#list").getByText("Released").nth(1).waitFor({ timeout: 30_000 });
  await shot(host, "9-list-done");
  out.host_list_after = (await host.locator("#list").innerText()).replace(/\n+/g, " | ");
  console.log(out.host_list_after);
} finally {
  await save();
  const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "hostapp-testnet.json"), JSON.stringify(out, null, 2));
  await browser.close();
}
process.exit(0);
