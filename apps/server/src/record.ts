// The host's public record: once a day, what happened to each of a host's deposits is hashed and the hash is written into a CKB cell,
// so a host cannot change the past afterwards. The rows themselves are public (never a wallet key) and anyone can re-hash them.
import { rootOf, type DayRecord, type DayRow, type Outcome, type Published } from "@showup/record";
import type { Store } from "./engine/store.js";

export const DAY_MS = 86_400_000;

/** The UTC day of a moment, as YYYY-MM-DD. */
export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function dayBounds(day: string): [number, number] {
  const start = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(start)) throw new Error("a day looks like 2026-12-13");
  return [start, start + DAY_MS];
}

/** Every deposit of the host that was decided on that UTC day: released, claimed or waived. */
export function dayRows(store: Store, hostId: string, day: string): DayRow[] {
  const [from, to] = dayBounds(day);
  const logs = store.db
    .prepare(
      "select r.hash as hash, r.tag as tag, r.came as came, l.to_state as to_state, l.reason as reason, l.at as at from events_log l join rsvps r on r.id = l.rsvp join events e on e.id = r.event where e.host = ? and (l.to_state like 'released%' or l.to_state like 'claimed%') and l.at >= ? and l.at < ? order by l.at",
    )
    .all(hostId, from, to) as unknown as { hash: string; tag: string | null; came: number; to_state: string; reason: string; at: number }[];
  return logs.map((l) => ({
    ...(l.tag && l.came && !l.to_state.startsWith("claimed") ? { tag: l.tag } : {}),
    booking: l.hash,
    outcome: (l.to_state.startsWith("claimed") ? "claimed" : l.reason === "waived by the host" ? "waived" : "released") as Outcome,
    at: Math.floor(l.at / 1000),
  }));
}

export interface PublishedDay {
  host: string;
  day: string;
  root: string;
  counts: Record<Outcome, number>;
  rows: number;
  txHash: string;
  index: number;
}

/** Writes one root into a cell. `previous` is the host's last cell, which the new one replaces. */
export type PublishRoot = (root: ReturnType<typeof rootOf>, previous?: Published) => Promise<Published>;

export class Recorder {
  constructor(
    private readonly store: Store,
    private readonly publish: PublishRoot,
    private readonly now: () => number = Date.now,
  ) {}

  record(hostId: string, day: string): DayRecord {
    return { host: hostId, day, rows: dayRows(this.store, hostId, day) };
  }

  published(hostId: string, day: string): PublishedDay | undefined {
    const r = this.store.db.prepare("select * from record_cells where host = ? and day = ?").get(hostId, day) as unknown as { host: string; day: string; root: string; counts_json: string; rows: number; tx_hash: string; idx: number } | undefined;
    return r ? { host: r.host, day: r.day, root: r.root, counts: JSON.parse(r.counts_json), rows: r.rows, txHash: r.tx_hash, index: r.idx } : undefined;
  }

  days(hostId: string): PublishedDay[] {
    const rows = this.store.db.prepare("select day from record_cells where host = ? order by day desc").all(hostId) as unknown as { day: string }[];
    return rows.map((r) => this.published(hostId, r.day)!);
  }

  /** Writes the day's cell, once. A day with nothing in it is not written. Returns undefined when there was nothing to do. */
  async publishDay(hostId: string, day: string): Promise<PublishedDay | undefined> {
    const done = this.published(hostId, day);
    if (done) return done;
    const record = this.record(hostId, day);
    if (record.rows.length === 0) return undefined;
    const root = rootOf(record);
    const last = this.store.db.prepare("select tx_hash, idx, capacity from record_cells where host = ? order by day desc limit 1").get(hostId) as unknown as { tx_hash: string; idx: number; capacity: string } | undefined;
    const cell = await this.publish(root, last ? { txHash: last.tx_hash, index: last.idx, capacity: BigInt(last.capacity) } : undefined);
    this.store.db
      .prepare("insert or ignore into record_cells (host, day, root, counts_json, rows, tx_hash, idx, capacity, created) values (?,?,?,?,?,?,?,?,?)")
      .run(hostId, day, root.root, JSON.stringify(root.counts), record.rows.length, cell.txHash, cell.index, cell.capacity.toString(), this.now());
    return this.published(hostId, day);
  }

  /** Writes every finished day that has deposits in it and no cell yet. Safe to run as often as you like. */
  async catchUp(): Promise<PublishedDay[]> {
    const today = dayOf(this.now());
    const out: PublishedDay[] = [];
    const hosts = this.store.db.prepare("select distinct e.host as host from events_log l join rsvps r on r.id = l.rsvp join events e on e.id = r.event where l.to_state like 'released%' or l.to_state like 'claimed%'").all() as unknown as { host: string }[];
    for (const { host } of hosts) {
      const days = this.store.db
        .prepare("select distinct strftime('%Y-%m-%d', l.at / 1000, 'unixepoch') as day from events_log l join rsvps r on r.id = l.rsvp join events e on e.id = r.event where e.host = ? and (l.to_state like 'released%' or l.to_state like 'claimed%') order by day")
        .all(host) as unknown as { day: string }[];
      for (const { day } of days) {
        if (day >= today || this.published(host, day)) continue; // a day is written after it has ended, once
        const done = await this.publishDay(host, day).catch(() => undefined);
        if (done) out.push(done);
      }
    }
    return out;
  }
}
