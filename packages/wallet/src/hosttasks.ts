/** What the engine asks a host's wallet to do. The wallet runs this when it opens and every 15 seconds while it stays open. */
export type HostTask =
  | { rsvp: string; kind: "invoice"; hash: string; amount: number; finalExpiryDeltaMs: number | null; since: number }
  | { rsvp: string; kind: "cancel"; hash: string; since: number }
  | { rsvp: string; kind: "settle"; hash: string; secret: string; since: number };

/** One small payment to an attendee: their own ready-made invoice. */
export interface PayoutTask {
  id: number;
  rsvp: string;
  amount: number;
  invoice: string;
  hash: string;
}

export interface HostTaskApi {
  tasks(): Promise<HostTask[]>;
  done(rsvp: string, kind: HostTask["kind"], invoice?: string): Promise<void>;
  /** The no-show money owed to attendees, ready to pay. Absent for a host that does not share. */
  payouts?(): Promise<PayoutTask[]>;
  payoutDone?(id: number): Promise<void>;
}

export type TakenState = "taken" | "not_yet" | "gone";

export interface HostWallet {
  createInvoice(hash: string, amount: number, finalExpiryDeltaMs: number): Promise<string>;
  /** Has this wallet taken the guest's transfer for the hash? */
  state(hash: string): Promise<TakenState>;
  settle(hash: string, secret: string): Promise<void>;
  cancel(hash: string): Promise<void>;
  /** Pays an attendee's ready invoice. Checks that the invoice asks for exactly this amount and refuses otherwise. */
  pay?(invoice: string, amountCkb: number, hash: string): Promise<void>;
}

export interface TaskReport {
  invoices: number;
  cancels: number;
  settles: number;
  payouts: number;
  /** Tasks left for the next round, with the plain reason. */
  waiting: { rsvp: string; kind: string; why: string }[];
}

/**
 * One round. The order matters: a deposit is cancelled or settled only after this wallet has taken the guest's
 * transfer, never before, because a wallet refuses a transfer for an invoice that is already cancelled.
 */
export async function processHostTasks(api: HostTaskApi, wallet: HostWallet): Promise<TaskReport> {
  const report: TaskReport = { invoices: 0, cancels: 0, settles: 0, payouts: 0, waiting: [] };
  const tasks = await api.tasks();
  // Invoices first, so guests can lock; then the decisions.
  const order = { invoice: 0, settle: 1, cancel: 2 } as const;
  for (const task of [...tasks].sort((a, b) => order[a.kind] - order[b.kind])) {
    try {
      if (task.kind === "invoice") {
        const invoice = await wallet.createInvoice(task.hash, task.amount, task.finalExpiryDeltaMs ?? 3 * 86_400_000);
        await api.done(task.rsvp, "invoice", invoice);
        report.invoices++;
        continue;
      }
      const state = await wallet.state(task.hash);
      if (state === "not_yet") {
        report.waiting.push({ rsvp: task.rsvp, kind: task.kind, why: "the guest's transfer has not reached this wallet yet" });
        continue;
      }
      if (task.kind === "settle") {
        if (state === "taken") await wallet.settle(task.hash, task.secret);
        await api.done(task.rsvp, "settle");
        report.settles++;
      } else {
        if (state === "taken") await wallet.cancel(task.hash);
        await api.done(task.rsvp, "cancel");
        report.cancels++;
      }
    } catch (error) {
      report.waiting.push({ rsvp: task.rsvp, kind: task.kind, why: error instanceof Error ? error.message : String(error) });
    }
  }
  // The no-show money goes out after the deposits are settled: the engine only lists these once the money has arrived.
  if (api.payouts && api.payoutDone && wallet.pay) {
    for (const p of await api.payouts()) {
      try {
        await wallet.pay(p.invoice, p.amount, p.hash);
        await api.payoutDone(p.id);
        report.payouts++;
      } catch (error) {
        report.waiting.push({ rsvp: p.rsvp, kind: "payout", why: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return report;
}
