import { describe, expect, it } from "vitest";
import { newSalt, passwordFromPasskey, passwordFromPin, readMeta, writeMeta, type KeyValueStore } from "./unlock.js";

const fast = 2 ** 8;
const memory = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
};

describe("unlock", () => {
  const salt = "00112233445566778899aabbccddeeff";

  it("gives the same password for the same PIN and salt", () => {
    expect(passwordFromPin("123456", salt, fast)).toBe(passwordFromPin("123456", salt, fast));
  });

  it("gives another password for another PIN or another salt", () => {
    const base = passwordFromPin("123456", salt, fast);
    expect(passwordFromPin("123457", salt, fast)).not.toBe(base);
    expect(passwordFromPin("123456", "ff112233445566778899aabbccddeeff", fast)).not.toBe(base);
  });

  it("refuses a PIN that is not six digits", () => {
    for (const pin of ["12345", "1234567", "abcdef", ""]) expect(() => passwordFromPin(pin, salt, fast)).toThrow(/six digits/);
  });

  it("turns a passkey secret into a password and refuses a wrong size", () => {
    expect(passwordFromPasskey(new Uint8Array(32).fill(1))).toBe("01".repeat(32));
    expect(() => passwordFromPasskey(new Uint8Array(16))).toThrow(/unexpected/);
  });

  it("makes a fresh salt each time", () => {
    expect(newSalt()).not.toBe(newSalt());
    expect(newSalt()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("remembers how the wallet unlocks, and ignores damaged notes", () => {
    const store = memory();
    expect(readMeta(store)).toBeNull();
    writeMeta(store, { kind: "pin", salt });
    expect(readMeta(store)).toEqual({ kind: "pin", salt });
    store.data.set("showup-unlock", "{broken");
    expect(readMeta(store)).toBeNull();
    store.data.set("showup-unlock", JSON.stringify({ kind: "pin", salt: "zz" }));
    expect(readMeta(store)).toBeNull();
  });
});
