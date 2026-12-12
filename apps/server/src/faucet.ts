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
  ) {
    this.client = new ccc.ClientPublicTestnet({ url: ckbRpcUrl, fallbacks: [] });
    this.signer = new ccc.SignerCkbPrivateKey(this.client, privateKey);
  }

  send(lock: Script, amountCkb = this.amountCkb): Promise<{ txHash: string; amountCkb: number }> {
    const next = this.queue.then(() => this.sendWithRetry(lock, amountCkb));
    this.queue = next.catch(() => undefined);
    return next;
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
