import { FiberRpc, RpcFailure } from "@showup/fiber";
import type { InvoiceState, InvoiceStatus, NodePorts } from "./ports.js";

/** Delivery states of a transfer that has reached the LSP and is not finished. */
const ON_ITS_WAY = new Set(["deferred", "dispatching", "in_flight", "inflight", "settling_upstream", "settlingupstream"]);

export interface LspPortOptions {
  /** The operator access token (read-only on channels). */
  operator: FiberRpc;
  /** An access client for the host's wallet, made from the token the engine holds for that host. */
  hostRpc(hostId: string, hash: string): FiberRpc | undefined;
  /** Which host an invoice belongs to. */
  hostOf(hash: string): string | undefined;
  /** Runs the host-side action for hosts whose wallet we run. */
  ours?: { settle(hostId: string, hash: string, secret: string): Promise<boolean>; cancel(hostId: string, hash: string): Promise<boolean>; pay(hostId: string, invoice: string, hash: string, amountCkb: number): Promise<boolean>; delivered(hostId: string, hash: string): Promise<boolean> };
}

interface ChannelsReply {
  channels: { pending_tlcs: { payment_hash: string; expiry: string }[] }[];
}

export class LspPorts implements NodePorts {
  constructor(private readonly o: LspPortOptions) {}

  private hostRpcFor(hash: string): FiberRpc {
    const host = this.o.hostOf(hash);
    const rpc = host ? this.o.hostRpc(host, hash) : undefined;
    if (!rpc) throw new Error("no access to this host's wallet");
    return rpc;
  }

  async invoiceState(hash: string): Promise<InvoiceState> {
    const invoice = await this.hostRpcFor(hash).getInvoice(hash).catch((e: unknown) => {
      if (e instanceof RpcFailure && /not found|no such|missing/i.test(e.message)) return undefined;
      throw e;
    });
    const delivery = await this.o.operator.call<{ status?: string } | null>("lsp_get_payment_delivery", { payment_hash: hash }, { retry: true }).catch(() => null);
    const status = (invoice?.status ?? "Unknown") as InvoiceStatus;
    return { status, transferInFlight: !!delivery?.status && ON_ITS_WAY.has(String(delivery.status).toLowerCase()) };
  }

  async cancelInvoice(hash: string): Promise<void> {
    await this.hostRpcFor(hash).cancelInvoice(hash);
  }

  private channels: { at: number; reply: Promise<ChannelsReply> } | undefined;

  /** The node's whole channel list is big. Everyone asking within a second shares one answer. */
  private channelList(): Promise<ChannelsReply> {
    const now = Date.now();
    if (this.channels && now - this.channels.at < 1000) return this.channels.reply;
    const reply = this.o.operator.call<ChannelsReply>("list_channels", { include_closed: false }, { retry: true });
    this.channels = { at: now, reply };
    reply.catch(() => {
      if (this.channels?.reply === reply) this.channels = undefined;
    });
    return reply;
  }

  async legExpiries(hash: string): Promise<number[]> {
    const reply = await this.channelList();
    const expiries = reply.channels.flatMap((c) => c.pending_tlcs.filter((t) => t.payment_hash === hash).map((t) => Number(BigInt(t.expiry))));
    if (expiries.length === 0) throw new Error("the nodes show no transfer for this deposit");
    return expiries;
  }

  async settleForHost(hostId: string, hash: string, secret: string): Promise<boolean> {
    return (await this.o.ours?.settle(hostId, hash, secret)) ?? false;
  }

  async payForHost(hostId: string, invoice: string, hash: string, amountCkb: number): Promise<boolean> {
    return (await this.o.ours?.pay(hostId, invoice, hash, amountCkb)) ?? false;
  }

  async payoutDelivered(hostId: string, hash: string): Promise<boolean> {
    return (await this.o.ours?.delivered(hostId, hash)) ?? false;
  }

  async cancelForHost(hostId: string, hash: string): Promise<boolean> {
    return (await this.o.ours?.cancel(hostId, hash)) ?? false;
  }
}
