// Runs the wallet check page in a real headless browser against the hosted site, step by step.
//   BASE_URL=https://... PLAYWRIGHT_BROWSERS_PATH=... tsx src/browser.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const steps: [string, RegExp, number][] = [
  ["1 Make wallet", /wallet made in this browser|wallet already here/, 10_000],
  ["2 Get test coins", /balance now \d+ CKB/, 180_000],
  ["3 Set up wallet", /wallet ready after|already set up/, 600_000],
  ["4 Lock a deposit", /locked: the host sees the deposit/, 180_000],
  ["5 Give it back", /deposit is back and the record is finished/, 240_000],
];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 800 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36" });
const page = await context.newPage();
page.on("pageerror", (e) => console.log("page error:", e.message));
await page.goto(`${base}/probe/`);
for (const [label, done, timeout] of steps) {
  await page.getByRole("button", { name: label }).click();
  try {
    await page.waitForFunction((re) => new RegExp(re).test(document.getElementById("log")!.textContent ?? ""), done.source, { timeout });
    console.log("ok  ", label);
  } catch {
    console.log("FAIL", label);
    break;
  }
}
// The page is closed and opened again: the wallet must come back from this browser's own storage and lock once more.
await page.reload();
const again: [string, RegExp, number][] = [
  ["3 Set up wallet", /wallet restored from this browser/, 120_000],
  ["4 Lock a deposit", /locked: the host sees the deposit/, 180_000],
  ["5 Give it back", /deposit is back and the record is finished/, 240_000],
];
for (const [label, done, timeout] of again) {
  await page.getByRole("button", { name: label }).click();
  try {
    await page.waitForFunction((re) => new RegExp(re).test(document.getElementById("log")!.textContent ?? ""), done.source, { timeout });
    console.log("ok  after reload:", label);
  } catch {
    console.log("FAIL after reload:", label);
    break;
  }
}
const log = await page.locator("#log").innerText();
console.log(log);
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "browser-run.txt"), log);
await browser.close();
