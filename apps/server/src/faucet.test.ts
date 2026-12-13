import { describe, expect, it } from "vitest";
import { Faucet } from "./faucet.js";

const key = `0x${"11".repeat(32)}`;
const lock = { code_hash: `0x${"22".repeat(32)}`, hash_type: "type", args: `0x${"33".repeat(20)}` } as never;

function faucetWith(events: string[], commitMs: number) {
  const f = new Faucet("http://127.0.0.1:1/", key, 600, { txHash: `0x${"44".repeat(32)}`, index: 0 });
  let n = 0;
  const internals = f as unknown as { sendWithRetry: (l: unknown, a: number) => Promise<{ txHash: string; amountCkb: number }>; waitCommitted: (h: string) => Promise<void> };
  internals.sendWithRetry = async () => {
    const id = ++n;
    events.push(`send ${id}`);
    return { txHash: `tx${id}`, amountCkb: 600 };
  };
  internals.waitCommitted = async (h) => {
    await new Promise((r) => setTimeout(r, commitMs));
    events.push(`committed ${h}`);
  };
  return f;
}

describe("the faucet", () => {
  it("starts the next send only after the last one is committed", async () => {
    const events: string[] = [];
    const f = faucetWith(events, 20);
    await Promise.all([f.send(lock), f.send(lock), f.send(lock)]);
    expect(events).toEqual(["send 1", "committed tx1", "send 2", "committed tx2", "send 3", "committed tx3"]);
  });

  it("answers with the transaction once it is committed", async () => {
    const events: string[] = [];
    const f = faucetWith(events, 10);
    const sent = await f.send(lock, 700);
    expect(sent.txHash).toBe("tx1");
    expect(events).toContain("committed tx1");
  });

  it("goes on after a send that failed", async () => {
    const events: string[] = [];
    const f = faucetWith(events, 5);
    const internals = f as unknown as { sendWithRetry: () => Promise<{ txHash: string; amountCkb: number }> };
    const good = internals.sendWithRetry;
    let first = true;
    internals.sendWithRetry = async () => {
      if (first) {
        first = false;
        throw new Error("pool rejected");
      }
      return good();
    };
    await expect(f.send(lock)).rejects.toThrow("pool rejected");
    await expect(f.send(lock)).resolves.toMatchObject({ txHash: "tx1" });
  });
});
