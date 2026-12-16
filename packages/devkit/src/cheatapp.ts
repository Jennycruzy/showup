// The cheat check on the test network, in a real browser: a released deposit is settled to the host anyway (a switch only the
// test server has), the guest's wallet notices, and the guest publishes the proof. Needs ATTACK_TEST=1 on the server.
//   ADMIN_KEY=... HOST_ID=ours-xxxx [SHOTS=/dir] [PEOPLE=/dir] BASE_URL=... tsx src/cheatapp.ts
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
const out: Record<string, unknown> = { label: "OURS" };
const t0 = Date.now();
const mark = (what: string) => {
  out[what] = Math.round((Date.now() - t0) / 100) / 10;
  console.log(`${String(out[what]).padStart(6)} s  ${what}`);
};
const json = async (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  (await (await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })).json()) as Record<string, any>;

const before = (await json(`/api/hosts/${hostId}/public`)).takenAfterRelease as number;
const eventId = `cheat-${Date.now().toString(36)}`;
const made = await json(`/api/admin/ours/hosts/${hostId}/events`, { id: eventId, title: "Cheat check", place: "Test room", start: Date.now() + 25 * 60_000, spots: 3, deposit: 10, graceMin: 10, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 40, label: "OURS" }, { "x-admin-key": admin });
if (made.error) throw new Error(String(made.message));
mark("event made");

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
const stamp = Date.now().toString(36);
const save = async () => {
  const file = join(people, `cheatapp-${stamp}.json`);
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
  if (process.env.WATCH) {
    page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 200)));
    page.on("requestfailed", (r) => console.log("request failed:", r.method(), r.url().slice(0, 100), r.failure()?.errorText, (r.postData() ?? "").slice(0, 150), JSON.stringify(Object.keys(r.headers()))));
    page.on("response", (r) => r.status() >= 400 && console.log("response", r.status(), r.url().slice(0, 100)));
  }
  await page.goto(`${base}/e/${eventId}`);
  await page.getByRole("button", { name: "Hold my spot" }).click();
  await page.getByLabel("PIN").fill("123456");
  await page.getByRole("button", { name: "Make my wallet" }).click();
  await page.getByText("Locked, not spent").first().waitFor({ timeout: Number(process.env.LOCK_WAIT_S ?? 600) * 1000 }).catch(async (e) => {
    await page.screenshot({ path: join(shots, "cheat-stuck.png"), fullPage: true });
    throw e;
  });
  mark("locked, not spent");
  await save();

  const pass = (await json(`/api/ours/events/${eventId}/door`)) as { event: string; t: number; sig: string };
  await page.goto(doorLink(base, pass));
  await page.getByLabel("PIN").fill("123456");
  await page.getByRole("button", { name: "Open my wallet" }).click();
  const opened = Date.now();
  await page.getByText("This deposit was taken after it was released").first().waitFor({ timeout: 180_000 });
  out.seconds_from_opening_the_wallet_to_the_warning = Math.round((Date.now() - opened) / 100) / 10;
  mark("the wallet says the deposit was taken after release");
  await page.screenshot({ path: join(shots, "cheat-1-warning.png"), fullPage: true });
  await page.getByRole("button", { name: "Publish the proof" }).click();
  await page.getByText(/Published/).waitFor({ timeout: 30_000 });
  mark("proof published");
  await page.screenshot({ path: join(shots, "cheat-2-published.png"), fullPage: true });
  const after = await json(`/api/hosts/${hostId}/public`);
  out.host_page_taken_after_release_before = before;
  out.host_page_taken_after_release_after = after.takenAfterRelease;
  const proofs = await json(`/api/hosts/${hostId}/proofs`);
  out.proof_for_this_event = (proofs.proofs as { event: string }[]).some((p) => p.event === eventId);
  console.log(JSON.stringify(out));
} finally {
  await save();
  const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, process.env.RECORD_NAME ?? "cheat-testnet.json"), JSON.stringify(out, null, 2));
  await browser.close();
}
process.exit(0);
