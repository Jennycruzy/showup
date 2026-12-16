import type { DatabaseSync } from "node:sqlite";
import { isFinal, type RsvpState } from "@showup/engine";
import { transaction } from "./db.js";

export interface HostRow {
  id: string;
  name: string;
  currency: string;
  door_pub: string;
  wallet_ref: string | null;
  ours: number;
  created: number;
}

export interface EventRow {
  id: string;
  host: string;
  kind: string;
  title: string;
  place: string;
  start: number;
  end_at: number | null;
  spots: number;
  deposit: number;
  grace_min: number;
  free_cancel_h: number;
  lock_window_h: number;
  lock_close_min: number;
  door_open_min: number;
  label: "OURS" | "JUDGE" | "PUBLIC";
  status: "active" | "cancelled";
  created: number;
}

export interface RsvpRow {
  id: string;
  event: string;
  label: "OURS" | "JUDGE" | "PUBLIC";
  guest_ref: string;
  hash: string;
  secret_enc: string;
  invoice: string | null;
  final_delta_ms: number | null;
  deadline: number | null;
  state: RsvpState;
  waitlist_pos: number | null;
  pending_to: RsvpState | null;
  pending_since: number | null;
  locked_at: number | null;
  decided_at: number | null;
  /** 1 once the guest checked in or was marked Arrived. */
  came?: number;
  /** The receiving wallet of the host that holds this deposit (null: the first). */
  recv?: number | null;
  created: number;
}

const ALLOWED: Record<string, RsvpState[]> = {
  booked: ["waiting_lock", "locked", "expired_unlocked"],
  waiting_lock: ["locked", "expired_unlocked"],
  locked: ["released_checkin", "released_cancel", "released_shop", "claimed_noshow", "claimed_late_cancel", "timed_out"],
};

export function canMove(from: RsvpState, to: RsvpState): boolean {
  return !isFinal(from) && (ALLOWED[from] ?? []).includes(to);
}

export class Store {
  constructor(readonly db: DatabaseSync) {}

  hostByApiKey(keyHash: string): { id: string } | undefined {
    return this.db.prepare("select id from hosts where api_key_hash = ?").get(keyHash) as unknown as { id: string } | undefined;
  }

  setApiKey(hostId: string, keyHash: string): void {
    this.db.prepare("update hosts set api_key_hash = ? where id = ?").run(keyHash, hostId);
  }

  setWebhook(hostId: string, url: string | null): void {
    this.db.prepare("update hosts set webhook_url = ? where id = ?").run(url, hostId);
  }

  webhookOf(hostId: string): string | null {
    return (this.db.prepare("select webhook_url from hosts where id = ?").get(hostId) as unknown as { webhook_url: string | null } | undefined)?.webhook_url ?? null;
  }

  setHostWallet(id: string, sealed: string | null): void {
    this.db.prepare("update hosts set wallet_ref = ? where id = ?").run(sealed, id);
  }

  insertHost(h: Omit<HostRow, "wallet_ref"> & { wallet_ref?: string | null }): void {
    this.db.prepare("insert into hosts (id, name, currency, door_pub, wallet_ref, ours, created) values (?,?,?,?,?,?,?)").run(h.id, h.name, h.currency, h.door_pub, h.wallet_ref ?? null, h.ours, h.created);
  }

  host(id: string): HostRow | undefined {
    return this.db.prepare("select * from hosts where id = ?").get(id) as unknown as HostRow | undefined;
  }

  insertEvent(e: EventRow): void {
    this.db
      .prepare("insert into events (id, host, kind, title, place, start, end_at, spots, deposit, grace_min, free_cancel_h, lock_window_h, lock_close_min, door_open_min, label, status, created) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(e.id, e.host, e.kind, e.title, e.place, e.start, e.end_at, e.spots, e.deposit, e.grace_min, e.free_cancel_h, e.lock_window_h, e.lock_close_min, e.door_open_min, e.label, e.status, e.created);
  }

  event(id: string): EventRow | undefined {
    return this.db.prepare("select * from events where id = ?").get(id) as unknown as EventRow | undefined;
  }

  setEventStatus(id: string, status: "active" | "cancelled"): void {
    this.db.prepare("update events set status = ? where id = ?").run(status, id);
  }

  insertRsvp(r: Pick<RsvpRow, "id" | "event" | "label" | "guest_ref" | "hash" | "secret_enc" | "state" | "waitlist_pos" | "created">): void {
    this.db.prepare("insert into rsvps (id, event, label, guest_ref, hash, secret_enc, state, waitlist_pos, created) values (?,?,?,?,?,?,?,?,?)").run(r.id, r.event, r.label, r.guest_ref, r.hash, r.secret_enc, r.state, r.waitlist_pos, r.created);
  }

  rsvp(id: string): RsvpRow | undefined {
    return this.db.prepare("select * from rsvps where id = ?").get(id) as unknown as RsvpRow | undefined;
  }

  rsvpByHash(hash: string): RsvpRow | undefined {
    return this.db.prepare("select * from rsvps where hash = ?").get(hash) as unknown as RsvpRow | undefined;
  }

  rsvpsOf(event: string, states?: RsvpState[]): RsvpRow[] {
    if (!states) return this.db.prepare("select * from rsvps where event = ? order by created, id").all(event) as unknown as RsvpRow[];
    if (states.length === 0) return [];
    const marks = states.map(() => "?").join(",");
    return this.db.prepare(`select * from rsvps where event = ? and state in (${marks}) order by created, id`).all(event, ...states) as unknown as RsvpRow[];
  }

  /** Every deposit that is locked and not yet decided, for the keeper. */
  lockedRsvps(): RsvpRow[] {
    return this.db.prepare("select * from rsvps where state = 'locked' order by locked_at, id").all() as unknown as RsvpRow[];
  }

  setInvoice(id: string, invoice: string, finalDeltaMs: number): void {
    this.db.prepare("update rsvps set invoice = ?, final_delta_ms = ? where id = ?").run(invoice, finalDeltaMs, id);
  }

  /**
   * Moves a deposit to a new state and writes the log row in the same transaction.
   * Repeating a move that already happened changes nothing and says so, so every caller can be run twice safely.
   */
  /** Told after every move of a deposit that really happened (for webhooks). Never allowed to stop the move. */
  onMove?: (rsvp: RsvpRow, from: RsvpState) => void;

  move(id: string, to: RsvpState, actor: string, reason: string, at: number, nodeResp?: unknown, extra: Partial<Pick<RsvpRow, "deadline" | "locked_at">> = {}): { changed: boolean; from: RsvpState } {
    const result = this.moveNow(id, to, actor, reason, at, nodeResp, extra);
    if (result.changed) {
      try {
        const row = this.rsvp(id);
        if (row) this.onMove?.(row, result.from);
      } catch {
        /* a listener never stops a deposit from moving */
      }
    }
    return result;
  }

  private moveNow(id: string, to: RsvpState, actor: string, reason: string, at: number, nodeResp?: unknown, extra: Partial<Pick<RsvpRow, "deadline" | "locked_at">> = {}): { changed: boolean; from: RsvpState } {
    return transaction(this.db, () => {
      const row = this.rsvp(id);
      if (!row) throw new Error(`no such RSVP: ${id}`);
      if (row.state === to) return { changed: false, from: row.state };
      if (!canMove(row.state, to)) throw new Error(`a deposit cannot go from ${row.state} to ${to}`);
      const decided = to.startsWith("released") || to.startsWith("claimed") ? at : row.decided_at;
      this.db
        .prepare("update rsvps set state = ?, decided_at = ?, pending_to = null, pending_since = null, deadline = coalesce(?, deadline), locked_at = coalesce(?, locked_at) where id = ?")
        .run(to, decided, extra.deadline ?? null, extra.locked_at ?? null, id);
      this.db.prepare("insert into events_log (rsvp, at, actor, from_state, to_state, reason, node_resp_json) values (?,?,?,?,?,?,?)").run(id, at, actor, row.state, to, reason, nodeResp === undefined ? null : JSON.stringify(nodeResp));
      return { changed: true, from: row.state };
    });
  }

  /** The engine has decided, but the nodes have not confirmed yet. */
  setPending(id: string, to: RsvpState, at: number): void {
    this.db.prepare("update rsvps set pending_to = ?, pending_since = coalesce(pending_since, ?) where id = ? and state = 'locked'").run(to, at, id);
  }

  log(id: string): { at: number; actor: string; from_state: string; to_state: string; reason: string; node?: unknown }[] {
    const rows = this.db.prepare("select at, actor, from_state, to_state, reason, node_resp_json from events_log where rsvp = ? order by id").all(id) as unknown as { at: number; actor: string; from_state: string; to_state: string; reason: string; node_resp_json: string | null }[];
    return rows.map(({ node_resp_json, ...rest }) => ({ ...rest, ...(node_resp_json ? { node: JSON.parse(node_resp_json) } : {}) }));
  }

  addNotice(rsvp: string, kind: string, body: unknown, at: number): void {
    this.db.prepare("insert into notices (rsvp, kind, body_json, at) values (?,?,?,?)").run(rsvp, kind, JSON.stringify(body), at);
  }

  notices(rsvp: string): { kind: string; body: unknown; at: number }[] {
    return (this.db.prepare("select kind, body_json, at from notices where rsvp = ? order by id").all(rsvp) as unknown as { kind: string; body_json: string; at: number }[]).map((n) => ({ kind: n.kind, body: JSON.parse(n.body_json), at: n.at }));
  }

  /**
   * Which of the host's receiving wallets takes this deposit: the first with room (`size` deposits each), else a new one.
   * Chosen and written in one step, so deposits asked for at the same moment never pick the same full wallet.
   */
  assignReceivingWallet(hostId: string, hash: string, size: number): number {
    const rows = this.db
      .prepare("select coalesce(r.recv, 0) as idx, count(*) as n from rsvps r join events e on e.id = r.event where e.host = ? and (r.recv is not null or r.invoice is not null) and r.hash != ? group by coalesce(r.recv, 0)")
      .all(hostId, hash) as unknown as { idx: number; n: number }[];
    const open = [...rows].sort((a, b) => a.idx - b.idx).find((w) => w.n < size);
    const idx = open ? open.idx : rows.length === 0 ? 0 : Math.max(...rows.map((w) => w.idx)) + 1;
    this.db.prepare("update rsvps set recv = ? where hash = ?").run(idx, hash);
    return idx;
  }

  /** Puts a deposit's invoice on a chosen receiving wallet. */
  setReceivingWallet(hash: string, idx: number): void {
    this.db.prepare("update rsvps set recv = ? where hash = ?").run(idx, hash);
  }

  /** The receiving wallet that holds this deposit's invoice, or, for a payout invoice, the wallet that pays it. */
  /** The receiving wallets that have an invoice out which nobody has paid yet, as "host" or "host#number" (the wallet's name in the host table). */
  walletsWaitingForPayment(): { host: string; idx: number }[] {
    return this.db.prepare("select distinct e.host as host, coalesce(r.recv, 0) as idx from rsvps r join events e on e.id = r.event where r.state in ('booked','waiting_lock') and r.invoice is not null").all() as unknown as { host: string; idx: number }[];
  }

  receivingWalletOf(hash: string): number {
    const r = this.db.prepare("select recv from rsvps where hash = ?").get(hash) as unknown as { recv: number | null } | undefined;
    if (r) return r.recv ?? 0;
    const p = this.db.prepare("select recv from payouts where hash = ?").get(hash) as unknown as { recv: number } | undefined;
    return p?.recv ?? 0;
  }

  /** A published proof that a deposit was taken after it was released. One per deposit. */
  addProof(row: { hash: string; rsvp: string; event: string; host: string; receipt: unknown; preimage: string }, at: number): boolean {
    return this.db.prepare("insert or ignore into proofs (hash, rsvp, event, host, receipt_json, preimage, created) values (?,?,?,?,?,?,?)").run(row.hash, row.rsvp, row.event, row.host, JSON.stringify(row.receipt), row.preimage, at).changes > 0;
  }

  proofsOf(host: string): { hash: string; rsvp: string; event: string; receipt: unknown; preimage: string; created: number }[] {
    return (this.db.prepare("select hash, rsvp, event, receipt_json, preimage, created from proofs where host = ? order by created").all(host) as unknown as { hash: string; rsvp: string; event: string; receipt_json: string; preimage: string; created: number }[]).map((p) => ({ hash: p.hash, rsvp: p.rsvp, event: p.event, receipt: JSON.parse(p.receipt_json), preimage: p.preimage, created: p.created }));
  }

  addTask(host: string, rsvp: string, kind: "invoice" | "cancel" | "settle", at: number): void {
    this.db.prepare("insert or ignore into host_tasks (host, rsvp, kind, created) values (?,?,?,?)").run(host, rsvp, kind, at);
  }

  openTasks(host?: string): { id: number; host: string; rsvp: string; kind: "invoice" | "cancel" | "settle"; created: number }[] {
    const sql = "select id, host, rsvp, kind, created from host_tasks where done_at is null" + (host ? " and host = ?" : "") + " order by id";
    return (host ? this.db.prepare(sql).all(host) : this.db.prepare(sql).all()) as never;
  }

  finishTask(rsvp: string, kind: "invoice" | "cancel" | "settle", at: number): void {
    this.db.prepare("update host_tasks set done_at = ? where rsvp = ? and kind = ? and done_at is null").run(at, rsvp, kind);
  }

  /** Raises an alert once: while one with the same dedupe key is open, another is not added. */
  alert(kind: string, body: string, at: number, dedupe?: string): boolean {
    const result = this.db.prepare("insert or ignore into alerts (at, kind, body, dedupe) values (?,?,?,?)").run(at, kind, body, dedupe ?? null);
    return Number(result.changes) === 1;
  }

  openAlerts(): { id: number; at: number; kind: string; body: string }[] {
    return this.db.prepare("select id, at, kind, body from alerts where resolved = 0 order by id").all() as never;
  }

  resolveAlerts(dedupe: string): void {
    this.db.prepare("update alerts set resolved = 1 where dedupe = ? and resolved = 0").run(dedupe);
  }
}
