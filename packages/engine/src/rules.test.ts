import { describe, expect, it } from "vitest";
import { DOOR_OPENS_BEFORE_MS, HOUR, MINUTE, cancel, cancelOutcome, checkIn, eventCancelled, freeCancelEnd, graceEnd, graceEnded, isFinal, markArrived, outcomeOf, waive, type EventTimes, type RsvpState } from "./rules.js";

const e: EventTimes = { start: 1_000_000_000_000, graceMin: 30, freeCancelHours: 24 };
const FINAL_STATES: RsvpState[] = ["released_checkin", "released_cancel", "released_shop", "claimed_noshow", "claimed_late_cancel", "expired_unlocked", "timed_out"];
const NOT_LOCKED_STATES: RsvpState[] = ["booked", "waiting_lock"];

describe("times", () => {
  it("puts the end of grace after the start and the end of free cancel before it", () => {
    expect(graceEnd(e)).toBe(e.start + 30 * MINUTE);
    expect(freeCancelEnd(e)).toBe(e.start - 24 * HOUR);
  });
});

describe("check in at the door", () => {
  it("releases between the door opening and the end of grace", () => {
    for (const at of [e.start - DOOR_OPENS_BEFORE_MS, e.start - 1, e.start, e.start + 10 * MINUTE]) {
      expect(checkIn("locked", e, at)).toMatchObject({ kind: "release", to: "released_checkin" });
    }
  });
  it("releases exactly at the end of grace and not one millisecond later", () => {
    expect(checkIn("locked", e, graceEnd(e)).kind).toBe("release");
    expect(checkIn("locked", e, graceEnd(e) + 1)).toEqual({ kind: "refuse", code: "GRACE_OVER" });
  });
  it("is not open before the door opens", () => {
    expect(checkIn("locked", e, e.start - DOOR_OPENS_BEFORE_MS - 1)).toEqual({ kind: "refuse", code: "NOT_TODAY" });
  });
  it("refuses a deposit that is not locked", () => {
    for (const s of NOT_LOCKED_STATES) expect(checkIn(s, e, e.start)).toEqual({ kind: "refuse", code: "NOT_LOCKED" });
  });
  it("refuses a deposit that is already decided", () => {
    for (const s of FINAL_STATES) expect(checkIn(s, e, e.start)).toEqual({ kind: "refuse", code: "ALREADY_DECIDED" });
  });
});

describe("host marks arrived", () => {
  it("releases any time up to the end of grace, even long before the start", () => {
    expect(markArrived("locked", e, e.start - 20 * HOUR)).toMatchObject({ kind: "release", to: "released_shop" });
    expect(markArrived("locked", e, graceEnd(e))).toMatchObject({ kind: "release" });
  });
  it("is refused after the end of grace", () => {
    expect(markArrived("locked", e, graceEnd(e) + 1)).toEqual({ kind: "refuse", code: "GRACE_OVER" });
  });
  it("is refused for deposits that are not locked or already decided", () => {
    expect(markArrived("booked", e, e.start)).toMatchObject({ code: "NOT_LOCKED" });
    expect(markArrived("claimed_noshow", e, e.start)).toMatchObject({ code: "ALREADY_DECIDED" });
  });
});

describe("waive", () => {
  it("releases a locked deposit at any time", () => {
    expect(waive("locked")).toMatchObject({ kind: "release", to: "released_shop" });
  });
  it("cannot undo a deposit that was already paid out", () => {
    expect(waive("claimed_noshow")).toEqual({ kind: "refuse", code: "ALREADY_DECIDED" });
    expect(waive("claimed_late_cancel")).toEqual({ kind: "refuse", code: "ALREADY_DECIDED" });
  });
  it("refuses a deposit that is not locked", () => {
    expect(waive("waiting_lock")).toEqual({ kind: "refuse", code: "NOT_LOCKED" });
  });
});

describe("guest cancels", () => {
  it("releases before the free-cancel time", () => {
    expect(cancel("locked", e, freeCancelEnd(e) - 1)).toMatchObject({ kind: "release", to: "released_cancel" });
  });
  it("pays the host exactly at the free-cancel time and after it", () => {
    expect(cancel("locked", e, freeCancelEnd(e))).toMatchObject({ kind: "claim", to: "claimed_late_cancel" });
    expect(cancel("locked", e, e.start)).toMatchObject({ kind: "claim", to: "claimed_late_cancel" });
  });
  it("tells the guest the outcome before the tap", () => {
    expect(cancelOutcome(e, freeCancelEnd(e) - 1)).toBe("released");
    expect(cancelOutcome(e, freeCancelEnd(e))).toBe("claimed");
  });
  it("works with a zero free-cancel time: always late once the event starts", () => {
    const none = { ...e, freeCancelHours: 0 };
    expect(cancel("locked", none, none.start - 1).kind).toBe("release");
    expect(cancel("locked", none, none.start).kind).toBe("claim");
  });
  it("refuses a deposit that is not locked or already decided", () => {
    expect(cancel("booked", e, 0)).toMatchObject({ code: "NOT_LOCKED" });
    expect(cancel("released_checkin", e, 0)).toMatchObject({ code: "ALREADY_DECIDED" });
  });
});

describe("event cancelled by the host", () => {
  it("releases a locked deposit whatever the time", () => {
    expect(eventCancelled("locked")).toMatchObject({ kind: "release", to: "released_cancel" });
  });
  it("leaves deposits that are decided or not locked alone", () => {
    expect(eventCancelled("claimed_noshow")).toMatchObject({ kind: "refuse" });
    expect(eventCancelled("waiting_lock")).toMatchObject({ kind: "refuse" });
  });
});

describe("end of grace", () => {
  it("does nothing up to and including the last moment of grace", () => {
    expect(graceEnded("locked", e, graceEnd(e)).kind).toBe("none");
  });
  it("claims one millisecond after grace ends", () => {
    expect(graceEnded("locked", e, graceEnd(e) + 1)).toMatchObject({ kind: "claim", to: "claimed_noshow" });
  });
  it("never touches a deposit that is not locked", () => {
    for (const s of [...NOT_LOCKED_STATES, ...FINAL_STATES]) expect(graceEnded(s, e, graceEnd(e) + HOUR).kind).toBe("none");
  });
  it("agrees with check-in at the boundary: exactly one of them wins", () => {
    for (const at of [graceEnd(e) - 1, graceEnd(e), graceEnd(e) + 1]) {
      const released = checkIn("locked", e, at).kind === "release";
      const claimed = graceEnded("locked", e, at).kind === "claim";
      expect(released).not.toBe(claimed);
    }
  });
});

describe("states", () => {
  it("knows which states are final and what they mean", () => {
    for (const s of FINAL_STATES) expect(isFinal(s)).toBe(true);
    for (const s of ["booked", "waiting_lock", "locked"] as RsvpState[]) expect(isFinal(s)).toBe(false);
    expect(outcomeOf("released_shop")).toBe("released");
    expect(outcomeOf("claimed_late_cancel")).toBe("claimed");
    expect(outcomeOf("expired_unlocked")).toBeNull();
    expect(outcomeOf("locked")).toBeNull();
  });
});

describe("a demo event with a shorter door and lock window", () => {
  const demo: EventTimes = { ...e, doorOpensBeforeMin: 5 };
  it("opens the door five minutes before the start", () => {
    expect(checkIn("locked", demo, demo.start - 5 * MINUTE - 1)).toEqual({ kind: "refuse", code: "NOT_TODAY" });
    expect(checkIn("locked", demo, demo.start - 5 * MINUTE).kind).toBe("release");
  });
});
