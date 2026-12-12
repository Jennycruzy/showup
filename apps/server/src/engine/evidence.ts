import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RsvpRow } from "./store.js";

export interface EvidenceRow {
  rsvp: string;
  label: string;
  event: string;
  hash: string;
  outcome: string;
  state: string;
  /** Unix milliseconds. */
  lockedAt: number | null;
  decidedAt: number | null;
  /** Milliseconds from the decision to the final state. */
  settledInMs: number | null;
  log: { at: number; actor: string; from: string; to: string; reason: string; node?: unknown }[];
}

/** Appends one line per decided deposit to a file. Only deposits labelled OURS or JUDGE are kept, never a public guest's. */
export function evidenceRow(r: RsvpRow, log: { at: number; actor: string; from_state: string; to_state: string; reason: string; node?: unknown }[], pendingSince: number | null): EvidenceRow {
  return {
    rsvp: r.id,
    label: r.label,
    event: r.event,
    hash: r.hash,
    outcome: r.state.startsWith("released") ? "released" : r.state.startsWith("claimed") ? "claimed" : r.state,
    state: r.state,
    lockedAt: r.locked_at,
    decidedAt: r.decided_at,
    settledInMs: r.decided_at !== null && pendingSince !== null ? r.decided_at - pendingSince : null,
    log: log.map((l) => ({ at: l.at, actor: l.actor, from: l.from_state, to: l.to_state, reason: l.reason, ...(l.node ? { node: l.node } : {}) })),
  };
}

export function writeEvidence(path: string, row: EvidenceRow): void {
  if (row.label === "PUBLIC") return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`);
}
