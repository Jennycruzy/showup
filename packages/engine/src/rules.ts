/**
 * The published rule for one RSVP, as code. Times are in milliseconds.
 *
 *  - Checked in (door code) or marked "Arrived" by the host at any time up to and including start + grace: released.
 *  - Host taps "Waive": released.
 *  - Guest cancels strictly before start - free-cancel time: released. At or after it: paid to the host.
 *  - No check-in by start + grace: paid to the host.
 *  - Host cancels the event: released.
 */
export type RsvpState =
  | "booked"
  | "waiting_lock"
  | "locked"
  | "released_checkin"
  | "released_cancel"
  | "released_shop"
  | "claimed_noshow"
  | "claimed_late_cancel"
  | "expired_unlocked"
  | "timed_out";

export type Outcome = "released" | "claimed";

export interface EventTimes {
  /** Event start. */
  start: number;
  graceMin: number;
  freeCancelHours: number;
  /** Minutes before the start that the door opens. Only demo events change the 3 hours. */
  doorOpensBeforeMin?: number;
  /** Minutes before the start that the lock window closes. Only demo events change the 4 hours. */
  lockClosesBeforeMin?: number;
}

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
/** The door opens this long before the start. */
export const DOOR_OPENS_BEFORE_MS = 3 * HOUR;

export type Decision =
  | { kind: "none" }
  | { kind: "release"; to: RsvpState; reason: string }
  | { kind: "claim"; to: RsvpState; reason: string }
  | { kind: "refuse"; code: "NOT_TODAY" | "GRACE_OVER" | "NOT_LOCKED" | "ALREADY_DECIDED" };

const FINAL: RsvpState[] = ["released_checkin", "released_cancel", "released_shop", "claimed_noshow", "claimed_late_cancel", "expired_unlocked", "timed_out"];
export const isFinal = (state: RsvpState): boolean => FINAL.includes(state);
export const outcomeOf = (state: RsvpState): Outcome | null =>
  state.startsWith("released") ? "released" : state.startsWith("claimed") ? "claimed" : null;

export const graceEnd = (e: EventTimes): number => e.start + e.graceMin * MINUTE;
export const freeCancelEnd = (e: EventTimes): number => e.start - e.freeCancelHours * HOUR;

function needLocked(state: RsvpState): Decision | null {
  if (state === "locked") return null;
  return { kind: "refuse", code: isFinal(state) ? "ALREADY_DECIDED" : "NOT_LOCKED" };
}

/** A guest checks in at the door with a valid door code. */
export function checkIn(state: RsvpState, e: EventTimes, now: number): Decision {
  const wrong = needLocked(state);
  if (wrong) return wrong;
  if (now < e.start - (e.doorOpensBeforeMin === undefined ? DOOR_OPENS_BEFORE_MS : e.doorOpensBeforeMin * MINUTE)) return { kind: "refuse", code: "NOT_TODAY" };
  if (now > graceEnd(e)) return { kind: "refuse", code: "GRACE_OVER" };
  return { kind: "release", to: "released_checkin", reason: "checked in at the door" };
}

/** The host marks a guest "Arrived": the same window, but any time before it counts. */
export function markArrived(state: RsvpState, e: EventTimes, now: number): Decision {
  const wrong = needLocked(state);
  if (wrong) return wrong;
  if (now > graceEnd(e)) return { kind: "refuse", code: "GRACE_OVER" };
  return { kind: "release", to: "released_shop", reason: "marked arrived by the host" };
}

/** The host waives the deposit. Allowed while it is still locked. */
export function waive(state: RsvpState): Decision {
  const wrong = needLocked(state);
  if (wrong) return wrong;
  return { kind: "release", to: "released_shop", reason: "waived by the host" };
}

/** What cancelling would do right now. Shown to the guest before the tap. */
export function cancelOutcome(e: EventTimes, now: number): Outcome {
  return now < freeCancelEnd(e) ? "released" : "claimed";
}

/** The guest cancels. */
export function cancel(state: RsvpState, e: EventTimes, now: number): Decision {
  const wrong = needLocked(state);
  if (wrong) return wrong;
  return cancelOutcome(e, now) === "released"
    ? { kind: "release", to: "released_cancel", reason: "cancelled in time" }
    : { kind: "claim", to: "claimed_late_cancel", reason: "cancelled after the free-cancel time" };
}

/** The host cancels the whole event: every locked deposit is released at once. */
export function eventCancelled(state: RsvpState): Decision {
  const wrong = needLocked(state);
  if (wrong) return wrong;
  return { kind: "release", to: "released_cancel", reason: "the event was cancelled" };
}

/** The keeper's question every few seconds: has the grace time ended with no check-in? */
export function graceEnded(state: RsvpState, e: EventTimes, now: number): Decision {
  if (state !== "locked") return { kind: "none" };
  return now > graceEnd(e) ? { kind: "claim", to: "claimed_noshow", reason: "no check-in by the end of the grace time" } : { kind: "none" };
}
