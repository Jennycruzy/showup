export type ErrorCode = 'INVALID_ARGUMENT' | 'CORRUPT_DATA' | 'NOT_FOUND' | 'NOT_READY' | 'LOCKED' | 'CLOSED' | 'CLEANING_UP' | 'CONFLICT' | 'REJECTED' | 'NETWORK' | 'AUTH' | 'RPC' | 'VERIFICATION' | 'STORAGE' | 'UNKNOWN_OUTCOME' | 'INSUFFICIENT_BALANCE';
export declare class FiberLspError extends Error {
    readonly code: ErrorCode;
    constructor(code: ErrorCode, message: string, options?: ErrorOptions);
}
export declare class RpcError extends FiberLspError {
    readonly rpcCode: number;
    readonly data?: unknown | undefined;
    constructor(rpcCode: number, message: string, data?: unknown | undefined);
}
export declare function check(condition: unknown, code: ErrorCode, message: string): asserts condition;
export declare function asError(error: unknown): Error;
//# sourceMappingURL=errors.d.ts.map