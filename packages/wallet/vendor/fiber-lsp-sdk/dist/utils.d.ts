export type Hex = `0x${string}`;
export declare function toHex(value: bigint | number): Hex;
export declare function fromHex(value: unknown): bigint;
export declare function bytesToHex(value: Uint8Array): Hex;
export declare function hexToBytes(value: string): Uint8Array;
export declare function randomBytes(size?: number): Uint8Array;
export declare function hash(value: string): asserts value is Hex;
export declare function tenantId(value: string): void;
export declare function pubkey(value: string): void;
export declare function canonical(value: unknown): string;
export declare function json(value: unknown): string;
export declare function clone<T>(value: T): T;
export declare class Mutex {
    private tail;
    run<T>(fn: () => Promise<T>): Promise<T>;
}
//# sourceMappingURL=utils.d.ts.map