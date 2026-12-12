import { describe, expect, it } from "vitest";
import { canonicalRows, decodeCell, encodeCell, matches, rootOf, type DayRecord } from "./day.js";

const record: DayRecord = {
  host: "tunde",
  day: "2026-12-14",
  rows: [
    { booking: "0xbb", outcome: "claimed", at: 1_700_000_300 },
    { booking: "0xaa", outcome: "released", at: 1_700_000_100 },
    { booking: "0xcc", outcome: "waived", at: 1_700_000_200 },
  ],
};

describe("day record", () => {
  it("hashes the same rows to the same root in any order", () => {
    const shuffled = { ...record, rows: [...record.rows].reverse() };
    expect(rootOf(shuffled).root).toBe(rootOf(record).root);
  });

  it("counts every outcome", () => {
    expect(rootOf(record).counts).toEqual({ released: 1, claimed: 1, waived: 1 });
  });

  it("changes the root when a claim is quietly turned into a release", () => {
    const edited = { ...record, rows: record.rows.map((r) => (r.booking === "0xbb" ? { ...r, outcome: "released" as const } : r)) };
    expect(rootOf(edited).root).not.toBe(rootOf(record).root);
  });

  it("changes the root when a row is left out", () => {
    expect(rootOf({ ...record, rows: record.rows.slice(1) }).root).not.toBe(rootOf(record).root);
  });

  it("round-trips through the cell text", () => {
    const root = rootOf(record);
    expect(decodeCell(encodeCell(root))).toEqual(root);
  });

  it("verifies the rows against the cell and refuses edited rows", () => {
    const cell = decodeCell(encodeCell(rootOf(record)));
    expect(matches(record, cell)).toBe(true);
    expect(matches({ ...record, rows: record.rows.slice(1) }, cell)).toBe(false);
    expect(matches({ ...record, host: "someone-else" }, cell)).toBe(false);
  });

  it("sorts rows by booking in the hashed text", () => {
    expect(canonicalRows(record.rows)).toBe('[["0xaa","released",1700000100],["0xbb","claimed",1700000300],["0xcc","waived",1700000200]]');
  });

  it("refuses an unknown outcome", () => {
    expect(() => rootOf({ ...record, rows: [{ booking: "0x1", outcome: "stolen" as never, at: 1 }] })).toThrow(/unknown outcome/);
  });
});
