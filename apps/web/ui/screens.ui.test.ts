// The screens in a real browser at phone width and at desktop width. The server's answers are fixed ones, so these tests show how each
// screen reads and fits, not how the network behaves (the runs in evidence/ do that).
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dist = join(import.meta.dirname, "..", "dist");
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
let server: Server;
let base = "";
let browser: Browser;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    let file = join(dist, path === "/" ? "index.html" : path);
    if (!existsSync(file) || path.endsWith("/")) file = path.startsWith("/app/") || path.startsWith("/e/") || path === "/try" || path === "/proof" || path === "/real" || path.startsWith("/h/") ? join(dist, "app", "index.html") : join(dist, "index.html");
    res.setHeader("content-type", types[extname(file)] ?? "text/html");
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});

const EVENT = { id: "ev1", title: "Monthly meetup", place: "Lagos", start: Date.now() + 5 * 3600_000, deposit: 300, currency: "CKB", spots: 60, spotsLeft: 41, graceMin: 30, freeCancelH: 24, lockWindowH: 24, status: "active", label: "PUBLIC", noShowTo: "half", rule: ["Check in at the door, or be marked Arrived by the host, any time up to the end of the grace time: your deposit is released.", "No check-in by the end of the grace time: the deposit goes to the host."], host: { id: "h1", name: "Tunde's Builders", refundsWaiting: { count: 0, oldestHours: 0 } }, network: "CKB testnet" };

async function open(viewport: { width: number; height: number }, dark = false, mocks: Record<string, unknown> = {}): Promise<Page> {
  const context = await browser.newContext({ viewport, colorScheme: dark ? "dark" : "light" });
  const page = await context.newPage();
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const hit = Object.entries(mocks).find(([path]) => url.pathname === path);
    if (hit) return route.fulfill({ json: hit[1] });
    return route.fulfill({ status: 404, json: { error: "BAD_REQUEST", message: "There is no such thing." } });
  });
  return page;
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

describe.each([
  ["phone (360 px)", { width: 360, height: 740 }],
  ["desktop (1280 px)", { width: 1280, height: 800 }],
])("on a %s", (_name, viewport) => {
  it("shows the landing page with the one line and the ways in, and does not scroll sideways", async () => {
    const page = await open(viewport, false, { "/api/real": { bookings: { OURS: { total: 3, locked: 0, released: 2, claimed: 1 } }, recordDaysOnChain: 2, hosts: 1, proofsPublished: 0 } });
    await page.goto(`${base}/`);
    await page.getByText("RSVP deposits that are locked, not spent.").waitFor();
    expect(await page.getByText("CKB testnet").count()).toBeGreaterThan(0);
    await page.getByRole("link", { name: "Try it in five minutes" }).waitFor();
    await page.getByText("2 days on the chain so far").waitFor();
    expect(await noSideScroll(page)).toBe(true);
  });

  it("shows the event with the deposit, the rule in plain words and the network", async () => {
    const page = await open(viewport, false, { "/api/events/ev1": EVENT });
    await page.goto(`${base}/e/ev1`);
    await page.getByRole("heading", { name: "Monthly meetup" }).waitFor();
    await page.getByText("300 CKB").first().waitFor();
    await page.getByText("No check-in by the end of the grace time: the deposit goes to the host.").waitFor();
    await page.getByText("41 of 60 spots left").waitFor();
    await page.getByRole("button", { name: "Hold my spot" }).waitFor();
    expect(await page.getByText("CKB testnet").count()).toBeGreaterThan(0);
    expect(await noSideScroll(page)).toBe(true);
  });

  it("says plainly when an event does not exist", async () => {
    const page = await open(viewport);
    await page.goto(`${base}/e/nothing`);
    await page.getByText("There is no such thing.").waitFor();
  });

  it("reads each state of a deposit in its own words", async () => {
    const states: [string, string][] = [["locked", "Locked, not spent"], ["released_checkin", "Released"], ["claimed_noshow", "Paid to the host"], ["expired_unlocked", "Spot freed"]];
    for (const [state, words] of states) {
      const page = await open(viewport, false, { "/api/events/ev1": EVENT, "/api/rsvps/r1": { id: "r1", event: "ev1", state, decision: null, refundWaiting: false, refundBy: Date.now() + 9 * 86_400_000, graceEnd: Date.now() + 3600_000, hash: "0x" + "1".repeat(64), notices: [], label: "PUBLIC", network: "CKB testnet" }, "/api/rsvps/r1/watch": { id: "r1", event: "ev1", state, decision: null, refundWaiting: false, hash: "0x" + "1".repeat(64), notices: [], digest: "x" } });
      await page.goto(`${base}/app/lock/r1`);
      await page.getByText(words, { exact: true }).first().waitFor();
      expect(await noSideScroll(page)).toBe(true);
    }
  });

  it("shows a host's public record with a Verify button for each written day", async () => {
    const page = await open(viewport, false, {
      "/api/hosts/h1/record": { host: "h1", days: [{ day: "2026-12-13", root: "0xabc", counts: { released: 6, claimed: 4, waived: 0 }, rows: 10, tx: "0x66f2", index: 0, explorer: "https://pudge.explorer.nervos.org/transaction/0x66f2" }] },
      "/api/hosts/h1/public": { id: "h1", name: "Tunde's Builders", sentence: "Refunds waiting on this host: 0", takenAfterRelease: 0, splits: { events: 1, promised: 4, paid: 4, percent: 100 } },
    });
    await page.goto(`${base}/h/h1/record`);
    await page.getByRole("heading", { name: "Tunde's Builders: public record" }).waitFor();
    await page.getByText("Released 6, claimed 4, waived 0").waitFor();
    await page.getByRole("button", { name: "Verify" }).waitFor();
    await page.getByText("Paid 100% of promised shares across 1 event(s).").waitFor();
    expect(await noSideScroll(page)).toBe(true);
  });

  it("shows the proof page with its table filling in", async () => {
    const run = { id: "p1", n: 2, stage: "locking", startedAt: Date.now(), finishedAt: null, allLockedMs: null, rows: [{ n: 1, plan: "come", lockMs: 4200, state: "locked", decideMs: null, moneyBackMs: null }, { n: 2, plan: "no-show", lockMs: null, state: "booked", decideMs: null, moneyBackMs: null }], summary: { lockedCount: 1, lockMedianMs: 4200, lockSlowestMs: 4200, releasedCount: 0, claimedCount: 0, moneyBackMedianMs: null } };
    const page = await open(viewport, false, { "/api/proof/status": { ready: 5, wanted: 5, busy: true, max: 50 }, "/api/proof/runs": { runs: [] }, "/api/proof/runs/p1": run });
    await page.goto(`${base}/proof?run=p1`);
    await page.getByRole("heading", { name: "Lock up to 50 deposits at once" }).waitFor();
    await page.getByText("4.2 s").first().waitFor();
    await page.getByText("No-show").first().waitFor();
    expect(await noSideScroll(page)).toBe(true);
  });

  it("says on /real what is real and what to trust, in the approved words", async () => {
    const page = await open(viewport, false, { "/api/real": { bookings: { JUDGE: { total: 12, locked: 0, released: 6, claimed: 6 } }, proofsPublished: 1, recordDaysOnChain: 2, hosts: 3 } });
    await page.goto(`${base}/real`);
    await page.getByText("Our server follows the published rule. If it ever breaks it, your phone holds the proof and anyone can check it.").waitFor();
    await page.getByText("12 bookings: 6 released, 6 paid to the host, 0 locked now").waitFor();
    expect(await noSideScroll(page)).toBe(true);
  });
});

describe("dark mode", () => {
  it("keeps the text readable: the page is dark and the text is light", async () => {
    const page = await open({ width: 360, height: 740 }, true, { "/api/events/ev1": EVENT });
    await page.goto(`${base}/e/ev1`);
    await page.getByRole("heading", { name: "Monthly meetup" }).waitFor();
    const [bg, fg] = await page.evaluate(() => {
      const lum = (c: string) => {
        const m = c.match(/\d+(\.\d+)?/g)!.map(Number);
        return 0.2126 * m[0]! + 0.7152 * m[1]! + 0.0722 * m[2]!;
      };
      return [lum(getComputedStyle(document.body).backgroundColor), lum(getComputedStyle(document.body).color)];
    });
    expect(bg).toBeLessThan(60);
    expect(fg).toBeGreaterThan(180);
  });
});
