// The stress proof: lock N deposits at once, then release half at the door and let the other half be no-shows, and time every step.
// It runs on the real test network with wallets we run (labelled JUDGE, because a judge started it). The table fills in as it goes.
import { eventTag, newSalt } from "@showup/engine";
import { makeDoorPass } from "@showup/engine";
import type { Engine } from "./engine/engine.js";

/** How long one look at a lock may take before it counts as "not yet". */
const LOOK_TIMEOUT_MS = 20_000;

/** One look at a lock: false when it fails or takes longer than the limit. */
function lookOnce(look: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), timeoutMs)));
  return Promise.race([look.catch(() => false), late]).finally(() => clearTimeout(timer));
}

export interface ProofPayer {
  /** Pays one deposit invoice from a guest wallet of ours; several may be in flight at once. */
  pay(invoice: string): Promise<void>;
  /** Takes released deposits back into the guest wallet. */
  takeBack(hashes: string[]): Promise<void>;
  /** False for a wallet that has stopped (its library paused it); such a wallet is left out of a run. */
  ok?(): boolean;
}

export interface ProofDeps {
  engine: Engine;
  hostId: string;
  /** The host's door key, for the check-in codes. */
  doorSecret(): string;
  /** `slot` is the deposit's number in the run, so the host's wallets can be used evenly. */
  makeInvoice(hostId: string, hash: string, amountCkb: number, finalDeltaMs: number, slot: number): Promise<string>;
  payers: ProofPayer[];
  now?: () => number;
  /** Where finished runs are kept. */
  save?(runs: ProofRun[]): void;
  /** Milliseconds from the start of a run to the start of its event. */
  leadMs?: number;
  graceMin?: number;
  /** Minutes before the start at which locking stops. */
  lockCloseMin?: number;
  /** The most an admin-started run may lock (scripted runs of ours). */
  adminMax?: number;
  /** One line per step of every paying wallet, so a wallet that stops shows where. */
  log?(line: string): void;
  /** How long a run waits for its deposits to lock before it calls one not locked. */
  lockWaitMs?: number;
}

export interface ProofRow {
  n: number;
  rsvp: string;
  /** What this deposit is going to do: come (released at the door) or not (claimed after the grace time). */
  plan: "come" | "no-show";
  lockMs: number | null;
  state: string;
  /** Milliseconds from the decision (check-in or end of grace) to the final state. */
  decideMs: number | null;
  /** For released deposits: milliseconds from the check-in to the money back in the guest's wallet. */
  moneyBackMs: number | null;
}

export interface ProofRun {
  id: string;
  label: "JUDGE" | "OURS";
  network: "CKB testnet";
  n: number;
  /** CKB each deposit locks. */
  deposit: number;
  event: string;
  stage: "preparing" | "locking" | "checking in" | "waiting for no-shows" | "done" | "failed";
  startedAt: number;
  finishedAt: number | null;
  rows: ProofRow[];
  /** Time for all N deposits to be locked, from the first payment. */
  allLockedMs: number | null;
  message?: string;
}

export const MAX_PROOF = 50;

/** Every look at the node costs the same however many deposits there are, so a bigger run looks less often per deposit. */
export const lookEveryMs = (n: number): number => 500 * Math.max(1, Math.ceil(n / 50));

export class ProofRunner {
  private readonly runs: ProofRun[] = [];
  private current: ProofRun | null = null;
  private readonly now: () => number;

  constructor(private readonly d: ProofDeps) {
    this.now = d.now ?? Date.now;
  }

  list(): ProofRun[] {
    return [...this.runs].reverse();
  }

  get(id: string): ProofRun | undefined {
    return this.runs.find((r) => r.id === id);
  }

  busy(): boolean {
    return this.current !== null;
  }

  /** Starts a run in the background and returns it at once. Only one run at a time. */
  start(n: number, options: { admin?: boolean; deposit?: number } = {}): ProofRun {
    const max = options.admin ? this.d.adminMax ?? MAX_PROOF : MAX_PROOF;
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`A proof run locks between 1 and ${max} deposits.`);
    const deposit = options.admin ? options.deposit ?? 10 : 10;
    if (!Number.isInteger(deposit) || deposit < 1 || deposit > 10) throw new Error("A deposit in a proof run is between 1 and 10 CKB.");
    if (this.current) throw new Error("A run is going. Wait for it to finish; it takes a few minutes.");
    if (this.d.payers.length === 0) throw new Error("The proof wallets are still being made. Try again in a few minutes.");
    const run: ProofRun = { id: `p-${this.now().toString(36)}`, label: options.admin ? "OURS" : "JUDGE", network: "CKB testnet", n, deposit, event: `proof-${this.now().toString(36)}`, stage: "preparing", startedAt: this.now(), finishedAt: null, rows: [], allLockedMs: null };
    this.runs.push(run);
    this.current = run;
    void this.go(run)
      .catch((error) => {
        run.stage = "failed";
        run.message = String(error instanceof Error ? error.message : error).slice(0, 200);
      })
      .finally(() => {
        run.finishedAt = this.now();
        this.current = null;
        this.d.save?.(this.runs);
      });
    return run;
  }

  private async go(run: ProofRun): Promise<void> {
    const { engine, hostId } = this.d;
    // A big run needs longer to lock before the event starts.
    const lead = this.d.leadMs ?? (run.n > MAX_PROOF ? 45 * 60_000 : 6 * 60_000);
    const graceMin = this.d.graceMin ?? 1;
    const start = this.now() + lead;
    engine.createEvent({ id: run.event, host: hostId, title: `Proof run of ${run.n}`, place: "", start, deposit: run.deposit, spots: run.n + 5, grace_min: graceMin, free_cancel_h: 0, lock_window_h: 1, lock_close_min: this.d.lockCloseMin ?? 1, door_open_min: 10, label: run.label });
    for (let i = 0; i < run.n; i++) {
      // Our proof guests keep a show-up record like any guest: a hidden tag at booking, a stamp when they check in.
      const salt = newSalt();
      const r = engine.book(run.event, `proof-${i}`, run.label, eventTag(run.event, salt));
      engine.store.db.prepare("insert or ignore into ours_salts (rsvp, event, salt) values (?,?,?)").run(r.id, run.event, salt);
      run.rows.push({ n: i + 1, rsvp: r.id, plan: i % 2 === 0 ? "come" : "no-show", lockMs: null, state: "booked", decideMs: null, moneyBackMs: null });
    }

    const payers = this.d.payers.filter((p) => p.ok?.() !== false);
    if (payers.length === 0) throw new Error("None of the proof wallets can pay right now.");
    if (payers.length < this.d.payers.length) this.d.log?.(`proof ${run.id}: ${this.d.payers.length - payers.length} of ${this.d.payers.length} paying wallets have stopped and are left out`);
    const say = (i: number, text: string) => this.d.log?.(`proof ${run.id} deposit ${i + 1} (wallet ${i % payers.length}): ${text}`);
    const began = this.now();

    // Every invoice is made first, so the payments start together.
    run.stage = "locking";
    const invoices: string[] = new Array(run.rows.length);
    let nextRow = 0;
    const makers = Array.from({ length: Math.min(run.rows.length, 12) }, async () => {
      for (let i = nextRow++; i < run.rows.length; i = nextRow++) {
        const row = run.rows[i]!;
        const prep = engine.prepareLock(row.rsvp);
        let invoice = "";
        for (let tries = 0; ; tries++) {
          say(i, `invoice asked${tries ? ` (try ${tries + 1})` : ""}`);
          try {
            invoice = await this.d.makeInvoice(hostId, prep.hash, prep.amount, prep.finalExpiryDeltaMs, i);
            say(i, `invoice got after ${this.now() - began} ms`);
            break;
          } catch (error) {
            say(i, `invoice failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`);
            if (tries >= 4) throw error;
            await new Promise((resolve) => setTimeout(resolve, 500 * (tries + 1)));
          }
        }
        engine.attachInvoice(row.rsvp, invoice, prep.finalExpiryDeltaMs);
        invoices[i] = invoice;
      }
    });
    await Promise.all(makers);

    // All deposits are paid at once, spread over our guest wallets.
    const lookMs = lookEveryMs(run.n);
    // Runs of 50 on the test network took up to 165 s for every deposit to lock; a wallet that never answers ends the wait by the clock.
    const lockWaitMs = this.d.lockWaitMs ?? (run.n > MAX_PROOF ? 600_000 : 300_000);
    const looks = Math.ceil(lockWaitMs / lookMs);
    const paying = this.now();
    await Promise.all(
      run.rows.map(async (row, i) => {
        say(i, "pay sent");
        await payers[i % payers.length]!.pay(invoices[i]!).then(
          () => say(i, `pay result: ok after ${this.now() - paying} ms`),
          (error) => say(i, `pay result: refused after ${this.now() - paying} ms: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`),
        );
        // The engine sees the lock when the host's wallet has taken the transfer.
        // The wait ends by the clock as well as by the count: a look at a wallet that no longer answers must not stretch the run.
        for (let tries = 0; tries < looks && this.now() - paying < lockWaitMs; tries++) {
          if (await lookOnce(engine.observeLock(row.rsvp), Math.min(LOOK_TIMEOUT_MS, lockWaitMs - (this.now() - paying)))) {
            row.lockMs = this.now() - paying;
            row.state = "locked";
            say(i, `lock seen after ${row.lockMs} ms`);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, lookMs));
        }
        row.state = "not locked";
        say(i, `no lock seen after ${this.now() - paying} ms`);
      }),
    );
    run.allLockedMs = this.now() - paying;

    // The door is open before the start: half check in.
    while (this.now() < start - 9 * 60_000 && (this.d.lockCloseMin ?? 1) > 0) await new Promise((resolve) => setTimeout(resolve, 2000));
    // A deposit can lock after the run stopped looking. The engine saw it: count it with its real lock time, and let it come or not as planned.
    for (const row of run.rows) {
      if (row.state !== "not locked") continue;
      const r = engine.store.rsvp(row.rsvp);
      if (r?.state === "locked" && r.locked_at) {
        row.state = "locked";
        row.lockMs = Math.max(0, r.locked_at - paying);
      }
    }
    const locked = run.rows.filter((r) => r.state === "locked");
    run.stage = "checking in";
    const secret = this.d.doorSecret();
    await Promise.all(
      locked
        .filter((r) => r.plan === "come")
        .map(async (row) => {
          const at = this.now();
          await engine.checkIn(row.rsvp, makeDoorPass(run.event, this.now(), secret)).catch(() => undefined);
          for (let tries = 0; tries < 240 && !engine.store.rsvp(row.rsvp)!.state.startsWith("released"); tries++) await new Promise((resolve) => setTimeout(resolve, 250));
          const state = engine.store.rsvp(row.rsvp)!.state;
          row.state = state;
          row.decideMs = this.now() - at;
        }),
    );
    // The guests' wallets take the money back.
    const back = this.now();
    const released = locked.filter((r) => r.plan === "come" && r.state.startsWith("released"));
    await Promise.all(
      payers.map((payer, p) => {
        const mine = released.filter((_, i) => i % payers.length === p);
        return mine.length ? payer.takeBack(mine.map((r) => engine.store.rsvp(r.rsvp)!.hash)).catch(() => undefined) : undefined;
      }),
    );
    for (const row of released) row.moneyBackMs = this.now() - back;

    // The rest are no-shows: the keeper claims them when the grace time ends.
    run.stage = "waiting for no-shows";
    const graceEnd = start + graceMin * 60_000;
    const noShows = locked.filter((r) => r.plan === "no-show");
    const limit = graceEnd + 4 * 60_000;
    while (this.now() < limit && noShows.some((r) => !engine.store.rsvp(r.rsvp)!.state.startsWith("claimed"))) await new Promise((resolve) => setTimeout(resolve, 1000));
    for (const row of noShows) {
      row.state = engine.store.rsvp(row.rsvp)!.state;
      // From the end of the grace time to the moment the deposit was paid to the host, as the engine logged it.
      const claimed = engine.store.log(row.rsvp).find((l) => l.to_state.startsWith("claimed"));
      row.decideMs = claimed ? Math.max(0, claimed.at - graceEnd) : null;
    }
    run.stage = "done";
  }
}

/** The medians and the slowest of a finished run, for the summary line. */
export function summarize(run: ProofRun): { lockedCount: number; lockMedianMs: number | null; lockSlowestMs: number | null; releasedCount: number; claimedCount: number; moneyBackMedianMs: number | null } {
  const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : null);
  const locks = run.rows.map((r) => r.lockMs).filter((x): x is number => x !== null);
  const backs = run.rows.map((r) => r.moneyBackMs).filter((x): x is number => x !== null);
  return {
    lockedCount: locks.length,
    lockMedianMs: med(locks),
    lockSlowestMs: locks.length ? Math.max(...locks) : null,
    releasedCount: run.rows.filter((r) => r.state.startsWith("released")).length,
    claimedCount: run.rows.filter((r) => r.state.startsWith("claimed")).length,
    moneyBackMedianMs: med(backs),
  };
}
