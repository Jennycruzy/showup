/** Every refusal has a code and one plain sentence that says what happened and what happens next. */
export const MESSAGES = {
  LOCK_FAILED: "We couldn't lock your deposit. Nothing left your wallet. Try again.",
  NO_ROUTE: "The network is busy. Nothing left your wallet. Try again in a minute.",
  SLOT_TAKEN: "That spot was just taken. You are on the waiting list and nothing was charged.",
  TOO_FAR: "This event is more than {days} away. We'll remind you to lock your spot on {date}.",
  CODE_OLD: "That door code has changed. Scan the one on the screen now.",
  NOT_TODAY: "The door is not open yet. Check in when the event starts.",
  GRACE_OVER: "The check-in time is over. The deposit is being paid by the published rule.",
  LATE_CANCEL: "Cancelling now sends your deposit to the host.",
  HOST_OFFLINE: "The host's wallet is closed right now. Your deposit stays locked and safe.",
  NODE_DOWN: "The network is not answering right now. Nothing left your wallet. Try again in a minute.",
  REFUND_PENDING: "Released. It's back in your wallet as soon as this page finishes syncing.",
  NOT_LOCKED: "This deposit is not locked, so there is nothing to change.",
  ALREADY_DECIDED: "This deposit is already decided.",
  NOT_YOUR_EVENT: "That is not your event.",
  EVENT_FULL: "This event is full. You are on the waiting list.",
  BOOKING_CLOSED: "Booking for this event has closed: deposits had to be locked before the start.",
  BAD_REQUEST: "That request is not allowed.",
} as const;

export type Code = keyof typeof MESSAGES;

export class EngineError extends Error {
  constructor(
    readonly code: Code,
    readonly detail?: Record<string, string | number>,
  ) {
    super(sentence(code, detail));
  }
}

/** The plain sentence for a code, with {name} filled from the detail. */
export function sentence(code: Code, detail: Record<string, string | number> = {}): string {
  return MESSAGES[code].replace(/\{(\w+)\}/g, (_m, key: string) => String(detail[key] ?? ""));
}
