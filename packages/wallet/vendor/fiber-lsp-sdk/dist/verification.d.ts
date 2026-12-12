import type { RecoverySummary, OpeningRecord, PaymentRecord } from './state.js';
import type { ChainProvider, FundingTerms, NetworkConfig, OpenResult, OutPoint, Transaction, ParsedInvoice, Script } from './types.js';
import type { Hex } from './utils.js';
export declare function rawTransaction(tx: Transaction): unknown;
export declare function sameRaw(a: Transaction, b: Transaction): boolean;
export declare function stateName(value: unknown): string;
export declare function latest(records: RecoverySummary[], remote: boolean): RecoverySummary | undefined;
export declare function settled(records: RecoverySummary[]): [bigint, bigint] | null;
export declare function versions(records: RecoverySummary[]): [Hex, Hex];
export declare function verifyInvoice(parsed: ParsedInvoice, network: NetworkConfig, asset: Script | undefined, now: number): asserts parsed is ParsedInvoice & {
    amount: bigint;
};
export declare function verifyFunding(chain: ChainProvider, proposal: OpenResult, terms: FundingTerms, network: NetworkConfig, approved: OutPoint[]): Promise<void>;
export declare function fundingConfirmed(chain: ChainProvider, opening: OpeningRecord, network: NetworkConfig, requireLive?: boolean): Promise<boolean>;
export declare function makeClose(opening: OpeningRecord, balances: [bigint, bigint], network: NetworkConfig): {
    fee: Hex;
    transaction: Transaction;
};
export declare function verifyCloseTransaction(actual: Transaction, expected: Transaction): void;
export declare function reconcilePayment(p: PaymentRecord, records: RecoverySummary[], rawChannel: Record<string, any>, opening: OpeningRecord): boolean;
export declare function rpcNetwork(network: NetworkConfig): Record<string, unknown>;
//# sourceMappingURL=verification.d.ts.map