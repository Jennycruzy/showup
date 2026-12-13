// A judge takes a ready test wallet from the pool and locks a deposit, then checks in and gets the money back. Real browser, test network.
//   ADMIN_KEY=... HOST_ID=ours-xxxx [SHOTS=/dir] [PEOPLE=/dir] BASE_URL=... tsx src/judgeapp.ts
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { doorLink } from "../../../apps/web/src/app/logic.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const hostId = process.env.HOST_ID ?? "";
if (!admin || !hostId) throw new Error("set ADMIN_KEY and HOST_ID");
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
const people = process.env.PEOPLE ?? join(tmpdir(), "people");
mkdirSync(shots, { recursive: true, mode: 0o700 });
mkdirSync(people, { recursive: true, mode: 0o700 });
const out: Record<string, unknown> = { label: "JUDGE" };
const json = async (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  (await (await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })).json()) as Record<string, any>;

out.pool_before = (await json("/api/judge/status")).ready;
const eventId = `judge-${Date.now().toString(36)}`;
const made = await json(`/api/admin/ours/hosts/${hostId}/events`, { id: eventId, title: "Judge path", place: "Test room", start: Date.now() + 25 * 60_000, spots: 5, deposit: 10, graceMin: 10, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 40, label: "JUDGE" }, { "x-admin-key": admin });
if (made.error) throw new Error(String(made.message));

// The host's wallet is made on first use (minutes the first time). It is made before the timed part, as it would be for a real event.
{
  const warm = (await json(`/api/events/${eventId}/rsvp`, { guestRef: "warm-up", label: "OURS" })) as { id: string };
  for (let i = 0; i < 150; i++) {
    const prep = await json(`/api/rsvps/${warm.id}/prepare`, {});
    if (prep.invoice) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  await json(`/api/rsvps/${warm.id}/cancel`, {});
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
const stamp = Date.now().toString(36);
const save = async () => {
  const file = join(people, `judgeapp-${stamp}.json`);
  await context.storageState({ path: file, indexedDB: true }).catch(() => undefined);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* not written */
  }
};
try {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  const laps: string[] = [];
  page.on("console", (m) => {
    if (m.text().startsWith("[timing]")) laps.push(m.text().slice(9));
    else if (m.type() === "error") console.log("console error:", m.text().slice(0, 300));
  });
  await page.goto(`${base}/e/${eventId}`);
  await page.getByRole("button", { name: "Hold my spot" }).click();
  await page.getByLabel("PIN").fill("123456");
  const take = page.getByRole("button", { name: "Use a ready test wallet" });
  await take.waitFor({ timeout: 15_000 });
  await page.screenshot({ path: join(shots, "judge-1-choice.png"), fullPage: true });
  const t0 = Date.now();
  await take.click();
  try {
    await page.getByText("Locked, not spent").first().waitFor({ timeout: 180_000 });
  } catch (error) {
    console.log("the screen says:", (await page.locator("main").innerText()).replace(/\n+/g, " | "));
    console.log("laps:", laps.join(" ; "));
    throw error;
  }
  out.seconds_from_taking_the_wallet_to_locked = Math.round((Date.now() - t0) / 100) / 10;
  console.log("locked after", out.seconds_from_taking_the_wallet_to_locked, "s");
  await page.screenshot({ path: join(shots, "judge-2-locked.png"), fullPage: true });
  await save();
  out.pool_after = (await json("/api/judge/status")).ready;

  const pass = (await json(`/api/ours/events/${eventId}/door`)) as { event: string; t: number; sig: string };
  await page.goto(doorLink(base, pass));
  await page.getByLabel("PIN").fill("123456");
  const opened = Date.now();
  await page.getByRole("button", { name: "Open my wallet" }).click();
  await page.getByText(/Released\. 10 CKB is back/).waitFor({ timeout: 180_000 });
  out.seconds_from_pin_on_the_door_link_to_money_back = Math.round((Date.now() - opened) / 100) / 10;
  await page.screenshot({ path: join(shots, "judge-3-released.png"), fullPage: true });
  out.laps = laps;
  console.log(JSON.stringify(out));
} finally {
  await save();
  const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "judge-testnet.json"), JSON.stringify(out, null, 2));
  await browser.close();
}
process.exit(0);
