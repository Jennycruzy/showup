import { FiberLspClient } from './client.js';
import type { TenantRecord } from './state.js';
import type { FiberLspOptions, FiberLspConfig, SetupConfig, BeginRegistrationConfig, RegisterLspTenantParams, RegisterLspTenantResult, TenantInfo } from './types.js';
export declare function validateConfig(config: FiberLspConfig): void;
export declare function validateRecord(r: TenantRecord | null, id: string): asserts r is TenantRecord;
/** Registry and lifecycle manager for tenant clients. */
export declare class fiberlsp {
    private clients;
    private cleaning;
    readonly options: FiberLspOptions;
    constructor(options: FiberLspOptions);
    private now;
    listTenants(): Promise<TenantInfo[]>;
    private save;
    beginRegistration(config: BeginRegistrationConfig): Promise<{
        tenantId: string;
        params: RegisterLspTenantParams;
    }>;
    finishRegistration(id: string, result: RegisterLspTenantResult): Promise<TenantInfo>;
    setup(config: SetupConfig): Promise<TenantInfo>;
    /** Change only the optional WebSocket transport, retaining the tenant identity and credential. */
    setWebSocketUrl(id: string, wsUrl?: string): Promise<TenantInfo>;
    /** Return the cached client, or create one and start its background recovery. */
    createClient(id: string): FiberLspClient;
    cleanup(id: string): Promise<void>;
}
//# sourceMappingURL=manager.d.ts.map