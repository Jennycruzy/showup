import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerLightningRoutes } from "./lightning-routes.js";

describe("the Lightning lane page data", () => {
  it("serves the recorded runs, and says plainly when there are none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lane-"));
    writeFileSync(join(dir, "lane.json"), JSON.stringify({ passed: 3, runs: [] }));
    const app = Fastify();
    registerLightningRoutes(app, join(dir, "lane.json"));
    expect((await app.inject({ url: "/api/lightning-lane" })).json()).toEqual({ passed: 3, runs: [] });
    const none = Fastify();
    registerLightningRoutes(none, join(dir, "missing.json"));
    expect((await none.inject({ url: "/api/lightning-lane" })).statusCode).toBe(404);
  });
});
