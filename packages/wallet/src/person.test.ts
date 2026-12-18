import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStorage } from "fiber-lsp-sdk";
import { Person } from "./person.js";
import { WALLET_POLLING } from "./polling.js";

function walletWith(socket: { connected: boolean } | undefined) {
  const scheduled: number[] = [];
  const client = { options: { pollIntervalMs: 0, webSocketPollIntervalMs: 0 }, socket, schedule: (d: number) => void scheduled.push(d) };
  const person = Object.create(Person.prototype) as Person;
  (person as unknown as { client: unknown }).client = client;
  (person as unknown as { wantFast: boolean }).wantFast = true;
  return { person, client, scheduled };
}

describe("how often a wallet looks", () => {
  it("looks slowly only when it is unused and has a socket that can wake it", () => {
    const { person, client } = walletWith({ connected: true });
    person.setPolling(false);
    expect(client.options.pollIntervalMs).toBe(Person.IDLE_POLL_MS);
    person.setPolling(true);
    expect(client.options).toEqual(WALLET_POLLING);
  });

  it("keeps the fast look when there is no socket, and goes slow when the socket comes", () => {
    const { person, client } = walletWith(undefined);
    person.setPolling(false);
    expect(client.options.pollIntervalMs).toBe(WALLET_POLLING.pollIntervalMs);
    (client as { socket?: { connected: boolean } }).socket = { connected: true };
    person.applyPolling();
    expect(client.options.pollIntervalMs).toBe(Person.IDLE_POLL_MS);
  });

  it("looks at once when it goes from slow to fast", () => {
    const { person, scheduled } = walletWith({ connected: true });
    person.setPolling(false);
    person.setPolling(true);
    expect(scheduled).toEqual([0]);
  });
});

describe("saving a wallet", () => {
  it("writes a copy after every change to the wallet's own state, and still writes once more after a burst", async () => {
    const written: number[] = [];
    let state = 0;
    const storage = { commit: async () => void state++ };
    const person = Object.create(Person.prototype) as Person;
    Object.assign(person, { storage, saving: Promise.resolve(), saveQueued: false, name: "t" });
    (person as unknown as { save: () => Promise<void> }).save = function (this: { saving: Promise<void> }) {
      this.saving = this.saving.then(async () => {
        await new Promise((r) => setTimeout(r, 5));
        written.push(state);
      });
      return this.saving;
    };
    Object.assign(person, { lastSaveAt: 0 });
    Person.SAVE_GAP_MS = 40;
    person.saveOnEveryChange();
    for (let i = 0; i < 20; i++) await storage.commit();
    await new Promise((r) => setTimeout(r, 150));
    expect(written.at(-1)).toBe(20);
    expect(written.length).toBeLessThanOrEqual(3);
    // A steady stream of changes is written about once per gap, and the last change is always written.
    written.length = 0;
    for (let i = 0; i < 20; i++) {
      await storage.commit();
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 150));
    expect(written.at(-1)).toBe(40);
    expect(written.length).toBeLessThanOrEqual(8);
    Person.SAVE_GAP_MS = 1000;
  });
});

describe("writing only what is new", () => {
  it("skips a copy when only the save counter and clock moved, and writes any other change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "person-"));
    const storage = new MemoryStorage();
    const records = (storage as unknown as { records: Map<string, unknown> }).records;
    const record = { schema: 1, revision: 1, info: { tenantId: "t", updatedAt: 1 }, signer: { snapshot: "a", session: "s" }, n: 1n };
    records.set("tenant/t", record);
    const person = Object.create(Person.prototype) as Person;
    Object.assign(person, { storage, saving: Promise.resolve(), name: "w", key: "0x01", tenantId: "t", token: "tok", channelId: "0x02", env: { dir, password: "pw" } });
    const file = (Person as unknown as { file(env: unknown, name: string): string }).file({ dir }, "w");
    const writes = () => (existsSync(file) ? statSync(file).mtimeMs + ":" + readFileSync(file, "utf8").length : "none");
    await person.save();
    const first = writes();
    expect(first).not.toBe("none");
    record.revision = 2;
    record.info.updatedAt = 2;
    await new Promise((r) => setTimeout(r, 15));
    await person.save();
    expect(writes()).toBe(first);
    record.signer.snapshot = "b";
    await new Promise((r) => setTimeout(r, 15));
    await person.save();
    expect(writes()).not.toBe(first);
    const restored = new MemoryStorage();
    await restored.importBackup((JSON.parse(readFileSync(file, "utf8")) as { backup: string }).backup, "pw");
    expect(((await restored.get("tenant/t")) as typeof record).signer.snapshot).toBe("b");
  });
});

describe("which wallet errors close a wallet", () => {
  it("lets a failed request pass and closes a wallet whose own state was refused", () => {
    expect(Person.passes(Object.assign(new TypeError("fetch failed"), {}))).toBe(true);
    expect(Person.passes({ name: "TimeoutError" })).toBe(true);
    expect(Person.passes({ code: "NETWORK" })).toBe(true);
    expect(Person.passes({ code: "UNKNOWN_OUTCOME" })).toBe(true);
    expect(Person.passes({ code: "VERIFICATION" })).toBe(false);
    expect(Person.passes({ code: "AUTH" })).toBe(false);
  });
});
