import type { FiberRpc } from "./index.js";

/** Keeps the LSP below its limit on wallets that are awake at once, by putting idle ones to sleep. */
export interface JanitorOptions {
  rpc: FiberRpc;
  /** Start putting wallets to sleep when this many are awake. The node's own limit is 64. */
  threshold?: number;
  log?: (text: string) => void;
  /** Wallets that stay awake whatever happens: the hosts' wallets our own server is working with. */
  keep?: () => ReadonlySet<string>;
}

interface Tenant {
  tenant_id: string;
  runtime_status: "cold" | "active";
}

export interface JanitorResult {
  awake: number;
  asked: number;
  slept: number;
}

/**
 * One pass. The node refuses to put a wallet to sleep while it has a payment, a transfer or a channel step in
 * progress, so asking for every awake wallet is safe: only the idle ones go. A wallet that went to sleep wakes
 * again by itself on its next request.
 */
export async function sleepIdleWallets(options: JanitorOptions): Promise<JanitorResult> {
  const threshold = options.threshold ?? 48;
  const status = await options.rpc.call<{ active_tenants: string }>("lsp_get_status", [], { retry: true });
  const awake = Number(BigInt(status.active_tenants));
  if (awake < threshold) return { awake, asked: 0, slept: 0 };
  const list = await options.rpc.call<{ tenants: Tenant[] }>("lsp_list_tenants", {}, { retry: true });
  const keep = options.keep?.() ?? new Set<string>();
  let asked = 0;
  let slept = 0;
  for (const t of list.tenants.filter((x) => x.runtime_status === "active" && !keep.has(x.tenant_id))) {
    asked++;
    try {
      await options.rpc.call("lsp_evict_tenant", { tenant_id: t.tenant_id });
      slept++;
    } catch {
      // still busy: it stays awake
    }
  }
  options.log?.(`janitor: ${awake} wallets awake, ${slept} of ${asked} put to sleep`);
  return { awake, asked, slept };
}
