// A wallet that lives in a server process: made once, kept on disk, restored on every start.
// Used for the hosts and guests we run ourselves. Node only.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { MemoryStorage, fiberlsp } from "fiber-lsp-sdk";
import type { FiberLspClient, Hex, Script } from "fiber-lsp-sdk";
import { chainProvider } from "./chain.js";
import { CKB, lockForKey, privateKeyFundingWallet, type FundingConfig } from "./funding.js";
import type { LspNetworkSettings } from "./network.js";
import { WALLET_POLLING } from "./polling.js";
import { rpcCall } from "./rpc.js";
import { registrationThrough } from "./tenant.js";

export interface PersonEnv {
  net: LspNetworkSettings;
  lspRpcUrl: string;
  operatorToken: string;
  /** Sends test coins to a lock and returns once they are on the chain. */
  fund(lock: Script, amountShannons: bigint): Promise<void>;
  /** Where this wallet's state is kept. */
  dir: string;
  /** Protects the state file's copy of the library's own state. */
  password: string;
}

interface SavedPerson {
  name: string;
  key: Hex;
  tenantId: string;
  token?: string;
  channelId: Hex;
  backup: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function writePrivate(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export class Person {
  private saving: Promise<void> = Promise.resolve();
  private saveQueued = false;

  private constructor(
    readonly name: string,
    readonly key: Hex,
    readonly lock: Script,
    readonly lsp: fiberlsp,
    readonly storage: MemoryStorage,
    readonly tenantId: string,
    public token: string | undefined,
    readonly client: FiberLspClient,
    readonly channelId: Hex,
    private readonly env: PersonEnv,
  ) {}

  private static file(env: PersonEnv, name: string): string {
    return join(env.dir, `${name}.json`);
  }

  private static newLsp(env: PersonEnv, storage: MemoryStorage, onToken: (t: string) => void) {
    const lsp = new fiberlsp({
      storage,
      chain: chainProvider(env.net.funding.ckbRpcUrl, { cache: true }),
      onConfirm: () => true,
      ...WALLET_POLLING,
    });
    const registration = registrationThrough({ rpcUrl: env.lspRpcUrl, operatorToken: env.operatorToken, onRegistered: (r) => onToken(r.access_token) });
    return { lsp, registration };
  }

  /** Makes a wallet: new key (written down before any money moves), funded, registered, channel open. */
  static async create(env: PersonEnv, name: string, fundingCkb: bigint, readyTimeoutMs = 900_000): Promise<Person> {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const key = `0x${Buffer.from(keyBytes).toString("hex")}` as Hex;
    const lock = lockForKey(key);
    writePrivate(join(env.dir, `${name}.key`), `${key}\n`);
    await env.fund(lock, (fundingCkb + 200n) * CKB);
    let token: string | undefined;
    const storage = new MemoryStorage();
    const { lsp, registration } = Person.newLsp(env, storage, (t) => (token = t));
    const tenant = await lsp.setup({ fiberLsp: env.net.fiberLsp, registration });
    const client = lsp.createClient(tenant.tenantId);
    await client.openChannel({ wallet: privateKeyFundingWallet(env.net.funding, key, fundingCkb * CKB) });
    const end = Date.now() + readyTimeoutMs;
    let channelId: Hex | undefined;
    while (!channelId) {
      channelId = (await client.listChannels()).find((c) => c.ready && c.channelId)?.channelId ?? undefined;
      if (!channelId) {
        if (Date.now() > end) throw new Error(`${name}: the channel did not become ready in time`);
        await sleep(1000);
      }
    }
    const person = new Person(name, key, lock, lsp, storage, tenant.tenantId, token, client, channelId, env);
    person.watch();
    await person.save();
    return person;
  }

  static exists(env: PersonEnv, name: string): boolean {
    return existsSync(Person.file(env, name));
  }

  /** Brings a saved wallet back, with its own state, ready to carry on. */
  static async restore(env: PersonEnv, name: string): Promise<Person> {
    const saved = JSON.parse(readFileSync(Person.file(env, name), "utf8")) as SavedPerson;
    const storage = new MemoryStorage();
    await storage.importBackup(saved.backup, env.password);
    const { lsp } = Person.newLsp(env, storage, () => undefined);
    const client = lsp.createClient(saved.tenantId);
    const person = new Person(name, saved.key, lockForKey(saved.key), lsp, storage, saved.tenantId, saved.token, client, saved.channelId, env);
    person.lastWritten = person.content();
    person.watch();
    return person;
  }

  /** True once the library has stopped this wallet after an error it cannot get past. */
  paused(): boolean {
    return (this.client as unknown as { paused?: boolean }).paused === true;
  }

  /** How often a wallet nobody is using looks for something to sign. */
  static readonly IDLE_POLL_MS = 300_000;

  private wantFast = true;
  private slowNow = false;

  /** Fast while the wallet is being used, slow while it waits. An open socket still wakes it at once. */
  setPolling(fast: boolean): void {
    this.wantFast = fast;
    this.applyPolling();
  }

  /**
   * Sets the look interval from what the wallet wants and what can wake it. The network service takes a fixed number of open
   * sockets (100 seen), so a wallet without one has nothing to wake it and keeps the fast look. Call now and then.
   */
  applyPolling(): void {
    const inner = this.client as unknown as { options?: { pollIntervalMs?: number; webSocketPollIntervalMs?: number }; schedule?(delay: number): void; socket?: { connected?: boolean } };
    if (!inner.options) return;
    const slow = !this.wantFast && inner.socket?.connected === true;
    inner.options.pollIntervalMs = slow ? Person.IDLE_POLL_MS : WALLET_POLLING.pollIntervalMs;
    inner.options.webSocketPollIntervalMs = slow ? Person.IDLE_POLL_MS : WALLET_POLLING.webSocketPollIntervalMs;
    if (!slow && this.slowNow) inner.schedule?.(0);
    this.slowNow = slow;
  }

  /** Saves again whenever the library's state changes, so a crash loses at most a moment. */
  private watch(): void {
    this.saveOnEveryChange();
    const save = () => void this.save().catch((e) => console.error(`could not save ${this.name}:`, String(e)));
    // A library error pauses the wallet for good and says nothing; this says which wallet and why, and asks the library to carry on.
    let retry: ReturnType<typeof setTimeout> | undefined;
    let lastLine = "";
    let lastAt = 0;
    this.client.on("error" as never, ((e: Error & { code?: string }) => {
      const line = `wallet ${this.name}: ${e.code ?? "ERROR"} ${String(e.message).slice(0, 160)}`;
      if (line !== lastLine || Date.now() - lastAt > 60_000) console.error(line);
      lastLine = line;
      lastAt = Date.now();
      // A refusal of the wallet's own state stays as it is, so the wallet is closed: it would only hold one of the network
      // service's 100 live sockets that a working wallet could use. A failed request ("fetch failed" comes with no code) is
      // the network, not the wallet, and passes like any network error.
      if (!Person.passes(e)) {
        void this.client.cleanup().catch(() => undefined);
        return;
      }
      if (retry) return;
      retry = setTimeout(() => {
        retry = undefined;
        void this.client.listChannels().catch(() => undefined);
      }, 5000);
      retry.unref?.();
    }) as never);
    for (const event of ["channelChanged", "balanceChanged", "paymentChanged", "invoiceChanged"] as const) {
      this.client.on(event as never, save as never);
    }
  }

  /**
   * Writes the wallet to disk after every change the library makes to its own state, not only after a channel or payment
   * event. A signature uses up a one-time number (a nonce) that the network service remembers; a wallet brought back from
   * a copy older than that can never sign again. Changes that come while a copy is being written are caught by one more copy.
   */
  saveOnEveryChange(): void {
    const storage = this.storage as unknown as { commit: (...args: unknown[]) => Promise<unknown> };
    const commit = storage.commit.bind(storage);
    storage.commit = async (...args: unknown[]) => {
      const result = await commit(...args);
      this.saveSoon();
      return result;
    };
  }

  /** The least time between two copies of one wallet. A busy wallet changes many times a second, and each copy is its whole state. */
  static SAVE_GAP_MS = 1000;
  private lastSaveAt = 0;

  /** One copy that takes in every change so far, written at most SAVE_GAP_MS after the last one began. */
  saveSoon(): void {
    if (this.saveQueued) return;
    this.saveQueued = true;
    const wait = Math.max(0, this.lastSaveAt + Person.SAVE_GAP_MS - Date.now());
    setTimeout(() => {
      void this.saving
        .then(() => {
          this.saveQueued = false;
          this.lastSaveAt = Date.now();
          return this.save();
        })
        .catch((e) => console.error(`could not save ${this.name}:`, String(e)));
    }, wait).unref?.();
  }

  /** True for an error that says nothing about the wallet itself: the network, a request that did not get through, or one that got no answer. */
  static passes(e: { code?: string; name?: string }): boolean {
    return e.code === undefined || e.code === "NETWORK" || e.code === "UNKNOWN_OUTCOME" || e.name === "TypeError" || e.name === "TimeoutError";
  }

  /** Saves one copy at a time; the newest request always ends up written. */
  save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      // A wallet's library saves on every look at the network, even when only its save counter and clock moved. Such a copy
      // holds nothing new, so it is not written: an idle server then writes almost nothing, and any real change still is.
      const now = this.content();
      if (now === this.lastWritten) return;
      const body: SavedPerson = { name: this.name, key: this.key, tenantId: this.tenantId, token: this.token, channelId: this.channelId, backup: await this.storage.exportBackup(this.env.password) };
      writePrivate(Person.file(this.env, this.name), JSON.stringify(body));
      this.lastWritten = now;
    });
    return this.saving;
  }

  /** What was in the last copy written to disk, as `content` gives it. */
  private lastWritten: string | undefined;

  /**
   * The wallet's state as text, leaving out the two fields the library changes on every save (the record's counter and its
   * "updated at" time). Everything else, the signer's state with its one-time numbers included, is in it.
   */
  content(): string {
    const records = (this.storage as unknown as { records: Map<string, unknown> }).records;
    const parts: unknown[] = [this.token ?? null];
    for (const [key, value] of [...records].sort(([a], [b]) => a.localeCompare(b))) {
      const r = value as { schema?: unknown; revision?: unknown; info?: Record<string, unknown> } | null;
      parts.push(key, r && typeof r === "object" && r.info && typeof r.info === "object" ? { ...r, revision: 0, info: { ...r.info, updatedAt: 0 } } : r);
    }
    return JSON.stringify(parts, (_, v) => (typeof v === "bigint" ? `${v}n` : v));
  }

  /**
   * Hands this wallet over: exports its whole state under `password` for the new owner's browser. The caller then calls `forget`,
   * so no copy of the key stays on this machine.
   */
  async handover(password: string): Promise<{ key: Hex; tenantId: string; channelId: Hex; token: string | undefined; backup: string }> {
    return { key: this.key, tenantId: this.tenantId, channelId: this.channelId, token: this.token, backup: await this.storage.exportBackup(password) };
  }

  /** Closes this wallet here and removes every file that holds its key or state. */
  async forget(): Promise<void> {
    await this.saving.catch(() => undefined);
    await this.lsp.cleanup(this.tenantId).catch(() => undefined);
    for (const file of [Person.file(this.env, this.name), join(this.env.dir, `${this.name}.key`)]) {
      if (!existsSync(file)) continue;
      writeFileSync(file, "0".repeat(Math.max(64, statSync(file).size))); // overwritten before it is removed
      unlinkSync(file);
    }
  }

  /** Cancels a held invoice the way the engine does. */
  async cancelInvoice(paymentHash: Hex): Promise<void> {
    await rpcCall(this.env.lspRpcUrl, "cancel_invoice", { payment_hash: paymentHash }, this.token);
  }

  /** Closes the channel, waits for the money to be back on chain, then sends it all to `to`. */
  async closeAndSweep(to: Script, ckbRpcUrl: string, lockCellDep: FundingConfig["lockCellDep"], timeoutMs = 1_200_000): Promise<void> {
    await this.client.closeChannel(this.channelId);
    const end = Date.now() + timeoutMs;
    while (!(await this.client.listChannels()).find((c) => c.channelId === this.channelId)?.closed) {
      if (Date.now() > end) throw new Error(`${this.name}: the channel did not close in time`);
      await sleep(2000);
    }
    const client = new ccc.ClientPublicTestnet({ url: ckbRpcUrl, fallbacks: [] });
    const signer = new ccc.SignerCkbPrivateKey(client, this.key);
    const tx = ccc.Transaction.from({ outputs: [{ lock: { codeHash: to.code_hash, hashType: to.hash_type, args: to.args }, capacity: 100n * CKB }], outputsData: ["0x"] });
    await tx.completeInputsAll(signer);
    await tx.completeFeeChangeToOutput(signer, 0, 1000);
    tx.cellDeps = [ccc.CellDep.from({ outPoint: { txHash: lockCellDep.out_point.tx_hash, index: lockCellDep.out_point.index }, depType: "depGroup" })];
    await client.sendTransactionNoCache(await signer.signOnlyTransaction(tx));
    await this.lsp.cleanup(this.tenantId);
  }
}
