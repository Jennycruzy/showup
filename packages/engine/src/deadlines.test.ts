import { describe, expect, it } from "vitest";
import { DEFAULT_LOCK_WINDOW_H, MAX_FINAL_EXPIRY_MS, MIN_FINAL_EXPIRY_MS, deadlineStatus, finalExpiryDelta, hardDeadline, keeperAction, lockClosesAt, lockOpensAt, lockWindow } from "./deadlines.js";
import { HOUR, MINUTE, graceEnd, type EventTimes } from "./rules.js";

const e: EventTimes = { start: 2_000_000_000_000, graceMin: 30, freeCancelHours: 24 };

describe("how long a deposit is held", () => {
  it("runs to a day after the grace time ends", () => {
    const now = e.start - 24 * HOUR;
    expect(finalExpiryDelta(e, now)).toBe(24 * HOUR + 30 * MINUTE + 24 * HOUR);
  });
  it("is never shorter than the network accepts", () => {
    expect(finalExpiryDelta(e, graceEnd(e) + 30 * HOUR)).toBe(MIN_FINAL_EXPIRY_MS);
  });
  it("is never longer than seven days", () => {
    expect(finalExpiryDelta(e, e.start - 20 * 24 * HOUR)).toBe(MAX_FINAL_EXPIRY_MS);
  });
  it("rounds a part millisecond up", () => {
    expect(finalExpiryDelta(e, e.start - 24 * HOUR - 0.5)).toBe(Math.ceil(48.5 * HOUR + 0.5));
  });
});

describe("the lock window", () => {
  it("opens a day before by default and closes four hours before", () => {
    expect(lockOpensAt(e, DEFAULT_LOCK_WINDOW_H)).toBe(e.start - 24 * HOUR);
    expect(lockClosesAt(e)).toBe(e.start - 4 * HOUR);
  });
  it("says too early, open or closed", () => {
    expect(lockWindow(e, 24, e.start - 25 * HOUR)).toBe("too_early");
    expect(lockWindow(e, 24, e.start - 24 * HOUR)).toBe("open");
    expect(lockWindow(e, 24, e.start - 4 * HOUR)).toBe("open");
    expect(lockWindow(e, 24, e.start - 4 * HOUR + 1)).toBe("closed");
  });
  it("can be widened to six days and no further", () => {
    expect(lockOpensAt(e, 144)).toBe(e.start - 144 * HOUR);
    expect(() => lockOpensAt(e, 145)).toThrow();
    expect(() => lockOpensAt(e, 0)).toThrow();
  });
});

describe("the hard deadline", () => {
  it("is the shortest transfer expiry less twelve hours", () => {
    expect(hardDeadline([100 * HOUR, 60 * HOUR, 90 * HOUR])).toBe(48 * HOUR);
  });
  it("needs at least one expiry read from the nodes", () => {
    expect(() => hardDeadline([])).toThrow();
  });
  it("is ok, then alert inside twelve hours, then past", () => {
    const d = 100 * HOUR;
    expect(deadlineStatus(d, d - 13 * HOUR)).toBe("ok");
    expect(deadlineStatus(d, d - 12 * HOUR)).toBe("alert");
    expect(deadlineStatus(d, d)).toBe("alert");
    expect(deadlineStatus(d, d + 1)).toBe("past");
  });
});

describe("what the keeper does", () => {
  const d = 1000;
  it("waits while grace runs", () => expect(keeperAction({ graceHasEnded: false, deadline: d, now: 10 })).toBe("wait"));
  it("claims when grace has ended and the deadline is not past", () => expect(keeperAction({ graceHasEnded: true, deadline: d, now: 10 })).toBe("claim"));
  it("releases past the deadline, even when grace ended: never pays late", () => {
    expect(keeperAction({ graceHasEnded: true, deadline: d, now: d + 1 })).toBe("release");
    expect(keeperAction({ graceHasEnded: false, deadline: d, now: d + 1 })).toBe("release");
  });
  it("still claims at the deadline itself", () => expect(keeperAction({ graceHasEnded: true, deadline: d, now: d })).toBe("claim"));
});

describe("a demo event's lock window", () => {
  const demo: EventTimes = { ...e, lockClosesBeforeMin: 2 };
  it("closes two minutes before the start", () => {
    expect(lockClosesAt(demo)).toBe(demo.start - 2 * MINUTE);
    expect(lockWindow(demo, 24, demo.start - 2 * MINUTE)).toBe("open");
    expect(lockWindow(demo, 24, demo.start - 2 * MINUTE + 1)).toBe("closed");
  });
});
