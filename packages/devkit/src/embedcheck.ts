// The embed button on a plain page hosted somewhere else: the page loads our script, a button appears, and it opens the event page.
//   [SHOTS=/dir] BASE_URL=... tsx src/embedcheck.ts
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const shots = process.env.SHOTS ?? join(tmpdir(), "shots");
mkdirSync(shots, { recursive: true, mode: 0o700 });
const made = (await (await fetch(`${base}/api/judge/event`, { method: "POST" })).json()) as { id: string };

// A page on another origin (this computer, another port) that knows nothing about SHOWUP except the script tag.
const server = createServer((_req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(`<!doctype html><meta charset="utf-8"><title>A club's own page</title><h1>Friday board games</h1><p>Seats are limited.</p>
<script src="${base}/embed.js" data-event="${made.id}" async></script>`);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 700 } });
const page = await context.newPage();
await page.goto(`http://127.0.0.1:${port}/`);
const button = page.locator('a[data-showup="button"]');
await button.waitFor({ timeout: 15_000 });
const href = await button.getAttribute("href");
await page.screenshot({ path: join(shots, "embed-1-page.png"), fullPage: true });
const [opened] = await Promise.all([context.waitForEvent("page"), button.click()]);
await opened.getByText("Judge test event").first().waitFor({ timeout: 30_000 });
await opened.screenshot({ path: join(shots, "embed-2-opened.png"), fullPage: true });
const out = { host_page_origin: `http://127.0.0.1:${port}`, button_href: href, opened_url: opened.url(), opened_shows_the_event: true, event: made.id };
console.log(JSON.stringify(out));
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "embed-testnet.json"), JSON.stringify(out, null, 2));
await browser.close();
server.close();
process.exit(href === `${base}/e/${made.id}` ? 0 : 1);
