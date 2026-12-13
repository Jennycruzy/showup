import { beforeEach, describe, expect, it } from "vitest";
import { newSigningKey, signNotice } from "@showup/engine/src/browser.js";
import { findTaken, isRelease, type PaymentLookup } from "./receipts.js";

const key = newSigningKey();
const receipt = (hash: string, outcome = "released_checkin") => signNotice({ rsvp: `r-${hash.slice(0, 4)}`, hash, kind: "released", outcome, at: 1 }, key.secretKey);
const H1 = `0x${"11".repeat(32)}`;
const H2 = `0x${"22".repeat(32)}`;

function lookup(by: Record<string, { status?: string; secret?: string | null }>, hashOf: (s: string) => string = (s) => `0x${s.slice(2, 4).repeat(32)}`): PaymentLookup {
  return { status: async (h) => by[h]?.status, secret: async (h) => by[h]?.secret ?? null, hashOf };
}

describe("release receipts", () => {
  it("count as releases when the outcome is a release, whatever started it", () => {
    expect(isRelease(receipt(H1))).toBe(true);
    expect(isRelease(receipt(H1, "claimed_noshow"))).toBe(false);
    expect(isRelease({ outcome: "released_checkin" })).toBe(true);
    expect(isRelease({ outcome: "claimed_late_cancel" })).toBe(false);
  });
});

describe("the cheat check", () => {
  beforeEach(() => undefined);

  it("finds nothing when every released deposit was refunded", async () => {
    const taken = await findTaken(lookup({ [H1]: { status: "Failed" }, [H2]: { status: "Inflight" } }), [receipt(H1), receipt(H2)]);
    expect(taken).toEqual([]);
  });

  it("finds a released deposit that was settled with a secret that fits", async () => {
    const taken = await findTaken(lookup({ [H1]: { status: "Success", secret: `0x11${"00".repeat(31)}` }, [H2]: { status: "Failed" } }), [receipt(H1), receipt(H2)]);
    expect(taken).toHaveLength(1);
    expect(taken[0]!.receipt.hash).toBe(H1);
    expect(taken[0]!.preimage).toBe(`0x11${"00".repeat(31)}`);
  });

  it("does not accuse anyone when the secret does not fit the hash", async () => {
    expect(await findTaken(lookup({ [H1]: { status: "Success", secret: `0x99${"00".repeat(31)}` } }), [receipt(H1)])).toEqual([]);
    expect(await findTaken(lookup({ [H1]: { status: "Success", secret: null } }), [receipt(H1)])).toEqual([]);
  });
});
