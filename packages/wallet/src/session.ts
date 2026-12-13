import type { FiberLspClient, Hex, ParsedInvoice, PaymentInfo } from "fiber-lsp-sdk";

/** The codes a screen turns into a plain sentence. */
export type WalletCode = "ROUTE_REFUSED" | "LOCK_FAILED" | "NO_ROUTE" | "REFUND_PENDING" | "NOT_READY" | "TAKEN_AFTER_RELEASE";

/** A payment that finished as paid, not as refunded. */
const settled = (info: Pick<PaymentInfo, "status">): boolean => info.status === "Success" || info.status === "Paid";

const taken = (): WalletError => new WalletError("TAKEN_AFTER_RELEASE", "This deposit was taken after it was released.");

export class WalletError extends Error {
  constructor(
    readonly code: WalletCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A deposit is only paid over one hop: from this wallet to our own LSP and on to the host.
 * An invoice whose route hint is another node is refused before anything is sent.
 */
export function assertOneHop(invoice: Pick<ParsedInvoice, "trampolineHint" | "signed">, lspPublicKey: string): void {
  if (!invoice.signed || invoice.trampolineHint !== lspPublicKey) {
    throw new WalletError("ROUTE_REFUSED", "This deposit does not go through our network service, so it was not sent.");
  }
}

type PayClient = Pick<FiberLspClient, "parseInvoice" | "payInvoice">;

/** Locks a deposit: checks the route, pays, and turns library errors into codes. */
export async function lockDeposit(
  client: PayClient,
  options: { channelId: Hex; invoice: string; maxFee: bigint; lspPublicKey: string },
): Promise<PaymentInfo> {
  assertOneHop(client.parseInvoice(options.invoice), options.lspPublicKey);
  try {
    return await client.payInvoice({ channelId: options.channelId, invoice: options.invoice, maxFee: options.maxFee });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "NOT_READY" || code === "CONFLICT") throw new WalletError("NOT_READY", "Your wallet is still finishing the last step. Try again in a moment.");
    if (/no path|route/i.test(String((error as Error).message))) throw new WalletError("NO_ROUTE", "The network is busy. Nothing left your wallet. Try again in a minute.");
    throw new WalletError("LOCK_FAILED", "We couldn't lock your deposit. Nothing left your wallet. Try again.");
  }
}

type RefundClient = Pick<FiberLspClient, "approveRefund">;
type RefundsClient = Pick<FiberLspClient, "approveRefunds">;

/**
 * Takes a released deposit back: approves the refund and repeats until the payment record is finished.
 * Safe to run again at any time, for example on every open.
 */
export async function finishRefund(
  client: RefundClient,
  paymentHash: Hex,
  options: { intervalMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<PaymentInfo> {
  const { intervalMs = 1500, timeoutMs = 120_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = options;
  const end = now() + timeoutMs;
  for (;;) {
    const info = await client.approveRefund({ paymentHash });
    if (settled(info)) throw taken();
    if (info.complete) return info;
    if (now() > end) throw new WalletError("REFUND_PENDING", "Released. It's back in your wallet as soon as this page finishes syncing.");
    await sleep(intervalMs);
  }
}

/** A read that must never crash the screen: the library throws from some reads when its state is mid-update. */
export async function safely<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

/** The same for several released deposits at once: one pass over the wallet per round. */
export async function finishRefunds(
  client: RefundsClient,
  paymentHashes: Hex[],
  options: { intervalMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<PaymentInfo[]> {
  const { intervalMs = 1500, timeoutMs = 300_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = options;
  const end = now() + timeoutMs;
  for (;;) {
    const infos = await client.approveRefunds({ paymentHashes });
    if (infos.some(settled)) throw taken();
    if (infos.every((i) => i.complete)) return infos;
    if (now() > end) throw new WalletError("REFUND_PENDING", "Released. It's back in your wallet as soon as this page finishes syncing.");
    await sleep(intervalMs);
  }
}
