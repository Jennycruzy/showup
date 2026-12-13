import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { newSigningKey } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { ProofRunner } from "./proof-run.js";
import { registerProofRunRoutes } from "./proof-routes.js";

const door = newSigningKey();

function setup(payers = 2) {
  const net = new FakeNetwork();
  net.oursHosts.add("proof-host");
  const engine = new Engine(new Store(openDb(":memory:")), net, { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, followUp: { stepMs: 1, maxMs: 0 }, answerWithinMs: 200 });
  engine.createHost({ id: "proof-host", name: "Proof host", doorPub: door.publicKey, ours: true });
  const runner = new ProofRunner({
    engine,
    hostId: "proof-host",
    doorSecret: () => door.secretKey,
    makeInvoice: async (_h, hash) => (net.make(hash), hash),
    payers: Array.from({ length: payers }, () => ({ pay: async (inv: string) => net.guestPays(inv), takeBack: async () => undefined })),
    leadMs: 500,
    graceMin: 0,
    lockCloseMin: 0,
  });
  const ticker = setInterval(() => void engine.tick(), 100);
  const app = Fastify();
  registerProofRunRoutes(app, runner, { walletsReady: () => payers, walletsWanted: 5, adminKey: "k".repeat(20) });
  return { app, runner, stop: () => clearInterval(ticker) };
}

describe("the proof over the web", () => {
  it("says whether it is ready, starts a run, shows its table, and keeps the history", async () => {
    const s = setup();
    expect((await s.app.inject({ url: "/api/proof/status" })).json()).toMatchObject({ ready: 2, wanted: 5, busy: false, max: 50 });
    const res = await s.app.inject({ method: "POST", url: "/api/proof/run", payload: { n: 4 } });
    expect(res.statusCode).toBe(200);
    const id = res.json().id as string;
    expect((await s.app.inject({ method: "POST", url: "/api/proof/run", payload: { n: 4 } })).statusCode).toBe(409);
    for (let i = 0; i < 200 && s.runner.get(id)!.stage !== "done"; i++) await new Promise((r) => setTimeout(r, 50));
    s.stop();
    const run = (await s.app.inject({ url: `/api/proof/runs/${id}` })).json();
    expect(run).toMatchObject({ n: 4, stage: "done", label: "JUDGE", network: "CKB testnet" });
    expect(run.summary).toMatchObject({ lockedCount: 4, releasedCount: 2, claimedCount: 2 });
    expect(run.rows[0]).toHaveProperty("lockMs");
    const history = (await s.app.inject({ url: "/api/proof/runs" })).json();
    expect(history.runs[0]).toMatchObject({ id, n: 4, stage: "done" });
  });

  it("refuses a bad number, an unknown run, and a start while the wallets are not ready", async () => {
    const s = setup(0);
    s.stop();
    expect((await s.app.inject({ method: "POST", url: "/api/proof/run", payload: { n: "x" } })).statusCode).toBe(400);
    const notReady = await s.app.inject({ method: "POST", url: "/api/proof/run", payload: { n: 3 } });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json().message).toMatch(/still being made/);
    expect((await s.app.inject({ method: "POST", url: "/api/proof/run", payload: { n: 51 } })).statusCode).toBe(409);
    expect((await s.app.inject({ url: "/api/proof/runs/nope" })).statusCode).toBe(404);
  });
});

describe("the admin run", () => {
  it("needs the admin key", async () => {
    const s = setup();
    s.stop();
    expect((await s.app.inject({ method: "POST", url: "/api/admin/proof/run", payload: { n: 3 } })).statusCode).toBe(401);
    const ok = await s.app.inject({ method: "POST", url: "/api/admin/proof/run", headers: { "x-admin-key": "k".repeat(20) }, payload: { n: 3 } });
    expect(ok.statusCode).toBe(200);
    expect(s.runner.get(ok.json().id)?.label).toBe("OURS");
  });
});
