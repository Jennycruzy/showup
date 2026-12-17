// No-show money goes to the people who came. When every deposit of an event is decided, the engine works out the pool
// (what the host's wallet received from no-shows), the share of each attendee, and which of the attendee's ready-made
// small invoices pay it. Nothing is paid here: the host's wallet pays; this keeps the plan and shows owed, sent and paid.
import { PAYOUTS_PER_SIZE, PAYOUT_SIZES, DEFAULT_NO_SHOW_TO, NO_SHOW_CHOICES, planPayout, splitNoShowMoney, type NoShowTo } from "@showup/engine";
import type { EventRow, Store } from "./store.js";

export interface PayoutRow {
  id: number;
  event: string;
  rsvp: string;
  amount: number;
  hash: string | null;
  invoice: string | null;
  state: "owed" | "sent" | "paid";
}

export interface ReadyInvoiceInput {
  amount: number;
  invoice: string;
  hash: string;
}

export class PayoutError extends Error {
  constructor(message: string) {
    super(message);
  }
}

const decided = (state: string) => !["booked", "waiting_lock", "locked"].includes(state);

export class Payouts {
  constructor(private readonly store: Store) {}

  noShowTo(eventId: string): NoShowTo {
    const row = this.store.db.prepare("select noshow_to from events where id = ?").get(eventId) as unknown as { noshow_to: string } | undefined;
    return (NO_SHOW_CHOICES as readonly string[]).includes(row?.noshow_to ?? "") ? (row!.noshow_to as NoShowTo) : DEFAULT_NO_SHOW_TO;
  }

  setNoShowTo(eventId: string, mode: NoShowTo): void {
    if (!NO_SHOW_CHOICES.includes(mode)) throw new PayoutError("No-show money goes to the guests who came, to the host, or half each.");
    this.store.db.prepare("update events set noshow_to = ? where id = ?").run(mode, eventId);
  }

  markCame(rsvpId: string): void {
    this.store.db.prepare("update rsvps set came = 1 where id = ?").run(rsvpId);
  }

  /** The ready-made invoices an attendee's wallet hands over after the check-in: a few of each small size. */
  addReadyInvoices(rsvpId: string, list: readonly ReadyInvoiceInput[], now: number): { added: number } {
    const r = this.store.rsvp(rsvpId);
    if (!r) throw new PayoutError("That spot does not exist.");
    const rows = this.store.db.prepare("select amount, count(*) as n from payout_invoices where rsvp = ? and used = 0 group by amount").all(rsvpId) as unknown as { amount: number; n: number }[];
    const have = new Map(rows.map((x) => [x.amount, x.n]));
    let added = 0;
    for (const item of list) {
      if (!PAYOUT_SIZES.includes(item.amount)) throw new PayoutError("Ready invoices come in sizes of 1, 5, 25 and 125 CKB.");
      if ((have.get(item.amount) ?? 0) >= PAYOUTS_PER_SIZE) continue;
      const done = this.store.db.prepare("insert or ignore into payout_invoices (rsvp, amount, invoice, hash, created) values (?,?,?,?,?)").run(rsvpId, item.amount, item.invoice, item.hash, now);
      if (done.changes > 0) {
        have.set(item.amount, (have.get(item.amount) ?? 0) + 1);
        added++;
      }
    }
    return { added };
  }

  planned(eventId: string): boolean {
    return !!this.store.db.prepare("select 1 from event_splits where event = ?").get(eventId);
  }

  /**
   * Plans the sharing once, when every deposit of the event is decided. A deposit counts as decided only after the host's wallet
   * has settled it, so the no-shows' money has arrived by then.
   * Returns the plan, or null when it is too early or already done.
   */
  plan(ev: EventRow, now: number): { pool: number; attendees: number; each: number; hostPart: number } | null {
    if (this.planned(ev.id)) return null;
    const rsvps = this.store.rsvpsOf(ev.id);
    if (rsvps.length === 0 || !rsvps.every((r) => decided(r.state) && !r.pending_to)) return null;
    const claimed = rsvps.filter((r) => r.state === "claimed_noshow" || r.state === "claimed_late_cancel");
    if (claimed.length === 0) return null;
    const attendees = rsvps.filter((r) => r.came === 1 && r.state.startsWith("released"));
    const mode = this.noShowTo(ev.id);
    const pool = claimed.reduce((sum, c) => sum + (c.amount ?? ev.deposit), 0);
    const split = splitNoShowMoney(pool, mode, attendees.length);
    this.store.db.prepare("insert into event_splits (event, planned_at, mode, pool, attendees, each, host_part) values (?,?,?,?,?,?,?)").run(ev.id, now, mode, pool, attendees.length, split.each, split.host);
    // The no-show money sits in the receiving wallets that took those deposits; each payment is made from the wallet holding most of it that is left.
    const available = new Map<number, number>();
    for (const c of claimed) available.set(c.recv ?? 0, (available.get(c.recv ?? 0) ?? 0) + (c.amount ?? ev.deposit));
    const pickWallet = (amount: number): number => {
      const ranked = [...available.entries()].sort((a, b) => b[1] - a[1]);
      const fit = ranked.find(([, left]) => left >= amount) ?? ranked[0];
      if (!fit) return 0;
      available.set(fit[0], fit[1] - amount);
      return fit[0];
    };
    if (split.each > 0) {
      for (const a of attendees) {
        const ready = (this.store.db.prepare("select id, amount, invoice, hash from payout_invoices where rsvp = ? and used = 0").all(a.id) as unknown as { id: number; amount: number; invoice: string; hash: string }[]);
        const plan = planPayout(split.each, ready.map((x) => ({ id: String(x.id), amount: x.amount })));
        for (const chosen of plan.invoices) {
          const inv = ready.find((x) => String(x.id) === chosen.id)!;
          this.store.db.prepare("update payout_invoices set used = 1 where id = ?").run(inv.id);
          this.store.db.prepare("insert into payouts (event, rsvp, amount, hash, invoice, recv, state, created) values (?,?,?,?,?,?, 'owed', ?)").run(ev.id, a.id, inv.amount, inv.hash, inv.invoice, pickWallet(inv.amount), now);
        }
        if (plan.short > 0) this.store.db.prepare("insert into payouts (event, rsvp, amount, state, created) values (?,?,?, 'owed', ?)").run(ev.id, a.id, plan.short, now);
      }
    }
    return { pool, attendees: attendees.length, each: split.each, hostPart: split.host };
  }

  /** Payments the host's wallet has to make: the ones with an invoice that are still owed. */
  toSend(hostId: string): (PayoutRow & { amount: number })[] {
    return this.store.db.prepare("select p.* from payouts p join events e on e.id = p.event where e.host = ? and p.state = 'owed' and p.invoice is not null order by p.id").all(hostId) as unknown as PayoutRow[];
  }

  markSent(id: number, now: number): void {
    this.store.db.prepare("update payouts set state = 'sent', sent_at = ? where id = ? and state = 'owed'").run(now, id);
  }

  markPaid(id: number, now: number): void {
    this.store.db.prepare("update payouts set state = 'paid', paid_at = ? where id = ? and state in ('owed','sent')").run(now, id);
  }

  /** Payments that were sent and are not yet known to be taken, sent since `since`. */
  sentRows(hostId: string, since = 0): PayoutRow[] {
    return this.store.db.prepare("select p.* from payouts p join events e on e.id = p.event where e.host = ? and p.state = 'sent' and p.sent_at >= ? order by p.id").all(hostId, since) as unknown as PayoutRow[];
  }

  /** The split of one event and what has been paid so far, for the host's page and the guests'. */
  summary(eventId: string): { planned: boolean; mode: NoShowTo; pool: number; attendees: number; each: number; hostPart: number; owed: number; sent: number; paid: number; promised: number } {
    const split = this.store.db.prepare("select * from event_splits where event = ?").get(eventId) as unknown as { mode: NoShowTo; pool: number; attendees: number; each: number; host_part: number } | undefined;
    const sums = this.store.db.prepare("select state, coalesce(sum(amount),0) as total from payouts where event = ? group by state").all(eventId) as unknown as { state: string; total: number }[];
    const by = (s: string) => sums.find((x) => x.state === s)?.total ?? 0;
    return { planned: !!split, mode: split?.mode ?? this.noShowTo(eventId), pool: split?.pool ?? 0, attendees: split?.attendees ?? 0, each: split?.each ?? 0, hostPart: split?.host_part ?? 0, owed: by("owed"), sent: by("sent"), paid: by("paid"), promised: by("owed") + by("sent") + by("paid") };
  }

  /**
   * What the no-shows' money will come to, worked out from the deposits as they stand, before the host's wallet has settled them.
   * This is what is owed while the host's wallet is closed. Null when nobody has been decided against yet.
   */
  expected(ev: EventRow): { pool: number; attendees: number; each: number; hostPart: number; mode: NoShowTo } | null {
    const rsvps = this.store.rsvpsOf(ev.id);
    const claimed = rsvps.filter((r) => r.state === "claimed_noshow" || r.state === "claimed_late_cancel" || r.pending_to === "claimed_noshow" || r.pending_to === "claimed_late_cancel");
    if (claimed.length === 0) return null;
    const attendees = rsvps.filter((r) => r.came === 1).length;
    const mode = this.noShowTo(ev.id);
    const pool = claimed.reduce((sum, c) => sum + (c.amount ?? ev.deposit), 0);
    const split = splitNoShowMoney(pool, mode, attendees);
    return { pool, attendees, each: split.each, hostPart: split.host, mode };
  }

  /** What one attendee is getting from the no-shows. */
  forGuest(rsvpId: string): { amount: number; owed: number; sent: number; paid: number } {
    const sums = this.store.db.prepare("select state, coalesce(sum(amount),0) as total from payouts where rsvp = ? group by state").all(rsvpId) as unknown as { state: string; total: number }[];
    const by = (s: string) => sums.find((x) => x.state === s)?.total ?? 0;
    return { amount: by("owed") + by("sent") + by("paid"), owed: by("owed"), sent: by("sent"), paid: by("paid") };
  }

  /** "Paid 100% of promised splits across 4 events", worked out from the plans. */
  hostRecord(hostId: string): { events: number; promised: number; paid: number; percent: number | null } {
    const row = this.store.db.prepare("select count(distinct p.event) as events, coalesce(sum(p.amount),0) as promised, coalesce(sum(case when p.state in ('sent','paid') then p.amount else 0 end),0) as paid from payouts p join events e on e.id = p.event where e.host = ?").get(hostId) as unknown as { events: number; promised: number; paid: number };
    return { ...row, percent: row.promised > 0 ? Math.round((row.paid / row.promised) * 100) : null };
  }
}
