export class FiberLspError extends Error {
    code;
    constructor(code, message, options) {
        super(message, options);
        this.code = code;
        this.name = 'FiberLspError';
    }
}
export class RpcError extends FiberLspError {
    rpcCode;
    data;
    constructor(rpcCode, message, data) {
        super('RPC', message);
        this.rpcCode = rpcCode;
        this.data = data;
        this.name = 'RpcError';
    }
}
export function check(condition, code, message) {
    if (!condition)
        throw new FiberLspError(code, message);
}
export function asError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
//# sourceMappingURL=errors.js.map