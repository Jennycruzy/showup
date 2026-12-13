import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without declarations
import { CHECKS, smoke } from "./smoke-live.mjs";

const good: Record<string, { status: number; type: string; body: unknown }> = {
  "/": { status: 200, type: "text/html", body: "<p>hi</p>" },
  "/proof": { status: 200, type: "text/html", body: "<p>proof</p>" },
  "/try": { status: 200, type: "text/html", body: "<p>try</p>" },
  "/app": { status: 200, type: "text/html", body: "<p>app</p>" },
  "/api/health": { status: 200, type: "application/json", body: { ok: true, keeper: "ok" } },
  "/api/network": { status: 200, type: "application/json", body: { label: "CKB testnet" } },
  "/.well-known/showup-engine.json": { status: 200, type: "application/json", body: { publicKey: "a".repeat(64) } },
  "/api/events/does-not-exist": { status: 400, type: "application/json", body: { message: "No such event." } },
  "/lsp/rpc": { status: 200, type: "application/json", body: { result: {} } },
};

const fakeSite = (override: Record<string, Partial<(typeof good)[string]>> = {}) =>
  (async (url: string) => {
    const path = new URL(url).pathname;
    const r = { ...good[path]!, ...override[path] };
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status, headers: { "content-type": r.type } });
  }) as unknown as typeof fetch;

describe("the live smoke check", () => {
  it("passes when every answer is right", async () => {
    const rows = await smoke("https://site.test", fakeSite());
    expect(rows).toHaveLength(CHECKS.length);
    expect(rows.every((r: { ok: boolean }) => r.ok)).toBe(true);
  });

  it("fails when the keeper is stalled", async () => {
    const rows = await smoke("https://site.test", fakeSite({ "/api/health": { body: { ok: false, keeper: "stalled" } } }));
    expect(rows.filter((r: { ok: boolean }) => !r.ok).map((r: { name: string }) => r.name)).toEqual(["the server is up and the keeper is running"]);
  });

  it("fails when the network is not named", async () => {
    const rows = await smoke("https://site.test", fakeSite({ "/api/network": { body: { label: "mainnet" } } }));
    expect(rows.some((r: { ok: boolean }) => !r.ok)).toBe(true);
  });

  it("says plainly when the site does not answer", async () => {
    const rows = await smoke("https://site.test", (async () => { throw new Error("connection refused"); }) as unknown as typeof fetch);
    expect(rows.every((r: { ok: boolean; detail: string }) => !r.ok && /no answer: connection refused/.test(r.detail))).toBe(true);
  });
});
