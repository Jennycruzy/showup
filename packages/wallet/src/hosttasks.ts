/** What the engine asks a host's wallet to do. The wallet runs this when it opens and every 15 seconds while it stays open. */
export type HostTask =
  | { rsvp: string; kind: "invoice"; hash: string; amount: number; finalExpiryDeltaMs: number | null; since: number }
  | { rsvp: string; kind: "cancel"; hash: string; since: number }
  | { rsvp: string; kind: "settle"; hash: string; secret: string; since: number };

export interface HostTaskApi {
  tasks(): Promise<HostTask[]>;
  done(rsvp: string, kind: HostTask["kind"], invoice?: string): Promise<void>;
}

export type TakenState = "taken" | "not_yet" | "gone";

export interface HostWallet {
  createInvoice(hash: string, amount: number, finalExpiryDeltaMs: number): Promise<string>;
  /** Has this wallet taken the guest's transfer for the hash? */
  state(hash: string): Promise<TakenState>;
  settle(hash: string, secret: string): Promise<void>;
  cancel(hash: string): Promise<void>;
}

export interface TaskReport {
  invoices: number;
  cancels: number;
  settles: number;
  /** Tasks left for the next round, with the plain reason. */
  waiting: { rsvp: string; kind: string; why: string }[];
}

/**
 * One round. The order matters: a deposit is cancelled or settled only after this wallet has taken the guest's
 * transfer, never before, because a wallet refuses a transfer for an invoice that is already cancelled.
 */
export async function processHostTasks(api: HostTaskApi, wallet: HostWallet): Promise<TaskReport> {
  const report: TaskReport = { invoices: 0, cancels: 0, settles: 0, waiting: [] };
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
  return report;
}
