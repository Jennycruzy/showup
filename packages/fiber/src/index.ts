/** Talks to the LSP node's JSON-RPC API with timeouts and retries that are safe to repeat. */

export class RpcFailure extends Error {
  constructor(
    readonly method: string,
    readonly code: number | null,
    message: string,
  ) {
    super(`${method}: ${message}`);
  }
}

export interface FiberRpcOptions {
  url: string;
  /** Bearer token. Operator token for node calls, tenant token for tenant calls. */
  token?: string;
  timeoutMs?: number;
  /** Extra tries after the first, for calls that are safe to repeat. */
  retries?: number;
  fetch?: typeof fetch;
}

export type InvoiceStatus = "Open" | "Cancelled" | "Expired" | "Received" | "Paid";

export interface InvoiceInfo {
  invoice_address: string;
  invoice: { data: { payment_hash: string } };
  status: InvoiceStatus;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class FiberRpc {
  constructor(private readonly options: FiberRpcOptions) {}

  async call<T>(method: string, params: unknown = [], opts: { retry?: boolean } = {}): Promise<T> {
    const tries = (opts.retry ? (this.options.retries ?? 2) : 0) + 1;
    let last: unknown;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        return await this.once<T>(method, params);
      } catch (error) {
        last = error;
        // A node that answered with an error is not asked again; only a lost connection is.
        if (error instanceof RpcFailure && error.code !== null) throw error;
        if (attempt < tries) await sleep(250 * 2 ** (attempt - 1));
      }
    }
    throw last;
  }

  private async once<T>(method: string, params: unknown): Promise<T> {
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(this.options.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
        },
        // The node takes one object as a one-item list.
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: Array.isArray(params) ? params : [params] }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
    } catch (error) {
      throw new RpcFailure(method, null, `no answer (${error instanceof Error ? error.message : String(error)})`);
    }
    let body: { result?: T; error?: { code: number; message: string } };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new RpcFailure(method, null, `unreadable answer (HTTP ${response.status})`);
    }
    if (body.error) throw new RpcFailure(method, body.error.code, body.error.message);
    return body.result as T;
  }

  /** Reading is always safe to repeat. */
  getInvoice(paymentHash: string): Promise<InvoiceInfo> {
    return this.call<InvoiceInfo>("get_invoice", { payment_hash: paymentHash }, { retry: true });
  }

  /**
   * Cancels a held invoice. Repeating it is safe: an invoice that is already cancelled
   * is reported as cancelled and the call counts as done.
   */
  async cancelInvoice(paymentHash: string): Promise<void> {
    try {
      await this.call("cancel_invoice", { payment_hash: paymentHash }, { retry: true });
    } catch (error) {
      if (error instanceof RpcFailure && /cancel/i.test(error.message)) {
        const now = await this.getInvoice(paymentHash);
        if (now.status === "Cancelled") return;
      }
      throw error;
    }
  }

  lspStatus(): Promise<{ public_node_id: string; registered_tenants: string; active_tenants: string }> {
    return this.call("lsp_get_status", [], { retry: true });
  }
}
export * from "./janitor.js";
