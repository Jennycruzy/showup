import { RpcError } from './errors.js';
import type { RegisterLspTenantParams, RegisterLspTenantResult } from './types.js';
export declare class RpcTransport {
    readonly url: string;
    private readonly fetcher;
    private readonly timeout;
    private id;
    constructor(url: string, fetcher?: typeof fetch, timeout?: number);
    call<T>(method: string, params: unknown, token: string, signal?: AbortSignal): Promise<T>;
}
/** A single privileged registration request for controlled local debugging. */
export declare function debugRegisterTenant(options: {
    rpcUrl: string;
    token: string;
    params: RegisterLspTenantParams;
    fetch?: typeof fetch;
}): Promise<RegisterLspTenantResult>;
export declare function isInvoiceCreationRejected(error: unknown): error is RpcError;
export declare function isMissing(error: unknown, direction: 'incoming' | 'outgoing'): boolean;
//# sourceMappingURL=rpc.d.ts.map