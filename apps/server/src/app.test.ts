import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LspNetwork } from "@showup/wallet/node";
import { buildApp, type Deps } from "./app.js";

const lock = { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: `0x${"ab".repeat(20)}` };
const proof = { root_signer_pubkey: "02".padEnd(66, "a"), request_id: `0x${"11".repeat(32)}`, signed_at: "0x19b0", signature: "sig-sig-sig-sig" };

function deps(over: Partial<Deps> = {}): Deps {
  const calls: string[] = [];
  return {
    publicBaseUrl: "https://example.test",
    async network() {
      return { fiberLsp: { rpcUrl: "https://example.test/lsp/rpc", nodePublicKey: "02aa", network: { minimumShutdownFee: 100_000_000n } }, funding: { remoteFundingAmount: 30_000_000_000n } } as unknown as LspNetwork;
    },
    async registerTenant() {
      calls.push("register");
      return { tenant: { tenant_id: "t" }, access_token: "tok", expires_at_ms: "0x1" } as never;
    },
    async chain(method) {
      calls.push(`chain:${method}`);
      return { ok: true };
    },
    async sendTestCoins() {
      calls.push("faucet");
      return { txHash: "0xfeed", amountCkb: 600 };
    },
    async lspStatus() {
      return { public_node_id: "02aa" };
    },
    ...over,
  };
}

describe("network", () => {
  it("tells wallets the network, with big numbers as text", async () => {
    const res = await buildApp(deps()).inject({ url: "/api/network" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.label).toBe("CKB testnet");
    expect(body.fiberLsp.network.minimumShutdownFee).toBe("100000000");
    expect(body.funding.remoteFundingAmount).toBe("30000000000");
  });

  it("says plainly when the node is down", async () => {
    const res = await buildApp(deps({ network: async () => Promise.reject(new Error("boom")) })).inject({ url: "/api/network" });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("NODE_DOWN");
  });

  it("reports the keeper as ok, starting or stalled", async () => {
    const clock = { now: 1_000_000 };
    const mk = (last: number | null) => buildApp(deps({ now: () => clock.now, keeperLastRun: () => last }));
    expect((await mk(clock.now - 5000).inject({ url: "/api/health" })).json()).toMatchObject({ ok: true, keeper: "ok", keeperPassAgoMs: 5000 });
    expect((await mk(null).inject({ url: "/api/health" })).json()).toMatchObject({ ok: true, keeper: "starting" });
    const stalled = (await mk(clock.now - 120_000).inject({ url: "/api/health" })).json();
    expect(stalled).toMatchObject({ ok: false, keeper: "stalled" });
  });

  it("reports health with the network name", async () => {
    const res = await buildApp(deps()).inject({ url: "/api/health" });
    expect(res.json()).toEqual({ ok: true, lsp: "ok", network: "CKB testnet" });
    const down = await buildApp(deps({ lspStatus: async () => Promise.reject(new Error("x")) })).inject({ url: "/api/health" });
    expect(down.json().ok).toBe(false);
  });
});

describe("tenant registration", () => {
  it("passes a valid proof to the node", async () => {
    const res = await buildApp(deps()).inject({ method: "POST", url: "/api/tenants/register", payload: proof });
    expect(res.statusCode).toBe(200);
    expect(res.json().access_token).toBe("tok");
  });

  it("refuses a malformed proof", async () => {
    const res = await buildApp(deps()).inject({ method: "POST", url: "/api/tenants/register", payload: { ...proof, request_id: "nope" } });
    expect(res.statusCode).toBe(400);
  });

  it("slows down one address that keeps asking", async () => {
    const app = buildApp(deps());
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await app.inject({ method: "POST", url: "/api/tenants/register", payload: proof })).statusCode;
    expect(last).toBe(429);
  });

  it("does not leak the node's error text", async () => {
    const res = await buildApp(deps({ registerTenant: async () => Promise.reject(new Error("secret node detail")) })).inject({ method: "POST", url: "/api/tenants/register", payload: proof });
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain("secret node detail");
  });
});

describe("chain door", () => {
  it("answers a single JSON-RPC call", async () => {
    const res = await buildApp(deps()).inject({ method: "POST", url: "/api/chain-rpc", payload: { jsonrpc: "2.0", id: 7, method: "get_live_cell", params: [] } });
    expect(res.json()).toEqual({ jsonrpc: "2.0", id: 7, result: { ok: true } });
  });

  it("answers a batch in order", async () => {
    const res = await buildApp(deps()).inject({ method: "POST", url: "/api/chain-rpc", payload: [{ id: 1, method: "get_tip_header", params: [] }, { id: 2, method: "get_transaction", params: ["0x1"] }] });
    expect(res.json().map((a: { id: number }) => a.id)).toEqual([1, 2]);
  });

  it("reports a node error inside the answer", async () => {
    const res = await buildApp(deps({ chain: async () => Promise.reject(new Error("no such cell")) })).inject({ method: "POST", url: "/api/chain-rpc", payload: { id: 1, method: "get_live_cell", params: [] } });
    expect(res.json().error.message).toBe("no such cell");
  });

  it("refuses methods that are not on the list, alone or inside a batch", async () => {
    for (const method of ["set_network_active", "clear_banned_addresses", "remove_transaction", "submit_block"]) {
      const res = await buildApp(deps()).inject({ method: "POST", url: "/api/chain-rpc", payload: { id: 1, method, params: [] } });
      expect(res.statusCode).toBe(400);
    }
    const mixed = await buildApp(deps()).inject({ method: "POST", url: "/api/chain-rpc", payload: [{ id: 1, method: "get_tip_header" }, { id: 2, method: "submit_block" }] });
    expect(mixed.statusCode).toBe(400);
  });
});

describe("test coins", () => {
  it("sends once per wallet per day", async () => {
    const app = buildApp(deps());
    const first = await app.inject({ method: "POST", url: "/api/faucet", payload: { lock } });
    expect(first.statusCode).toBe(200);
    expect(first.json().label).toContain("TEST");
    const second = await app.inject({ method: "POST", url: "/api/faucet", payload: { lock } });
    expect(second.statusCode).toBe(429);
    expect(second.json().error).toBe("ALREADY_FUNDED");
  });

  it("refuses any wallet that is not a plain single-key wallet", async () => {
    const res = await buildApp(deps()).inject({ method: "POST", url: "/api/faucet", payload: { lock: { ...lock, code_hash: `0x${"00".repeat(32)}` } } });
    expect(res.statusCode).toBe(400);
  });

  it("limits how many wallets one connection can fund", async () => {
    const app = buildApp(deps());
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const args = `0x${i.toString(16).padStart(2, "0").repeat(20)}`;
      codes.push((await app.inject({ method: "POST", url: "/api/faucet", payload: { lock: { ...lock, args } } })).statusCode);
    }
    expect(codes.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(codes[5]).toBe(429);
  });
});

describe("test host", () => {
  const hash = `0x${"cd".repeat(32)}`;
  const probeHost = {
    async invoice() {
      return { invoice: "fibt1...", hash };
    },
    async status() {
      return "Received";
    },
    async release() {},
  };

  it("says it is not ready until the host exists", async () => {
    const res = await buildApp(deps()).inject({ method: "POST", url: "/api/probe/invoice", payload: { amountCkb: 10 } });
    expect(res.statusCode).toBe(503);
  });

  it("makes an invoice, reports its state and releases it", async () => {
    const app = buildApp(deps({ probeHost }));
    expect((await app.inject({ method: "POST", url: "/api/probe/invoice", payload: { amountCkb: 10 } })).json().hash).toBe(hash);
    expect((await app.inject({ method: "POST", url: "/api/probe/status", payload: { hash } })).json().status).toBe("Received");
    expect((await app.inject({ method: "POST", url: "/api/probe/release", payload: { hash } })).json().ok).toBe(true);
  });

  it("refuses big amounts and odd hashes", async () => {
    const app = buildApp(deps({ probeHost }));
    expect((await app.inject({ method: "POST", url: "/api/probe/invoice", payload: { amountCkb: 5000 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/probe/release", payload: { hash: "nope" } })).statusCode).toBe(400);
  });
});

import { readConfig } from "./config.js";

describe("settings", () => {
  const base = { LSP_BISCUIT: "x".repeat(20), FAUCET_KEY_FILE: "/k", ENGINE_SECRET_KEY: "a".repeat(64), ENGINE_SIGN_KEY: "b".repeat(64), ADMIN_KEY: "c".repeat(24), DATA_PASSWORD: "d".repeat(24) };
  it("sets the receiving wallet size, 8 unless told otherwise", () => {
    expect(readConfig(base).RECEIVING_WALLET_SIZE).toBe(8);
    expect(readConfig({ ...base, RECEIVING_WALLET_SIZE: "10" }).RECEIVING_WALLET_SIZE).toBe(10);
  });
  it("names the proof wallets by a set, empty unless told otherwise, and spreads a run over as many host wallets as it is told", () => {
    expect(readConfig(base).PROOF_SET).toBe("");
    expect(readConfig(base).PROOF_HOST_WALLETS).toBeUndefined();
    expect(readConfig({ ...base, PROOF_SET: "b2", PROOF_HOST_WALLETS: "8" })).toMatchObject({ PROOF_SET: "b2", PROOF_HOST_WALLETS: 8 });
    expect(() => readConfig({ ...base, PROOF_SET: "Not Allowed" })).toThrow(/PROOF_SET/);
    expect(readConfig(base).PROOF_GUEST_SET).toBeUndefined();
    expect(readConfig({ ...base, PROOF_GUEST_SET: "e" }).PROOF_GUEST_SET).toBe("e");
  });
  it("reads the network from the test network's config unless a file for a local network is named", () => {
    expect(readConfig(base).NETWORK_FILE).toBeUndefined();
    expect(readConfig(base).NETWORK_LABEL).toBe("CKB testnet");
    expect(readConfig({ ...base, NETWORK_FILE: "/tmp/network.json", NETWORK_LABEL: "Local network" })).toMatchObject({ NETWORK_FILE: "/tmp/network.json", NETWORK_LABEL: "Local network" });
  });
  it("refuses a size of zero or a missing key, naming what is wrong", () => {
    expect(() => readConfig({ ...base, RECEIVING_WALLET_SIZE: "0" })).toThrow(/RECEIVING_WALLET_SIZE/);
    expect(() => readConfig({ ...base, ENGINE_SECRET_KEY: "short" })).toThrow(/ENGINE_SECRET_KEY/);
  });
});

describe("the app's addresses", () => {
  const web = mkdtempSync(join(tmpdir(), "web-"));
  mkdirSync(join(web, "app"));
  writeFileSync(join(web, "index.html"), "<p>front</p>");
  writeFileSync(join(web, "app", "index.html"), "<p>the app</p>");
  const app = () => buildApp(deps({ webDir: web }));

  it("open the one app page", async () => {
    for (const url of ["/e/ev-1", "/app/lock/abc", "/app/here/ev-1?p=xyz", "/app/host/ev-1/door", "/try", "/proof", "/real", "/h/host-1/record"]) {
      const res = await app().inject({ url });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toBe("<p>the app</p>");
    }
  });

  it("send /app to /app/", async () => {
    const res = await app().inject({ url: "/app" });
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe("/app/");
    expect((await app().inject({ url: "/app?x=1" })).headers.location).toBe("/app/?x=1");
    expect((await app().inject({ url: "/app/" })).statusCode).toBe(200);
  });

  it("leave the front page and unknown addresses alone", async () => {
    expect((await app().inject({ url: "/" })).body).toBe("<p>front</p>");
    const res = await app().inject({ url: "/api/nothing-here" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "NOT_FOUND" });
    expect((await app().inject({ url: "/other" })).statusCode).toBe(404);
  });
});

describe("test coins", () => {
  const ask = (app: ReturnType<typeof buildApp>, n: number) => app.inject({ method: "POST", url: "/api/faucet", payload: { lock: { ...lock, args: `0x${n.toString(16).padStart(40, "0")}` } } });
  it("go to five wallets per connection a day, unless the limit is set higher", async () => {
    const app = buildApp(deps());
    for (let i = 1; i <= 5; i++) expect((await ask(app, i)).statusCode).toBe(200);
    expect((await ask(app, 6)).statusCode).toBe(429);
    const roomy = buildApp(deps({ faucetPerIpDay: 8 }));
    for (let i = 1; i <= 8; i++) expect((await ask(roomy, i)).statusCode).toBe(200);
    expect((await ask(roomy, 9)).statusCode).toBe(429);
  });
});

describe("test coins that could not be sent", () => {
  it("do not count against the wallet, so it can ask again", async () => {
    let fail = true;
    const app = buildApp(deps({ async sendTestCoins() { if (fail) throw new Error("pool rejected"); return { txHash: "0xfeed", amountCkb: 600 }; } }));
    const ask = () => app.inject({ method: "POST", url: "/api/faucet", payload: { lock } });
    expect((await ask()).statusCode).toBe(502);
    fail = false;
    expect((await ask()).statusCode).toBe(200);
    expect((await ask()).statusCode).toBe(429);
  });
});

describe("new wallets", () => {
  const register = (app: ReturnType<typeof buildApp>) => app.inject({ method: "POST", url: "/api/tenants/register", payload: proof });
  it("are limited per connection per hour, and the limit is a setting", async () => {
    const app = buildApp(deps({ registerPerIpHour: 3 }));
    for (let i = 0; i < 3; i++) expect((await register(app)).statusCode).toBe(200);
    const refused = await register(app);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().message).toMatch(/Too many tries/);
  });
});
