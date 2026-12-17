import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import type { RegisterLspTenantParams, RegisterLspTenantResult, Script } from "fiber-lsp-sdk";
import type { LspNetwork } from "@showup/wallet/node";
import { z } from "zod";
import { jsonSafe } from "./json.js";
import { RateLimit } from "./limits.js";

/** Everything the routes need from the outside, so tests can replace it. */
export interface Deps {
  webDir?: string;
  /** Wallets one connection may fund per day (default 5). */
  faucetPerIpDay?: number;
  /** New wallets one connection may register per hour (default 30). */
  registerPerIpHour?: number;
  publicBaseUrl: string;
  /** What the network is called; "CKB testnet" when absent. */
  networkLabel?: string;
  network(): Promise<LspNetwork>;
  registerTenant(params: RegisterLspTenantParams): Promise<RegisterLspTenantResult>;
  chain(method: string, params: unknown[]): Promise<unknown>;
  sendTestCoins(lock: Script): Promise<{ txHash: string; amountCkb: number }>;
  lspStatus(): Promise<{ public_node_id: string }>;
  /** When the keeper last finished a pass, in milliseconds since 1970, or null if it has not yet. */
  keeperLastRun?: () => number | null;
  /** A host we run, for the wallet check page. Absent when it is not set up. */
  probeHost?: {
    invoice(amountCkb: number): Promise<{ invoice: string; hash: string }>;
    status(hash: string): Promise<string>;
    release(hash: string): Promise<void>;
  };
  now?: () => number;
}

const DEFAULT_LOCK_CODE = "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";

/** The chain calls a wallet in the browser may make. Nothing that changes node settings, nothing else. */
export const CHAIN_METHODS = new Set([
  "get_transaction",
  "get_live_cell",
  "get_blockchain_info",
  "get_tip_header",
  "get_tip_block_number",
  "get_block_by_number",
  "get_block_hash",
  "get_header",
  "get_cells",
  "get_cells_capacity",
  "get_transactions",
  "send_transaction",
  "estimate_fee_rate",
  "get_fee_rate_statistics",
  "get_consensus",
  "tx_pool_info",
]);

const proof = z.object({
  root_signer_pubkey: z.string().regex(/^[0-9a-f]{66}$/),
  request_id: z.string().regex(/^0x[0-9a-f]{64}$/),
  signed_at: z.string().regex(/^0x[0-9a-f]{1,16}$/),
  signature: z.string().min(10).max(400),
});
const rpcRequest = z.object({ jsonrpc: z.literal("2.0").optional(), id: z.union([z.number(), z.string(), z.null()]).default(1), method: z.string(), params: z.array(z.unknown()).max(8).default([]) });
const rpcBody = z.union([rpcRequest, z.array(rpcRequest).min(1).max(20)]);
const lockBody = z.object({
  lock: z.object({
    code_hash: z.literal(DEFAULT_LOCK_CODE),
    hash_type: z.literal("type"),
    args: z.string().regex(/^0x[0-9a-f]{40}$/),
  }),
});

export function buildApp(deps: Deps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024, trustProxy: true, pluginTimeout: 120_000 });
  const now = deps.now ?? Date.now;
  const registerLimit = new RateLimit(deps.registerPerIpHour ?? 30, 3600_000, now);
  const chainLimit = new RateLimit(600, 60_000, now);
  const faucetIpLimit = new RateLimit(deps.faucetPerIpDay ?? 5, 24 * 3600_000, now);
  const faucetLockLimit = new RateLimit(1, 24 * 3600_000, now);

  const refuse = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, code: number, name: string, message: string) =>
    reply.code(code).send({ error: name, message });

  app.get("/api/health", async () => {
    let lsp = "ok";
    try {
      await deps.lspStatus();
    } catch {
      lsp = "down";
    }
    const last = deps.keeperLastRun?.();
    const keeper = deps.keeperLastRun === undefined ? undefined : last === null || last === undefined ? "starting" : now() - last > 90_000 ? "stalled" : "ok";
    return { ok: lsp === "ok" && keeper !== "stalled", lsp, ...(keeper ? { keeper, keeperPassAgoMs: last ? now() - last : null } : {}), network: "CKB testnet" };
  });

  app.get("/api/network", async (_req, reply) => {
    try {
      const net = await deps.network();
      return { label: deps.networkLabel ?? "CKB testnet", fiberLsp: jsonSafe(net.fiberLsp), funding: jsonSafe(net.funding) };
    } catch {
      return refuse(reply, 503, "NODE_DOWN", "The network is not answering right now. Try again in a minute.");
    }
  });

  app.post("/api/tenants/register", async (req, reply) => {
    if (!registerLimit.hit(req.ip)) return refuse(reply, 429, "SLOW_DOWN", "Too many tries. Wait a little and try again.");
    const body = proof.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "BAD_PROOF", "That wallet proof is not valid.");
    try {
      return await deps.registerTenant(body.data as RegisterLspTenantParams);
    } catch {
      return refuse(reply, 502, "NODE_DOWN", "We could not set up your wallet. Nothing left your wallet. Try again.");
    }
  });

  // A plain JSON-RPC door to the chain node, so a wallet in a browser can read the chain and send its own transactions.
  app.post("/api/chain-rpc", async (req, reply) => {
    if (!chainLimit.hit(req.ip)) return refuse(reply, 429, "SLOW_DOWN", "Too many requests. Wait a little and try again.");
    const body = rpcBody.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "NOT_ALLOWED", "That request is not allowed.");
    const calls = Array.isArray(body.data) ? body.data : [body.data];
    if (calls.some((c) => !CHAIN_METHODS.has(c.method))) return refuse(reply, 400, "NOT_ALLOWED", "That request is not allowed.");
    const answers = await Promise.all(
      calls.map(async (c) => {
        try {
          return { jsonrpc: "2.0", id: c.id, result: await deps.chain(c.method, c.params) };
        } catch (error) {
          return { jsonrpc: "2.0", id: c.id, error: { code: -32000, message: error instanceof Error ? error.message.slice(0, 200) : "The network did not answer." } };
        }
      }),
    );
    return Array.isArray(body.data) ? answers : answers[0];
  });

  app.post("/api/faucet", async (req, reply) => {
    const body = lockBody.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "BAD_ADDRESS", "That wallet address is not valid.");
    if (!faucetLockLimit.hit(body.data.lock.args)) return refuse(reply, 429, "ALREADY_FUNDED", "This wallet already got test coins today.");
    if (!faucetIpLimit.hit(req.ip)) return refuse(reply, 429, "SLOW_DOWN", "Too many wallets from this connection today.");
    try {
      const sent = await deps.sendTestCoins(body.data.lock as Script);
      return { ...sent, label: "TEST coins on CKB testnet" };
    } catch (error) {
      console.error("faucet could not send:", String(error).slice(0, 200));
      // Nothing was sent, so this try does not count against the wallet or the connection.
      faucetLockLimit.release(body.data.lock.args);
      faucetIpLimit.release(req.ip);
      return refuse(reply, 502, "NODE_DOWN", "We could not send test coins. Try again in a minute.");
    }
  });

  const hash = z.object({ hash: z.string().regex(/^0x[0-9a-f]{64}$/) });
  const probe = (reply: Parameters<typeof refuse>[0]) => {
    if (deps.probeHost) return deps.probeHost;
    refuse(reply, 503, "NODE_DOWN", "The test host is not ready yet. Try again in a minute.");
    return undefined;
  };
  app.post("/api/probe/invoice", async (req, reply) => {
    const host = probe(reply);
    if (!host) return reply;
    const body = z.object({ amountCkb: z.number().int().min(1).max(50) }).safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "BAD_AMOUNT", "That amount is not allowed.");
    return host.invoice(body.data.amountCkb);
  });
  app.post("/api/probe/status", async (req, reply) => {
    const host = probe(reply);
    if (!host) return reply;
    const body = hash.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "BAD_HASH", "That deposit is not known.");
    return { status: await host.status(body.data.hash) };
  });
  app.post("/api/probe/release", async (req, reply) => {
    const host = probe(reply);
    if (!host) return reply;
    const body = hash.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "BAD_HASH", "That deposit is not known.");
    await host.release(body.data.hash);
    return { ok: true };
  });

  if (deps.webDir && existsSync(deps.webDir)) {
    void app.register(fastifyStatic, { root: deps.webDir, wildcard: false });
    // The app's addresses (/e/..., /app/...) all open the one app page; it reads the address itself.
    app.setNotFoundHandler(async (req, reply) => {
      const [path = "", query] = req.url.split("?");
      if (req.method === "GET" && path === "/app") return reply.redirect(`/app/${query ? `?${query}` : ""}`, 301);
      if (req.method === "GET" && existsSync(`${deps.webDir}/app/index.html`) && (path.startsWith("/app/") || path.startsWith("/e/") || path === "/try" || path === "/proof" || path === "/real" || path === "/lightning" || (path.startsWith("/h/") && path.endsWith("/record")))) return reply.sendFile("app/index.html");
      return reply.code(404).send({ error: "NOT_FOUND", message: "There is nothing at that address." });
    });
  }
  return app;
}
