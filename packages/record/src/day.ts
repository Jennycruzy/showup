import { ccc } from "@ckb-ccc/core";

export type Outcome = "released" | "claimed" | "waived";

/** One row of a host's day. Never holds a guest wallet key. */
export interface DayRow {
  /** Hash of the booking, not the booking itself. */
  booking: string;
  outcome: Outcome;
  /** Unix seconds. */
  at: number;
  /** For a guest who came: the hidden event tag from their wallet (never a wallet key). Rows without one hash as before. */
  tag?: string;
}

export interface DayRecord {
  host: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  rows: DayRow[];
}

export interface DayRoot {
  host: string;
  day: string;
  /** Hash of the canonical text of the rows. */
  root: string;
  counts: Record<Outcome, number>;
}

const OUTCOMES: Outcome[] = ["released", "claimed", "waived"];

/** The exact text that is hashed: rows sorted by booking, one JSON array, no spaces. */
export function canonicalRows(rows: readonly DayRow[]): string {
  const sorted = [...rows].sort((a, b) => (a.booking < b.booking ? -1 : a.booking > b.booking ? 1 : a.at - b.at));
  return JSON.stringify(sorted.map((r) => (r.tag ? [r.booking, r.outcome, r.at, r.tag] : [r.booking, r.outcome, r.at])));
}

export function rootOf(record: DayRecord): DayRoot {
  const counts = { released: 0, claimed: 0, waived: 0 } as Record<Outcome, number>;
  for (const row of record.rows) {
    if (!OUTCOMES.includes(row.outcome)) throw new Error(`unknown outcome ${String(row.outcome)}`);
    counts[row.outcome]++;
  }
  const root = ccc.hashCkb(new TextEncoder().encode(canonicalRows(record.rows)));
  return { host: record.host, day: record.day, root, counts };
}

/** What goes into the cell: short and readable, so anyone can decode it without our software. */
export function encodeCell(root: DayRoot): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ h: root.host, d: root.day, r: root.root, c: [root.counts.released, root.counts.claimed, root.counts.waived] }));
}

export function decodeCell(data: Uint8Array): DayRoot {
  const parsed = JSON.parse(new TextDecoder().decode(data)) as { h: string; d: string; r: string; c: [number, number, number] };
  return { host: parsed.h, day: parsed.d, root: parsed.r, counts: { released: parsed.c[0], claimed: parsed.c[1], waived: parsed.c[2] } };
}

/** True when the published rows hash to the root that the cell holds. */
export function matches(record: DayRecord, cell: DayRoot): boolean {
  const mine = rootOf(record);
  return mine.root === cell.root && mine.host === cell.host && mine.day === cell.day && OUTCOMES.every((o) => mine.counts[o] === cell.counts[o]);
}
