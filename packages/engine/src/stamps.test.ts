import { describe, expect, it } from "vitest";
import { checkRecord, eventTag, isEstablished, newSalt, newSigningKey, signStamp, verifyStamp, type ShownStamp } from "./index.js";

const DAY = 86_400_000;
const key = newSigningKey();

function shown(host: string, event: string, came = 1_700_000_000): ShownStamp {
  const salt = newSalt();
  const tag = eventTag(event, salt);
  return { ...signStamp({ host, tag, came }, key.secretKey), event, salt };
}

describe("stamps", () => {
  it("a stamp verifies with the engine key and fails when changed", () => {
    const s = shown("h1", "e1");
    expect(verifyStamp(s, key.publicKey)).toBe(true);
    expect(verifyStamp({ ...s, came: s.came + 1 }, key.publicKey)).toBe(false);
    expect(verifyStamp(s, newSigningKey().publicKey)).toBe(false);
  });

  it("the tag hides the event: two guests at one event get different tags", () => {
    expect(eventTag("e1", newSalt())).not.toBe(eventTag("e1", newSalt()));
    expect(eventTag("e1", "aa")).toBe(eventTag("e1", "aa"));
  });

  it("a host is established after 3 past events of 5 locked guests over 7 days", () => {
    const now = 100 * DAY;
    const ev = (d: number, locked = 5) => ({ start: d * DAY, locked });
    expect(isEstablished([ev(80), ev(84), ev(87)], now)).toBe(true);
    expect(isEstablished([ev(80), ev(84), ev(86)], now)).toBe(false);
    expect(isEstablished([ev(80), ev(84), ev(87, 4)], now)).toBe(false);
    expect(isEstablished([ev(80), ev(84), ev(101)], now)).toBe(false);
  });

  it("stamps from two established hosts pass", () => {
    const r = checkRecord([shown("a", "ea"), shown("b", "eb")], "c", key.publicKey, () => true, () => true);
    expect(r).toEqual({ ok: true, came: 2, hosts: 2, refused: [] });
  });

  it("a host's own stamps never count for its own event", () => {
    const r = checkRecord([shown("a", "ea"), shown("c", "ec")], "c", key.publicKey, () => true, () => true);
    expect(r.ok).toBe(false);
    expect(r.refused).toEqual(["own_host"]);
  });

  it("a stamp from a host that is not established is refused", () => {
    const r = checkRecord([shown("a", "ea"), shown("b", "eb")], "c", key.publicKey, () => true, (h) => h === "a");
    expect(r.ok).toBe(false);
    expect(r.refused).toEqual(["not_established"]);
  });

  it("forged, mismatched, unknown and repeated stamps are refused", () => {
    const good = shown("a", "ea");
    const forged = { ...shown("b", "eb"), sig: signStamp({ host: "b", tag: "00", came: 1 }, newSigningKey().secretKey).sig };
    const mismatch = { ...shown("b", "eb"), event: "other" };
    const r = checkRecord([good, good, forged, mismatch, shown("d", "ed")], "c", key.publicKey, (h) => h !== "d", () => true);
    expect(r.came).toBe(1);
    expect(r.refused).toEqual(["repeat", "bad_signature", "tag_mismatch", "not_found"]);
  });
});
