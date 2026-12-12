import { HOUR, MINUTE, graceEnd, type EventTimes } from "./rules.js";

export const MIN_FINAL_EXPIRY_MS = 160 * MINUTE;
export const MAX_FINAL_EXPIRY_MS = 7 * 24 * HOUR;
/** A held deposit's hold runs this long after the grace time ends. */
export const HOLD_AFTER_GRACE_MS = 24 * HOUR;
export const DEFAULT_LOCK_WINDOW_H = 24;
export const MAX_LOCK_WINDOW_H = 144;
/** The lock window closes this long before the event starts. */
export const LOCK_CLOSES_BEFORE_MS = 4 * HOUR;
/** The keeper resolves and alerts this long before a hard deadline. */
export const SAFETY_MARGIN_MS = 12 * HOUR;

/** How long the deposit's transfer is asked to last: from now until the grace time ends plus a day, within what the network accepts. */
export function finalExpiryDelta(e: EventTimes, now: number): number {
  const wanted = Math.ceil(graceEnd(e) + HOLD_AFTER_GRACE_MS - now);
  return Math.min(MAX_FINAL_EXPIRY_MS, Math.max(MIN_FINAL_EXPIRY_MS, wanted));
}

/** When the guest may lock: the lock window opens this long before the start. */
export function lockOpensAt(e: EventTimes, lockWindowH: number): number {
  if (lockWindowH <= 0 || lockWindowH > MAX_LOCK_WINDOW_H) throw new Error("the lock window must be between 1 and 144 hours");
  return e.start - lockWindowH * HOUR;
}

export function lockClosesAt(e: EventTimes): number {
  return e.start - (e.lockClosesBeforeMin === undefined ? LOCK_CLOSES_BEFORE_MS : e.lockClosesBeforeMin * MINUTE);
}

export type LockWindow = "too_early" | "open" | "closed";

export function lockWindow(e: EventTimes, lockWindowH: number, now: number): LockWindow {
  if (now < lockOpensAt(e, lockWindowH)) return "too_early";
  return now > lockClosesAt(e) ? "closed" : "open";
}

/**
 * The latest moment the engine may still decide a deposit: the shortest of the transfer expiries read back from
 * the nodes after the lock, less the safety margin. Past it the deposit is released, never paid late.
 */
export function hardDeadline(legExpiries: readonly number[]): number {
  if (legExpiries.length === 0) throw new Error("no transfer expiry was read from the nodes");
  return Math.min(...legExpiries) - SAFETY_MARGIN_MS;
}

export type DeadlineStatus = "ok" | "alert" | "past";

/** Within the safety margin of the hard deadline the keeper alerts; past it, it releases. */
export function deadlineStatus(deadline: number, now: number): DeadlineStatus {
  if (now > deadline) return "past";
  return deadline - now <= SAFETY_MARGIN_MS ? "alert" : "ok";
}

/** What the keeper does with a locked deposit, given the rule and the deadline. The deadline wins. */
export function keeperAction(input: { graceHasEnded: boolean; deadline: number; now: number }): "release" | "claim" | "wait" {
  if (input.now > input.deadline) return "release";
  return input.graceHasEnded ? "claim" : "wait";
}
