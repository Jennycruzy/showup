import { randomUUID } from "node:crypto";
import {
  EngineError,
  checkArrivedMark,
  checkDoorPass,
  deadlineStatus,
  finalExpiryDelta,
  freeCancelEnd,
  graceEnd,
  graceEnded,
  hardDeadline,
  isFinal,
  keeperAction,
  lockClosesAt,
  lockWindow,
  markArrived,
  newSecret,
  openSecret,
  sealSecret,
  signNotice,
  waive,
  cancel,
  checkIn,
  eventCancelled,
  cancelOutcome,
  HOUR,
  type ArrivedMark,
  type Decision,
  type DoorPass,
  type EventTimes,
  type Notice,
  type NoticeKind,
  type RsvpState,
} from "@showup/engine";
import type { NoShowTo } from "@showup/engine";
import { Payouts } from "./payouts.js";
import { safeCancel, type NodePorts } from "./ports.js";
import type { EventRow, RsvpRow, Store } from "./store.js";

/** How many payouts to attendees are sent at the same moment. */
const PAYOUT_PARALLEL = 6;

export interface EngineConfig {
  /** Seals the deposit secrets in the database. */
  sealKey: string;
  /** Signs release notices. */
  signKey: string;
  now?: () => number;
  newId?: () => string;
  /** After a decision waits for the host's wallet, ask again this often for this long, so a wallet that signs in a second is noticed in a second. Zero turns it off. */
  followUp?: { stepMs: number; maxMs: number };
  /** How long a call that records a decision waits for the nodes before it answers anyway. */
  answerWithinMs?: number;
  /** How long one look at a host wallet may take before the engine treats it as "not yet". */
  lookWithinMs?: number;
  /**
   * For the cheat-check test only. When on, a deposit at an event of ours that is released is settled to the host's wallet anyway, the way a dishonest
   * engine or host would, so the guest's wallet can be shown catching it. Never set on a server that holds anyone's real deposits.
   */
  testAttack?: boolean;
  /** How long one keeper pass waits for its work before it goes on; slower work carries on in the background. */
  tickBudgetMs?: number;
  /** Where a refusal from a host's wallet is written, once per deposit. */
  log?: (line: string) => void;
  /** How long one keeper pass waits for the sharing of no-show money. */
  shareBudgetMs?: number;
  /** Called once for every deposit that reaches a decided state, for the evidence file. */
  onFinal?: (rsvp: RsvpRow, log: { at: number; actor: string; from_state: string; to_state: string; reason: string; node?: unknown }[], pendingSince: number | null) => void;
}

export type Label = "OURS" | "JUDGE" | "PUBLIC";

const times = (e: EventRow): EventTimes => ({ start: e.start, graceMin: e.grace_min, freeCancelHours: e.free_cancel_h, doorOpensBeforeMin: e.door_open_min, lockClosesBeforeMin: e.lock_close_min });
const HOLDS_NO_SPOT: RsvpState[] = ["expired_unlocked", "released_cancel"];
export const holdsSpot = (s: RsvpState): boolean => !HOLDS_NO_SPOT.includes(s);

const ASK_AGAIN_FIRST_MS = 10_000;
const ASK_AGAIN_MAX_MS = 15 * 60_000;

/**
 * The node ports with a time limit on every look at a host wallet's invoice. A wallet that no longer answers then fails the look
 * (each caller already treats a failed look as "not yet" or "waiting for the host") instead of holding up the keeper's pass for
 * every other event. Reads the port at call time, so a port replaced later keeps the limit.
 */
function limitLooks(ports: NodePorts, ms: () => number): NodePorts {
  return new Proxy(ports, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      if (prop !== "invoiceState" && prop !== "legExpiries") return value.bind(target);
      return (hash: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("the host's wallet did not answer in time")), ms());
        });
        return Promise.race([(value as (h: string) => Promise<unknown>).call(target, hash), late]).finally(() => clearTimeout(timer));
      };
    },
  });
}

export class Engine {
  private readonly now: () => number;
  private readonly newId: () => string;
  /** The sharing of no-show money among the people who came. */
  readonly payouts: Payouts;

  readonly ports: NodePorts;

  constructor(
    readonly store: Store,
    ports: NodePorts,
    private readonly cfg: EngineConfig,
  ) {
    this.ports = limitLooks(ports, () => this.cfg.lookWithinMs ?? 15_000);
    this.payouts = new Payouts(store);
    this.now = cfg.now ?? Date.now;
    this.newId = cfg.newId ?? (() => randomUUID());
  }

  // ---- setting up -------------------------------------------------------------------------------------------

  createHost(input: { id: string; name: string; currency?: string; doorPub: string; ours?: boolean }): void {
    this.store.insertHost({ id: input.id, name: input.name, currency: input.currency ?? "CKB", door_pub: input.doorPub, ours: input.ours ? 1 : 0, created: this.now() });
  }

  createEvent(input: Omit<EventRow, "id" | "created" | "status" | "kind" | "end_at" | "lock_close_min" | "door_open_min" | "trusted"> & { trusted?: "off" | "half"; id?: string; endAt?: number | null; lock_close_min?: number; door_open_min?: number; noshow_to?: NoShowTo }): EventRow {
    const row: EventRow = { id: input.id ?? this.newId(), host: input.host, kind: "EVENT", title: input.title, place: input.place, start: input.start, end_at: input.endAt ?? null, spots: input.spots, deposit: input.deposit, grace_min: input.grace_min, free_cancel_h: input.free_cancel_h, lock_window_h: input.lock_window_h, lock_close_min: input.lock_close_min ?? 240, door_open_min: input.door_open_min ?? 180, label: input.label, status: "active", trusted: input.trusted ?? "off", created: this.now() };
    if (!this.store.host(row.host)) throw new EngineError("BAD_REQUEST");
    this.store.insertEvent(row);
    if (input.noshow_to) this.payouts.setNoShowTo(row.id, input.noshow_to);
    return row;
  }

  // ---- RSVP and locking -------------------------------------------------------------------------------------

  spotsTaken(eventId: string): number {
    return this.store.rsvpsOf(eventId).filter((r) => holdsSpot(r.state) && r.waitlist_pos === null).length;
  }

  /** True while a guest can still hold a spot: the event is on and its lock has not closed. */
  bookingOpen(ev: EventRow): boolean {
    return ev.status === "active" && this.now() <= lockClosesAt(times(ev));
  }

  /** A guest RSVPs. Nothing moves yet: the deposit locks later, in the lock window. */
  book(eventId: string, guestRef: string, label: Label = "PUBLIC", tag?: string): RsvpRow {
    const ev = this.store.event(eventId);
    if (!ev || ev.status !== "active") throw new EngineError("BAD_REQUEST");
    const now = this.now();
    if (now > lockClosesAt(times(ev))) throw new EngineError("BOOKING_CLOSED");
    const full = this.spotsTaken(eventId) >= ev.spots;
    const waiting = this.store.rsvpsOf(eventId).filter((r) => r.waitlist_pos !== null).length;
    const { secret, hash } = newSecret();
    const id = this.newId();
    const window = lockWindow(times(ev), ev.lock_window_h, now);
    this.store.insertRsvp({ id, event: eventId, label, guest_ref: guestRef, hash, secret_enc: sealSecret(secret, hash, this.cfg.sealKey), state: window === "open" ? "booked" : "waiting_lock", waitlist_pos: full ? waiting + 1 : null, created: now, tag: tag ?? null });
    return this.store.rsvp(id)!;
  }

  /** The numbers a wallet needs to lock: the hash for the host's invoice, how long to hold, how much. */
  prepareLock(rsvpId: string): { hash: string; finalExpiryDeltaMs: number; amount: number } {
    const r = this.must(rsvpId);
    const ev = this.mustEvent(r.event);
    if (r.waitlist_pos !== null) throw new EngineError("EVENT_FULL");
    if (r.state !== "booked" && r.state !== "waiting_lock") throw new EngineError("ALREADY_DECIDED");
    const now = this.now();
    const window = lockWindow(times(ev), ev.lock_window_h, now);
    if (window === "too_early") throw new EngineError("TOO_FAR", { days: ((d) => (d === 1 ? "1 day" : `${d} days`))(Math.ceil(ev.lock_window_h / 24)), date: new Date(ev.start - ev.lock_window_h * HOUR).toISOString().slice(0, 10) });
    if (window === "closed") throw new EngineError("BAD_REQUEST");
    return { hash: r.hash, finalExpiryDeltaMs: finalExpiryDelta(times(ev), now), amount: r.amount ?? ev.deposit };
  }

  /** The lock numbers, or null when this deposit cannot be locked now. */
  prepareLockSafe(rsvpId: string): { hash: string; finalExpiryDeltaMs: number; amount: number } | null {
    try {
      return this.prepareLock(rsvpId);
    } catch {
      return null;
    }
  }

  attachInvoice(rsvpId: string, invoice: string, finalDeltaMs: number): void {
    this.must(rsvpId);
    this.store.setInvoice(rsvpId, invoice, finalDeltaMs);
  }

  /** Looks at the invoice; when the host's wallet has taken the guest's transfer, the deposit is locked. */
  async observeLock(rsvpId: string): Promise<boolean> {
    const r = this.must(rsvpId);
    if (r.state === "locked") return true;
    if ((r.state !== "booked" && r.state !== "waiting_lock") || !r.invoice) return false;
    const st = await this.ports.invoiceState(r.hash);
    if (st.status !== "Received") return false;
    const legs = await this.ports.legExpiries(r.hash);
    const now = this.now();
    this.store.move(r.id, "locked", "engine", "the host's wallet took the transfer", now, { legs }, { deadline: hardDeadline(legs), locked_at: now });
    this.store.db.prepare("update rsvps set refund_by = ? where id = ?").run(legs.length ? Math.max(...legs) : null, r.id);
    return true;
  }

  // ---- decisions --------------------------------------------------------------------------------------------

  async checkIn(rsvpId: string, pass: DoorPass): Promise<Decision> {
    const r = this.must(rsvpId);
    const ev = this.mustEvent(r.event);
    const host = this.store.host(ev.host)!;
    const code = checkDoorPass(pass, ev.id, host.door_pub, this.now());
    if (code === "old" || code === "future") throw new EngineError("CODE_OLD");
    if (code !== "ok") throw new EngineError("BAD_REQUEST");
    const d = await this.apply(r, checkIn(r.state, times(ev), this.now()), "guest", "checked_in");
    this.payouts.markCame(r.id);
    return d;
  }

  async arrived(rsvpId: string, mark: ArrivedMark): Promise<Decision> {
    const r = this.must(rsvpId);
    const ev = this.mustEvent(r.event);
    const host = this.store.host(ev.host)!;
    if (!checkArrivedMark(mark, ev.id, r.id, host.door_pub, this.now())) throw new EngineError("BAD_REQUEST");
    const d = await this.apply(r, markArrived(r.state, times(ev), this.now()), "host", "released");
    this.payouts.markCame(r.id);
    return d;
  }

  async waive(rsvpId: string): Promise<Decision> {
    const r = this.must(rsvpId);
    return this.apply(r, waive(r.state), "host", "released");
  }

  /** What cancelling would do right now, shown before the tap. */
  cancelPreview(rsvpId: string): "released" | "claimed" {
    const r = this.must(rsvpId);
    return cancelOutcome(times(this.mustEvent(r.event)), this.now());
  }

  async guestCancel(rsvpId: string): Promise<Decision> {
    const r = this.must(rsvpId);
    if (r.state === "booked" || r.state === "waiting_lock") {
      // Nothing is locked: the spot goes back and nothing is charged. A transfer that is on its way is given back by the host's wallet.
      this.store.move(r.id, "expired_unlocked", "guest", "cancelled before locking", this.now());
      await this.afterUnlockedCancel(r);
      return { kind: "none" };
    }
    return this.apply(r, cancel(r.state, times(this.mustEvent(r.event)), this.now()), "guest", "released");
  }

  async cancelEvent(eventId: string): Promise<number> {
    const ev = this.mustEvent(eventId);
    this.store.setEventStatus(eventId, "cancelled");
    let released = 0;
    for (const r of this.store.rsvpsOf(eventId)) {
      if (r.state === "locked") {
        await this.apply(r, eventCancelled(r.state), "host", "released");
        released++;
      } else if (r.state === "booked" || r.state === "waiting_lock") {
        this.store.move(r.id, "expired_unlocked", "host", "the event was cancelled", this.now());
        await this.afterUnlockedCancel(r);
      }
    }
    void ev;
    return released;
  }

  /** A guest who cancelled before the host's wallet took the transfer: the host's wallet gives it back when it opens. */
  private async afterUnlockedCancel(r: RsvpRow): Promise<void> {
    const ev = this.mustEvent(r.event);
    if (r.invoice) {
      const rel = await safeCancel(this.ports, r.hash).catch(() => "waiting_for_host" as const);
      if (rel === "waiting_for_host") this.store.addTask(ev.host, r.id, "cancel", this.now());
    }
    this.promote(ev.id);
  }

  /** The next person on the waiting list gets the spot. */
  promote(eventId: string): RsvpRow | null {
    const ev = this.mustEvent(eventId);
    if (ev.status !== "active") return null;
    if (this.spotsTaken(eventId) >= ev.spots) return null;
    const next = this.store.rsvpsOf(eventId).filter((x) => x.waitlist_pos !== null && !isFinal(x.state)).sort((a, b) => (a.waitlist_pos ?? 0) - (b.waitlist_pos ?? 0))[0];
    if (!next) return null;
    this.store.db.prepare("update rsvps set waitlist_pos = null where id = ?").run(next.id);
    return this.store.rsvp(next.id)!;
  }

  /** Records the engine's decision, signs the notice the guest keeps, then tries to carry it out. */
  private async apply(r: RsvpRow, d: Decision, actor: string, noticeKind: NoticeKind | "released"): Promise<Decision> {
    if (d.kind === "refuse") throw new EngineError(d.code);
    if (d.kind === "none") return d;
    const now = this.now();
    this.store.setPending(r.id, d.to, now);
    if (d.kind === "release") {
      const kind: NoticeKind = noticeKind === "checked_in" ? "checked_in" : "released";
      const notice = signNotice({ rsvp: r.id, hash: r.hash, kind, outcome: d.to, at: now }, this.cfg.signKey);
      if (!this.store.notices(r.id).some((n) => (n.body as Notice).outcome === d.to)) this.store.addNotice(r.id, kind, notice, now);
    }
    // The decision is recorded and the notice is signed, so the caller gets its answer now. Reaching the nodes can be slow
    // (a wallet that was put to sleep has to wake first): it carries on in the background, and the keeper finishes it if it must.
    const work = this.carryOut(r.id, actor, d.reason).catch(() => "waiting_for_host" as const);
    const quick = await Promise.race([work, new Promise<"slow">((resolve) => setTimeout(() => resolve("slow"), this.cfg.answerWithinMs ?? 3000).unref())]);
    if (quick !== "done") {
      this.followUp(r.id, actor, d.reason);
      if (quick === "slow") void work;
    }
    return d;
  }

  private readonly following = new Set<string>();
  /** Deposits the keeper is working on right now. */
  private readonly keeping = new Set<string>();
  /** A decided deposit that its host's wallet has not taken yet is asked about again later each time, not on every pass. */
  private readonly askAgain = new Map<string, { at: number; tries: number }>();

  /** Asks again soon, in the background, until the nodes confirm or the time is up; the keeper carries on after that. */
  private followUp(rsvpId: string, actor: string, reason: string): void {
    const { stepMs, maxMs } = this.cfg.followUp ?? { stepMs: 300, maxMs: 20_000 };
    if (maxMs <= 0 || this.following.has(rsvpId)) return;
    this.following.add(rsvpId);
    const end = Date.now() + maxMs;
    const again = async () => {
      try {
        const res = await this.carryOut(rsvpId, actor, reason);
        if (res !== "waiting_for_host" || Date.now() > end) return void this.following.delete(rsvpId);
      } catch {
        if (Date.now() > end) return void this.following.delete(rsvpId);
      }
      setTimeout(() => void again(), stepMs).unref();
    };
    setTimeout(() => void again(), stepMs).unref();
  }

  /** Carries out a recorded decision as far as the nodes allow. Safe to call again at any time. */
  async carryOut(rsvpId: string, actor = "engine", reason?: string): Promise<"done" | "waiting_for_host" | "nothing"> {
    const r = this.must(rsvpId);
    if (r.state !== "locked" || !r.pending_to) return "nothing";
    const ev = this.mustEvent(r.event);
    const to = r.pending_to;
    const why = reason ?? `decided: ${to}`;
    if (this.cfg.testAttack && ev.label === "OURS" && to.startsWith("released")) {
      const secret = openSecret(r.secret_enc, r.hash, this.cfg.sealKey);
      const taken = await this.ports.settleForHost(ev.host, r.hash, secret).catch(() => false);
      if (taken) {
        this.finalize(r, to, actor, `${why} (test attack: settled to the host anyway)`, { paid: true, testAttack: true });
        this.store.finishTask(r.id, "cancel", this.now());
        return "done";
      }
    }
    if (to.startsWith("released") || to === "timed_out") {
      const t0 = Date.now();
      const rel = await safeCancel(this.ports, r.hash);
      const t1 = Date.now();
      let t2 = t1;
      if (rel === "waiting_for_host") {
        this.store.addTask(ev.host, r.id, "cancel", this.now());
        // A wallet we run signs at once; any other host's wallet signs when it next opens.
        await this.ports.cancelForHost(ev.host, r.hash).catch(() => false);
        t2 = Date.now();
        if ((await safeCancel(this.ports, r.hash)) !== "cancelled") return "waiting_for_host";
      }
      this.finalize(r, to, actor, why, { cancelled: true, ms: { cancelAtLsp: t1 - t0, hostWallet: t2 - t1, confirm: Date.now() - t2 } });
      this.store.finishTask(r.id, "cancel", this.now());
      this.store.resolveAlerts(`${r.id}:waiting`);
      return "done";
    }
    // claim: the host's wallet settles with the secret
    const st = await this.ports.invoiceState(r.hash);
    if (st.status === "Paid") {
      this.finalize(r, to, actor, why, { paid: true });
      this.store.finishTask(r.id, "settle", this.now());
      return "done";
    }
    this.store.addTask(ev.host, r.id, "settle", this.now());
    const secret = openSecret(r.secret_enc, r.hash, this.cfg.sealKey);
    const handled = await this.ports.settleForHost(ev.host, r.hash, secret).catch((e) => {
      if (!this.askAgain.has(r.id)) this.cfg.log?.(`deposit ${r.id}: the host's wallet did not settle it: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
      return false;
    });
    if (handled && (await this.ports.invoiceState(r.hash)).status === "Paid") {
      this.finalize(r, to, actor, why, { paid: true });
      this.store.finishTask(r.id, "settle", this.now());
      return "done";
    }
    return "waiting_for_host";
  }

  private finalize(r: RsvpRow, to: RsvpState, actor: string, why: string, resp: unknown): void {
    const moved = this.store.move(r.id, to, actor, why, this.now(), resp);
    if (moved.changed) this.cfg.onFinal?.(this.store.rsvp(r.id)!, this.store.log(r.id), r.pending_since);
  }

  /** The secret, for the host's own wallet, only for a deposit the rule has decided to pay out. */
  secretForSettling(rsvpId: string): string {
    const r = this.must(rsvpId);
    if (r.state !== "locked" || !r.pending_to?.startsWith("claimed")) throw new EngineError("ALREADY_DECIDED");
    return openSecret(r.secret_enc, r.hash, this.cfg.sealKey);
  }

  // ---- the keeper -------------------------------------------------------------------------------------------

  /** One pass of the keeper. Everything in it can be run again after a crash. */
  async tick(): Promise<{ claimed: number; released: number; expired: number; alerts: number; ms?: { locks: number; deposits: number; share: number } }> {
    const now = this.now();
    const t0 = Date.now();
    const out = { claimed: 0, released: 0, expired: 0, alerts: 0 };
    // locks that landed
    for (const ev of this.activeEvents()) {
      for (const r of this.store.rsvpsOf(ev.id, ["booked", "waiting_lock"])) {
        if (r.invoice) await this.observeLock(r.id).catch(() => false);
        const fresh = this.store.rsvp(r.id)!;
        if ((fresh.state === "booked" || fresh.state === "waiting_lock") && now > lockClosesAt(times(ev))) {
          this.store.move(r.id, "expired_unlocked", "keeper", "not locked in time", now);
          await this.afterUnlockedCancel(fresh);
          out.expired++;
        }
      }
    }
    const t1 = Date.now();
    // Deposits are looked after side by side, and a slow wallet never holds up the others: each deposit is worked on at most once at a
    // time, the pass waits only a short while for the work, and a deposit that is still waiting for its host's wallet is picked up again
    // by a later pass without a second attempt running.
    const work: Promise<unknown>[] = [];
    for (const r of this.store.lockedRsvps()) {
      if (this.keeping.has(r.id)) continue;
      this.keeping.add(r.id);
      work.push(this.keepOne(r, now, out).catch(() => undefined).finally(() => this.keeping.delete(r.id)));
    }
    await Promise.race([Promise.all(work), new Promise((resolve) => setTimeout(resolve, this.cfg.tickBudgetMs ?? 8000).unref())]);
    const t2 = Date.now();
    // Sharing no-show money has its own short allowance: whatever is slower carries on in the background.
    this.startDeliveryCheck();
    await Promise.race([Promise.all([this.startSharing(now), this.delivering]), new Promise((resolve) => setTimeout(resolve, this.cfg.shareBudgetMs ?? 1500).unref())]);
    return { ...out, ms: { locks: t1 - t0, deposits: t2 - t1, share: Date.now() - t2 } };
  }

  /**
   * Once every deposit of an event is decided, shares the no-show money among the people who came, and, for hosts whose wallet we run,
   * pays it. A host's own wallet is asked for the same payments through its tasks. Only one of these runs at a time, and the keeper's
   * pass never waits on it for longer than its budget.
   */
  private sharing: Promise<void> | null = null;
  private lastDeliveryCheck = 0;

  private startSharing(now: number): Promise<void> {
    if (!this.sharing) this.sharing = this.sharePayouts(now).catch(() => undefined).finally(() => (this.sharing = null));
    return this.sharing;
  }

  private async sharePayouts(now: number): Promise<void> {
    for (const ev of this.store.db.prepare("select * from events where status = 'active' or status = 'cancelled'").all() as unknown as EventRow[]) {
      if (!this.payouts.planned(ev.id)) {
        if (now < graceEnd(times(ev))) continue;
        this.payouts.plan(ev, now);
      }
    }
    for (const host of this.store.db.prepare("select id from hosts where ours = 1").all() as unknown as { id: string }[]) {
      // Many small payments, a few at a time: one after another would take a minute for a full room.
      const pending = this.payouts.toSend(host.id).filter((p) => p.invoice && p.hash);
      const worker = async () => {
        for (let p = pending.shift(); p; p = pending.shift()) {
          const sent = await this.ports.payForHost?.(host.id, p.invoice!, p.hash!, p.amount).catch(() => false);
          if (sent) this.payouts.markSent(p.id, this.now());
        }
      };
      await Promise.all(Array.from({ length: PAYOUT_PARALLEL }, worker));
    }
  }

  private delivering: Promise<void> | null = null;

  /** Has the attendee's wallet taken a payment? Looked at every half minute, and only for payments sent in the last three days; never in the way of paying. */
  private startDeliveryCheck(): void {
    if (this.delivering || this.now() - this.lastDeliveryCheck < 30_000) return;
    this.lastDeliveryCheck = this.now();
    this.delivering = (async () => {
      for (const host of this.store.db.prepare("select id from hosts where ours = 1").all() as unknown as { id: string }[]) {
        const sent = this.payouts.sentRows(host.id, this.now() - 3 * 86_400_000);
        const worker = async () => {
          for (let p = sent.shift(); p; p = sent.shift()) {
            if (p.hash && (await this.ports.payoutDelivered?.(host.id, p.hash).catch(() => false))) this.payouts.markPaid(p.id, this.now());
          }
        };
        await Promise.all(Array.from({ length: PAYOUT_PARALLEL }, worker));
      }
    })()
      .catch(() => undefined)
      .finally(() => (this.delivering = null));
  }

  private async keepOne(r: RsvpRow, now: number, out: { claimed: number; released: number; expired: number; alerts: number }): Promise<void> {
    const ev = this.mustEvent(r.event);
    if (r.pending_to) {
      const later = this.askAgain.get(r.id);
      if (later && now < later.at) return;
      const res = await this.carryOut(r.id, "keeper").catch(() => "waiting_for_host" as const);
      if (res === "waiting_for_host") {
        const tries = (later?.tries ?? 0) + 1;
        this.askAgain.set(r.id, { at: now + Math.min(ASK_AGAIN_MAX_MS, ASK_AGAIN_FIRST_MS * 2 ** Math.min(tries, 10)), tries });
        out.alerts += this.waitingAlerts(this.store.rsvp(r.id)!, now);
      } else this.askAgain.delete(r.id);
      return;
    }
    const action = keeperAction({ graceHasEnded: graceEnded(r.state, times(ev), now).kind === "claim", deadline: r.deadline ?? Number.MAX_SAFE_INTEGER, now });
    if (r.deadline !== null) {
      const status = deadlineStatus(r.deadline, now);
      if (status !== "ok" && this.store.alert("deadline", `Deposit ${r.id} is within 12 hours of its hard deadline (${new Date(r.deadline).toISOString()}).`, now, `${r.id}:deadline`)) out.alerts++;
    }
    if (action === "release") {
      this.store.setPending(r.id, "timed_out", now);
      this.store.alert("timed_out", `Deposit ${r.id} passed its hard deadline and is being released.`, now, `${r.id}:timed_out`);
      await this.carryOut(r.id, "keeper", "passed its hard deadline: released, never paid late").catch(() => undefined);
      out.released++;
    } else if (action === "claim") {
      const d = graceEnded(r.state, times(ev), now);
      if (d.kind === "claim") {
        this.store.setPending(r.id, d.to, now);
        await this.carryOut(r.id, "keeper", d.reason).catch(() => undefined);
        out.claimed++;
      }
    }
  }

  /** Alerts at 1, 6 and 24 hours of a refund waiting for the host's wallet. */
  private waitingAlerts(r: RsvpRow, now: number): number {
    if (!r.pending_since) return 0;
    const hours = (now - r.pending_since) / HOUR;
    let n = 0;
    for (const mark of [1, 6, 24]) {
      if (hours >= mark && this.store.alert("waiting_for_host", `Deposit ${r.id} has waited ${mark} hour(s) for the host's wallet.`, now, `${r.id}:waiting:${mark}`)) n++;
    }
    return n;
  }

  /** For the public host page: how many decided deposits still wait on this host's wallet, and for how long the oldest has waited. */
  waitingOnHost(hostId: string): { count: number; oldestHours: number } {
    const rows = this.store.db
      .prepare("select r.pending_since as since from rsvps r join events e on e.id = r.event where e.host = ? and r.state = 'locked' and r.pending_to is not null")
      .all(hostId) as unknown as { since: number }[];
    const now = this.now();
    const oldest = rows.reduce((m, r) => Math.max(m, now - r.since), 0);
    return { count: rows.length, oldestHours: Math.floor(oldest / HOUR) };
  }

  // ---- helpers ----------------------------------------------------------------------------------------------

  private activeEvents(): EventRow[] {
    return this.store.db.prepare("select * from events where status = 'active'").all() as unknown as EventRow[];
  }

  private must(id: string): RsvpRow {
    const r = this.store.rsvp(id);
    if (!r) throw new EngineError("BAD_REQUEST");
    return r;
  }

  private mustEvent(id: string): EventRow {
    const e = this.store.event(id);
    if (!e) throw new EngineError("BAD_REQUEST");
    return e;
  }

  /** The time the guest's refund is certain by on its own: the latest leg's expiry, read back from the nodes when the deposit locked. */
  refundBy(rsvpId: string): number | null {
    const row = this.store.db.prepare("select refund_by from rsvps where id = ?").get(rsvpId) as unknown as { refund_by: number | null } | undefined;
    return row?.refund_by ?? null;
  }

  graceEndOf(eventId: string): number {
    return graceEnd(times(this.mustEvent(eventId)));
  }

  freeCancelEndOf(eventId: string): number {
    return freeCancelEnd(times(this.mustEvent(eventId)));
  }
}
