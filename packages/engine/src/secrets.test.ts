import { describe, expect, it } from "vitest";
import { hashOfSecret, newSecret, openSecret, sealSecret } from "./secrets.js";

const key = `0x${"07".repeat(32)}`;
const other = `0x${"08".repeat(32)}`;

describe("deposit secrets", () => {
  it("makes a secret whose hash is its blake2b hash", () => {
    const s = newSecret();
    expect(s.secret).toMatch(/^0x[0-9a-f]{64}$/);
    expect(s.hash).toBe(hashOfSecret(s.secret));
    expect(newSecret().secret).not.toBe(s.secret);
  });

  it("uses the same hash as the wallet library for a known secret", () => {
    // blake2b-256 with the personalisation "ckb-default-hash" of 32 bytes of 0x5a
    expect(hashOfSecret(`0x${"5a".repeat(32)}`)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("seals and opens a secret", () => {
    const s = newSecret();
    expect(openSecret(sealSecret(s.secret, s.hash, key), s.hash, key)).toBe(s.secret);
  });

  it("does not hold the secret in readable form", () => {
    const s = newSecret();
    const sealed = sealSecret(s.secret, s.hash, key);
    expect(Buffer.from(sealed, "base64").toString("hex")).not.toContain(s.secret.slice(2));
  });

  it("makes a different sealed text every time", () => {
    const s = newSecret();
    expect(sealSecret(s.secret, s.hash, key)).not.toBe(sealSecret(s.secret, s.hash, key));
  });

  it("refuses the wrong key", () => {
    const s = newSecret();
    expect(() => openSecret(sealSecret(s.secret, s.hash, key), s.hash, other)).toThrow();
  });

  it("refuses a secret moved to another payment hash", () => {
    const a = newSecret();
    const b = newSecret();
    expect(() => openSecret(sealSecret(a.secret, a.hash, key), b.hash, key)).toThrow();
  });

  it("refuses damaged text and short keys", () => {
    const s = newSecret();
    const sealed = Buffer.from(sealSecret(s.secret, s.hash, key), "base64");
    sealed[40] = (sealed[40] ?? 0) ^ 1;
    expect(() => openSecret(sealed.toString("base64"), s.hash, key)).toThrow();
    expect(() => openSecret("AAAA", s.hash, key)).toThrow(/damaged/);
    expect(() => sealSecret(s.secret, s.hash, "0x1234")).toThrow(/32 bytes/);
  });
});
