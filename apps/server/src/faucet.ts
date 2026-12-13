import { ccc } from "@ckb-ccc/core";
import type { Script } from "fiber-lsp-sdk";

const CKB = 100_000_000n;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends test coins from the faucet wallet, one transaction at a time. */
export class Faucet {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly client: ccc.Client;
  private readonly signer: ccc.SignerCkbPrivateKey;

  constructor(
    ckbRpcUrl: string,
    privateKey: string,
    private readonly amountCkb: number,
    private readonly lockCellDep: { txHash: string; index: number },
    private readonly commitWaitMs = 90_000,
  ) {
    this.client = new ccc.ClientPublicTestnet({ url: ckbRpcUrl, fallbacks: [] });
    this.signer = new ccc.SignerCkbPrivateKey(this.client, privateKey);
  }

  /**
   * One send at a time, and the next one starts only after this one is committed: a second transaction made while the first is still
   * waiting would spend the same cell and be turned away.
   */
  send(lock: Script, amountCkb = this.amountCkb): Promise<{ txHash: string; amountCkb: number }> {
    const next = this.queue.then(async () => {
      const sent = await this.sendWithRetry(lock, amountCkb);
      await this.waitCommitted(sent.txHash);
      return sent;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Waits (up to `maxMs`) until the network has committed the transaction. A transaction that stays pending does not hold the queue for ever. */
  private async waitCommitted(txHash: string, maxMs = this.commitWaitMs): Promise<void> {
    const end = Date.now() + maxMs;
    while (Date.now() < end) {
      const r = await this.client.getTransaction(txHash).catch(() => undefined);
      const status = r?.status;
      if (status === "committed" || status === "rejected" || status === "unknown") return;
      await sleep(2000);
    }
  }

  private async sendWithRetry(lock: Script, amountCkb: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.sendOnce(lock, amountCkb);
      } catch (error) {
        // A transaction made from cells another one just spent is made again from the new state.
        if (attempt >= 5 || !/RBF|Resolve|Dead|Duplicate/i.test(String(error))) throw error;
        await sleep(1500);
      }
    }
  }

  private async sendOnce(lock: Script, amountCkb: number) {
    const tx = ccc.Transaction.from({
      outputs: [{ lock: { codeHash: lock.code_hash, hashType: lock.hash_type, args: lock.args }, capacity: BigInt(amountCkb) * CKB }],
      outputsData: ["0x"],
    });
    await tx.completeInputsByCapacity(this.signer);
    await tx.completeFeeBy(this.signer, 1000);
    tx.cellDeps = [ccc.CellDep.from({ outPoint: { txHash: this.lockCellDep.txHash, index: this.lockCellDep.index }, depType: "depGroup" })];
    const signed = await this.signer.signOnlyTransaction(tx);
    const txHash = await this.client.sendTransactionNoCache(signed);
    return { txHash, amountCkb };
  }
}
