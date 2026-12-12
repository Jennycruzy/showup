import type { ParsedInvoice, Transaction, HashAlgorithm, Script } from '../types.js';
export interface SignerState {
    snapshot: string;
    session: string;
}
export interface SignerResult<T> extends SignerState {
    value: T;
}
export declare function createIdentity(): Promise<SignerResult<{
    root: string;
    tenantId: string;
    publicKey: string;
}>>;
export declare function signerAction<T>(root: Uint8Array, state: SignerState, command: Record<string, unknown>): Promise<SignerResult<T>>;
export declare function parseInvoice(invoice: string): ParsedInvoice;
export declare function paymentHash(preimage: Uint8Array, algorithm: HashAlgorithm): `0x${string}`;
export declare function transactionHash(tx: Transaction): `0x${string}`;
export declare function packScript(script: Script): `0x${string}`;
export declare function closeTemplate(args: Record<string, unknown>): {
    fee: `0x${string}`;
    transaction: Transaction;
};
export declare function verifyInvoiceResponse(address: string, body: unknown): void;
export declare function validatePublicKey(value: string): void;
//# sourceMappingURL=index.d.ts.map