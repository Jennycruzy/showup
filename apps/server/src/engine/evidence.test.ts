import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evidenceRow, writeEvidence } from "./evidence.js";
import type { RsvpRow } from "./store.js";

const row = (over: Partial<RsvpRow> = {}): RsvpRow => ({ id: "r1", event: "e1", label: "OURS", guest_ref: "g", hash: "0xaa", secret_enc: "s", invoice: null, final_delta_ms: null, deadline: null, state: "released_checkin", waitlist_pos: null, pending_to: null, pending_since: null, locked_at: 100, decided_at: 900, created: 1, ...over });
const log = [{ at: 100, actor: "engine", from_state: "booked", to_state: "locked", reason: "x" }, { at: 900, actor: "guest", from_state: "locked", to_state: "released_checkin", reason: "door" }];

describe("evidence rows", () => {
  it("say what was decided and how long it took", () => {
    expect(evidenceRow(row(), log, 400)).toMatchObject({ rsvp: "r1", outcome: "released", settledInMs: 500, lockedAt: 100 });
  });
  it("never carry a guest reference or a secret", () => {
    const text = JSON.stringify(evidenceRow(row(), log, 400));
    expect(text).not.toContain("secret_enc");
    expect(text).not.toContain("guest_ref");
    expect(text).not.toContain('"g"');
  });
  it("writes one line per deposit for OURS and JUDGE, none for PUBLIC", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ev-")), "sub", "runs.jsonl");
    writeEvidence(path, evidenceRow(row(), log, 400));
    writeEvidence(path, evidenceRow(row({ id: "r2", label: "JUDGE" }), log, 400));
    writeEvidence(path, evidenceRow(row({ id: "r3", label: "PUBLIC" }), log, 400));
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l).rsvp)).toEqual(["r1", "r2"]);
    expect(existsSync(path)).toBe(true);
  });
});
