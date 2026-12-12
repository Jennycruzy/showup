import { describe, expect, it } from "vitest";
import { DOOR_MAX_AGE_MS, DOOR_MAX_FUTURE_MS, DOOR_STEP_MS, checkArrivedMark, checkDoorPass, isGenuinePass, makeArrivedMark, makeDoorPass } from "./door.js";
import { newSigningKey } from "./notices.js";

const host = newSigningKey();
const other = newSigningKey();
const now = 1_790_000_000_000;

describe("door codes", () => {
  it("rounds the time down to the step so every phone shows the same code", () => {
    const a = makeDoorPass("e1", now, host.secretKey);
    const b = makeDoorPass("e1", now + 1000, host.secretKey);
    expect(a.t % DOOR_STEP_MS).toBe(0);
    expect(a.t <= now).toBe(true);
    expect(now - a.t).toBeLessThan(DOOR_STEP_MS);
    expect(b.t === a.t || b.t === a.t + DOOR_STEP_MS).toBe(true);
  });

  it("changes after thirty seconds", () => {
    expect(makeDoorPass("e1", now + DOOR_STEP_MS, host.secretKey).t).toBe(makeDoorPass("e1", now, host.secretKey).t + DOOR_STEP_MS);
  });

  it("accepts a fresh code", () => {
    expect(checkDoorPass(makeDoorPass("e1", now, host.secretKey), "e1", host.publicKey, now)).toBe("ok");
  });

  it("accepts a code up to sixty seconds old and refuses it after", () => {
    const pass = makeDoorPass("e1", now, host.secretKey);
    expect(checkDoorPass(pass, "e1", host.publicKey, pass.t + DOOR_MAX_AGE_MS)).toBe("ok");
    expect(checkDoorPass(pass, "e1", host.publicKey, pass.t + DOOR_MAX_AGE_MS + 1)).toBe("old");
  });

  it("refuses a screenshot forwarded later", () => {
    const pass = makeDoorPass("e1", now, host.secretKey);
    expect(checkDoorPass(pass, "e1", host.publicKey, now + 10 * 60_000)).toBe("old");
  });

  it("refuses a code from the future beyond a few seconds of clock difference", () => {
    const pass = makeDoorPass("e1", now + DOOR_STEP_MS * 2, host.secretKey);
    expect(checkDoorPass(pass, "e1", host.publicKey, pass.t - DOOR_MAX_FUTURE_MS)).toBe("ok");
    expect(checkDoorPass(pass, "e1", host.publicKey, pass.t - DOOR_MAX_FUTURE_MS - 1)).toBe("future");
  });

  it("refuses a code for another event", () => {
    expect(checkDoorPass(makeDoorPass("e2", now, host.secretKey), "e1", host.publicKey, now)).toBe("wrong_event");
  });

  it("refuses a code signed by someone other than the host", () => {
    expect(checkDoorPass(makeDoorPass("e1", now, other.secretKey), "e1", host.publicKey, now)).toBe("bad_signature");
  });

  it("refuses a changed time", () => {
    const pass = makeDoorPass("e1", now, host.secretKey);
    expect(checkDoorPass({ ...pass, t: pass.t + DOOR_STEP_MS }, "e1", host.publicKey, now)).toBe("bad_signature");
  });

  it("refuses a malformed signature without throwing", () => {
    expect(checkDoorPass({ event: "e1", t: now, sig: "zz" }, "e1", host.publicKey, now)).toBe("bad_signature");
  });

  it("knows a genuine pass at any age, for the proof after a check-in", () => {
    const pass = makeDoorPass("e1", now, host.secretKey);
    expect(isGenuinePass(pass, host.publicKey)).toBe(true);
    expect(isGenuinePass({ ...pass, event: "e9" }, host.publicKey)).toBe(false);
    expect(isGenuinePass(pass, other.publicKey)).toBe(false);
  });
});

describe("arrived marks", () => {
  it("are signed by the host for one guest", () => {
    const mark = makeArrivedMark("e1", "r1", now, host.secretKey);
    expect(checkArrivedMark(mark, "e1", "r1", host.publicKey, now)).toBe(true);
  });
  it("cannot be used for another guest, event, key or time", () => {
    const mark = makeArrivedMark("e1", "r1", now, host.secretKey);
    expect(checkArrivedMark(mark, "e1", "r2", host.publicKey, now)).toBe(false);
    expect(checkArrivedMark(mark, "e2", "r1", host.publicKey, now)).toBe(false);
    expect(checkArrivedMark(mark, "e1", "r1", other.publicKey, now)).toBe(false);
    expect(checkArrivedMark(mark, "e1", "r1", host.publicKey, now + 5 * 60_000)).toBe(false);
    expect(checkArrivedMark({ ...mark, at: now + 1 }, "e1", "r1", host.publicKey, now)).toBe(false);
  });
});

import { checkHostAuth, makeHostAuth } from "./door.js";

describe("host sign-in", () => {
  it("accepts a fresh signature by the door key", () => {
    expect(checkHostAuth(makeHostAuth("h1", now, host.secretKey), "h1", host.publicKey, now)).toBe(true);
  });
  it("refuses another host, another key, an old one, or nothing", () => {
    const header = makeHostAuth("h1", now, host.secretKey);
    expect(checkHostAuth(header, "h2", host.publicKey, now)).toBe(false);
    expect(checkHostAuth(header, "h1", other.publicKey, now)).toBe(false);
    expect(checkHostAuth(header, "h1", host.publicKey, now + 2 * 60_000)).toBe(false);
    expect(checkHostAuth(undefined, "h1", host.publicKey, now)).toBe(false);
    expect(checkHostAuth("1.zz", "h1", host.publicKey, now)).toBe(false);
  });
});
