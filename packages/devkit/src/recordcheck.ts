// A host's public record page in a real browser: the rows are hashed again there and compared with the cell on the test network.
//   HOST=ours-xxx [SHOTS=/dir] BASE_URL=... tsx src/recordcheck.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const host = process.env.HOST ?? "";
if (!host) throw new Error("set HOST");
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
mkdirSync(shots, { recursive: true, mode: 0o700 });
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
await page.goto(`${base}/h/${host}/record`);
await page.getByRole("button", { name: "Verify" }).first().waitFor({ timeout: 30_000 });
await page.getByRole("button", { name: "Verify" }).first().click();
await page.getByText(/Matches the chain|Does NOT match|not on the chain/).first().waitFor({ timeout: 60_000 });
const verdict = await page.getByText(/Matches the chain|Does NOT match|not on the chain/).first().innerText();
await page.screenshot({ path: join(shots, "record-1-verified.png"), fullPage: true });
console.log(verdict);
const out = { host, verdict, matches: /^Matches the chain/.test(verdict), page_text: (await page.locator("main").innerText()).replace(/\n+/g, " | ").slice(0, 400) };
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "record-testnet.json"), JSON.stringify(out, null, 2));
await browser.close();
process.exit(out.matches ? 0 : 1);
