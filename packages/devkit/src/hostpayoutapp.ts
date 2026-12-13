// A host whose wallet is closed when the grace time ends: the guests see what they are owed, and the money arrives when the host opens
// the app. Real browsers on the test network. The guests use ready test wallets, so only the host's own wallet takes minutes to make.
//   [SHOTS=/dir] [PEOPLE=/dir] BASE_URL=... tsx src/hostpayoutapp.ts
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
const people = process.env.PEOPLE ?? join(tmpdir(), "people");
mkdirSync(shots, { recursive: true, mode: 0o700 });
mkdirSync(people, { recursive: true, mode: 0o700 });
const out: Record<string, any> = { label: "PUBLIC (host made through the public host screens by our test run)", deposit: 10, came: 2, noshow: 1 };
const t0 = Date.now();
const mark = (what: string) => {
  out[what] = Math.round((Date.now() - t0) / 100) / 10;
  console.log(`${String(out[what]).padStart(7)} s  ${what}`);
};
const json = async (path: string) => (await (await fetch(`${base}${path}`)).json()) as Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const phone = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
const stamp = Date.now().toString(36);
const browser = await chromium.launch();
const contexts: { name: string; context: BrowserContext }[] = [];
const newContext = async (name: string, state?: string) => {
  const context = await browser.newContext({ ...phone, ...(state ? { storageState: state } : {}) });
  contexts.push({ name, context });
  return context;
};
const stateFile = (name: string) => join(people, `hostpayout-${stamp}-${name}.json`);
const save = async () => {
  for (const { name, context } of contexts) {
    await context.storageState({ path: stateFile(name), indexedDB: true }).catch(() => undefined);
    try {
      chmodSync(stateFile(name), 0o600);
    } catch {
      /* not written */
    }
  }
};
const saver = setInterval(() => void save(), 15_000);

async function guest(name: string, event: string): Promise<Page> {
  const context = await newContext(name);
  const page = await context.newPage();
  await page.goto(`${base}/e/${event}`);
  await page.getByRole("button", { name: "Hold my spot" }).click();
  await page.getByLabel("PIN").fill("123456");
  await page.getByRole("button", { name: "Use a ready test wallet" }).click({ timeout: 30_000 });
  await page.getByText("Locked, not spent").first().waitFor({ timeout: 300_000 });
  return page;
}

try {
  const hostCtx = await newContext("host");
  let host = await hostCtx.newPage();
  await host.goto(`${base}/app/host/new`);
  await host.getByLabel("PIN").fill("123456");
  await host.getByRole("button", { name: "Make my wallet" }).click();
  await host.getByLabel("Your name or group").fill("Host with a closed wallet");
  await host.getByLabel("Event title").fill("Closed wallet payout");
  const start = new Date(Date.now() + 14 * 60_000);
  await host.getByLabel("Starts").fill(new Date(start.getTime() - start.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  await host.getByLabel("Spots").fill("6");
  await host.getByLabel("Deposit (CKB, test money)").fill("10");
  await host.getByLabel("Grace time after the start (minutes)").fill("5");
  await host.getByLabel("Free cancel until (hours before the start)").fill("0");
  await host.getByLabel("Lock closes (minutes before the start)").fill("1");
  await host.getByLabel("Door opens (minutes before the start)").fill("20");
  await host.getByRole("button", { name: "Make the event" }).click();
  await host.getByText("Your wallet is open").first().waitFor({ timeout: 600_000 });
  mark("host made the event, wallet open");
  const event = decodeURIComponent(new URL(host.url()).pathname.split("/").pop()!);
  out.event = event;
  const startAt = (await json(`/api/events/${event}`)).start as number;
  const door = await hostCtx.newPage();
  await door.goto(`${base}/app/host/${event}/door`);
  await door.getByLabel("PIN").fill("123456");
  await door.getByRole("button", { name: "Open my wallet" }).click();
  await door.locator("#qr[data-link]").waitFor({ timeout: 300_000 });
  mark("door screen open");

  // Three guests lock with ready test wallets.
  const [a, b, c] = await Promise.all(["a", "b", "c"].map((n) => guest(n, event)));
  mark("three guests locked");
  while (Date.now() < startAt) await sleep(2000);
  mark("the event starts");

  // Two come.
  for (const g of [a!, b!]) {
    const link = await door.locator("#qr").getAttribute("data-link");
    await g.goto(link!);
    await g.getByLabel("PIN").fill("123456");
    await g.getByRole("button", { name: "Open my wallet" }).click();
    await g.getByText(/Released\. 10 CKB is back/).waitFor({ timeout: 240_000 });
    await g.locator("#share").waitFor({ timeout: 240_000 });
  }
  mark("two guests checked in and handed over their ready invoices");
  void c;

  // The host's wallet closes: both host pages go away before the grace time ends.
  await save();
  await door.close();
  await host.close();
  await hostCtx.close();
  mark("the host's wallet is closed");
  const graceEnd = startAt + 5 * 60_000;
  while (Date.now() < graceEnd + 30_000) await sleep(2000);
  out.while_closed = { payouts: await json(`/api/events/${event}/payouts`) };
  await sleep(4000);
  out.while_closed.guest_a_sees = (await a!.locator("#share").innerText().catch(() => "?")).replace(/\n+/g, " ");
  console.log("while closed:", JSON.stringify(out.while_closed));
  await a!.screenshot({ path: join(shots, "hostpayout-1-owed.png"), fullPage: true });
  mark("grace time ended with the host's wallet closed");

  // The host opens the app again.
  const reopened = Date.now();
  const hostCtx2 = await newContext("host-again", stateFile("host"));
  host = await hostCtx2.newPage();
  await host.goto(`${base}/app/host/${event}`);
  await host.getByLabel("PIN").fill("123456");
  await host.getByRole("button", { name: "Open my wallet" }).click();
  for (let i = 0; i < 300; i++) {
    const p = await json(`/api/events/${event}/payouts`);
    if (p.planned && p.owed === 0 && p.promised > 0) {
      out.after_open = p;
      break;
    }
    await sleep(1000);
  }
  out.seconds_from_opening_the_app_to_every_payment_sent = Math.round((Date.now() - reopened) / 100) / 10;
  mark("every payment is sent");
  for (const g of [a!, b!]) await g.getByText(/You came\. \+\d+ CKB/).waitFor({ timeout: 240_000 });
  out.seconds_from_opening_the_app_to_guests_seeing_their_share = Math.round((Date.now() - reopened) / 100) / 10;
  mark("both guests see their share");
  await a!.screenshot({ path: join(shots, "hostpayout-2-paid.png"), fullPage: true });
  out.host_record = (await json(`/api/hosts/${(await json(`/api/events/${event}`)).host.id}/public`)).splits;
  console.log(JSON.stringify(out));
} finally {
  clearInterval(saver);
  await save();
  const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "hostpayout-testnet.json"), JSON.stringify(out, null, 2));
  await browser.close();
}
process.exit(0);
