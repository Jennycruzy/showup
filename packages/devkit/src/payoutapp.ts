// No-show money paid to the people who came, in real browsers on the test network, at an event of ours (OURS host wallet on the server).
// Some guests lock and never come; some come and their phone then goes to sleep (page closed); the rest stay open.
//   GUESTS=10 CAME=6 ASLEEP=2 ADMIN_KEY=... HOST_ID=ours-xxxx [SHOTS=/dir] [PEOPLE=/dir] BASE_URL=... tsx src/payoutapp.ts
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { doorLink } from "../../../apps/web/src/app/logic.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const hostId = process.env.HOST_ID ?? "";
if (!admin || !hostId) throw new Error("set ADMIN_KEY and HOST_ID");
const GUESTS = Number(process.env.GUESTS ?? 4);
const CAME = Number(process.env.CAME ?? 3);
const ASLEEP = Number(process.env.ASLEEP ?? 1);
const DEPOSIT = 10;
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
const people = process.env.PEOPLE ?? join(tmpdir(), "people");
mkdirSync(shots, { recursive: true, mode: 0o700 });
mkdirSync(people, { recursive: true, mode: 0o700 });
const out: Record<string, any> = { label: "OURS", guests: GUESTS, came: CAME, asleep: ASLEEP, deposit: DEPOSIT };
const t0 = Date.now();
const mark = (what: string) => {
  const at = Math.round((Date.now() - t0) / 100) / 10;
  out[what] = at;
  console.log(`${String(at).padStart(7)} s  ${what}`);
};
const json = async (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  (await (await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })).json()) as Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const phone = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };

const stamp = Date.now().toString(36);
const eventId = `payout-${stamp}`;
const startAt = Date.now() + Number(process.env.LEAD_MIN ?? 10 + GUESTS * 2.5) * 60_000;
const GRACE_MIN = 5;
const made = await json(`/api/admin/ours/hosts/${hostId}/events`, { id: eventId, title: "Sharing no-show money", place: "Test room", start: startAt, spots: GUESTS + 2, deposit: DEPOSIT, graceMin: GRACE_MIN, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 60, noShowTo: "half", label: "OURS" }, { "x-admin-key": admin });
if (made.error) throw new Error(String(made.message));
out.event = eventId;
mark("event made");

const browser: Browser = await chromium.launch();
interface Guest {
  n: number;
  context: BrowserContext;
  page: Page;
  rsvp?: string;
  file: string;
}
const guests: Guest[] = [];
const save = async (g: Guest) => {
  await g.context.storageState({ path: g.file, indexedDB: true }).catch(() => undefined);
  try {
    chmodSync(g.file, 0o600);
  } catch {
    /* not written */
  }
};

// The wallets live only in these browsers: their state is saved every few seconds, so a stopped run never strands test money.
const saver = setInterval(() => void Promise.all(guests.map((g) => save(g))), 10_000);
// A page that shows "Try again" (the network was busy) is asked to try again, as a person would.
const retrier = setInterval(() => void Promise.all(guests.map((g) => g.page.getByRole("button", { name: "Try again" }).click({ timeout: 1000 }).catch(() => undefined))), 20_000);
// What each page says, every 30 seconds, so a stuck wallet is visible.
const watcher = setInterval(() => void Promise.all(guests.map(async (g) => console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(6)} s  guest ${g.n}: ${(await g.page.locator("main").innerText().catch(() => "?")).replace(/\n+/g, " | ").slice(0, 110)}`))), 30_000);
try {
  // Everyone locks (a few at a time, to keep the machine usable).
  const lockOne = async (n: number) => {
    const context = await browser.newContext(phone);
    const page = await context.newPage();
    const g: Guest = { n, context, page, file: join(people, `payoutapp-${stamp}-g${n}.json`) };
    guests.push(g);
    await page.goto(`${base}/e/${eventId}`);
    await page.getByRole("button", { name: "Hold my spot" }).click();
    await page.getByLabel("PIN").fill("123456");
    await page.getByRole("button", { name: "Make my wallet" }).click();
    await page.getByText("Locked, not spent").first().waitFor({ timeout: 900_000 });
    g.rsvp = page.url().split("/").pop()!.split("?")[0];
    await save(g);
  };
  const batch = Number(process.env.LOCK_BATCH ?? 2);
  for (let i = 0; i < GUESTS; i += batch) await Promise.all(Array.from({ length: Math.min(batch, GUESTS - i) }, (_, k) => lockOne(i + k)));
  mark("all guests locked");

  // The door opens an hour before the start; wait for the start so the grace time is the real one.
  while (Date.now() < startAt) await sleep(2000);
  mark("the event starts");
  const graceEnd = startAt + GRACE_MIN * 60_000;
  out.grace_end_at_s = Math.round((graceEnd - t0) / 100) / 10;

  // Those who came check in.
  const came = guests.slice(0, CAME);
  await Promise.all(
    came.map(async (g) => {
      const pass = (await json(`/api/ours/events/${eventId}/door`)) as { event: string; t: number; sig: string };
      await g.page.goto(doorLink(base, pass));
      await g.page.getByLabel("PIN").fill("123456");
      await g.page.getByRole("button", { name: "Open my wallet" }).click();
      await g.page.getByText(/Released\. 10 CKB is back/).waitFor({ timeout: 240_000 });
      await g.page.locator("#share").waitFor({ timeout: 240_000 });
      await save(g);
    }),
  );
  mark("everyone who came checked in and handed over their ready invoices");

  // Some phones go to sleep.
  const asleep = came.slice(0, ASLEEP);
  for (const g of asleep) await g.page.close();
  mark("some phones went to sleep");
  const awake = came.slice(ASLEEP);

  // Grace ends: the no-shows' deposits are paid to the host and shared.
  while (Date.now() < graceEnd) await sleep(1000);
  mark("grace time ends");
  let split: Record<string, any> = {};
  for (let i = 0; i < 300; i++) {
    split = await json(`/api/events/${eventId}/payouts`);
    if (split.planned && split.owed === 0 && split.promised > 0) break;
    await sleep(1000);
  }
  out.split = split;
  out.seconds_from_grace_end_to_every_payment_sent = Math.round((Date.now() - graceEnd) / 100) / 10;
  mark("every payment is sent");
  out.attendee_share_each = split.each;

  // Those whose phones stayed open see the money.
  for (const g of awake) {
    await g.page.getByText(/You came\. \+\d+ CKB/).waitFor({ timeout: 180_000 });
  }
  out.seconds_from_grace_end_to_awake_guests_paid = Math.round((Date.now() - graceEnd) / 100) / 10;
  mark("awake guests see their share");
  if (awake[0]) await awake[0].page.screenshot({ path: join(shots, "payout-1-awake.png"), fullPage: true });

  // The sleepers wake and take what was held for them.
  const wokeAt = Date.now();
  await Promise.all(
    asleep.map(async (g) => {
      const context = await browser.newContext({ ...phone, storageState: g.file });
      const page = await context.newPage();
      g.context = context;
      g.page = page;
      await page.goto(`${base}/app/lock/${g.rsvp}`);
      await page.getByRole("button", { name: "Open my wallet" }).click();
      await page.getByLabel("PIN").fill("123456");
      await page.getByRole("button", { name: "Open my wallet" }).click();
      await page.getByText(/You came\. \+\d+ CKB/).waitFor({ timeout: 240_000 });
      await save(g);
    }),
  );
  out.seconds_from_waking_to_share_received = Math.round((Date.now() - wokeAt) / 100) / 10;
  mark("sleeping guests woke and received their share");
  if (asleep[0]) await asleep[0].page.screenshot({ path: join(shots, "payout-2-woke.png"), fullPage: true });

  // What the engine and the host's page say at the end.
  await sleep(5000);
  out.final_split = await json(`/api/events/${eventId}/payouts`);
  out.host_record = (await json(`/api/hosts/${hostId}/public`)).splits;
  console.log(JSON.stringify(out));
} finally {
  clearInterval(saver);
  clearInterval(watcher);
  clearInterval(retrier);
  for (const g of guests) await save(g);
  const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "payout-testnet.json"), JSON.stringify(out, null, 2));
  await browser.close();
}
process.exit(0);
