export interface StorageEntry<T = unknown> {
    key: string;
    value: T;
}
export interface StorageChange {
    key: string;
    value?: unknown;
    /** When set, the old record must match. null means absent. */ expected?: unknown;
}
export interface RootKeyWrite {
    tenantId: string;
    key: Uint8Array;
}
export type LockListener = (tenantIds: readonly string[] | null) => void;
/** Implementations must make commit atomic and withLock exclusive across all users
 * of the same backend (processes/tabs included). Ordinary record keys and root keys
 * occupy separate namespaces. Do not emulate transactions with separate writes. */
export interface Storage {
    get<T>(key: string): Promise<T | null>;
    list<T>(prefix: string): Promise<StorageEntry<T>[]>;
    commit(changes: readonly StorageChange[], roots?: readonly RootKeyWrite[]): Promise<void>;
    getRootKey(tenantId: string): Promise<Uint8Array>;
    withLock<T>(name: string, action: () => Promise<T>): Promise<T>;
    onLock(listener: LockListener): () => void;
    readonly lockVersion: number;
    isLocked(tenantId?: string): boolean;
}
/** Ephemeral storage. Keys are copied on access and never returned by get/list. */
export declare class MemoryStorage implements Storage {
    private records;
    private roots;
    private locks;
    private listeners;
    private locked;
    lockVersion: number;
    get<T>(key: string): Promise<T | null>;
    list<T>(prefix: string): Promise<StorageEntry<T>[]>;
    commit(changes: readonly StorageChange[], roots?: readonly RootKeyWrite[]): Promise<void>;
    getRootKey(id: string): Promise<Uint8Array>;
    withLock<T>(name: string, action: () => Promise<T>): Promise<T>;
    onLock(listener: LockListener): () => void;
    isLocked(): boolean;
    lock(): void;
    unlock(): void;
    exportBackup(password: string): Promise<string>;
    importBackup(backup: string, password: string): Promise<void>;
}
export interface BrowserStorageOptions {
    name?: string;
    onUnlock: (request: {
        reason: 'create' | 'unlock';
    }) => string | Promise<string>;
}
/** IndexedDB + AES-256-GCM envelope encryption; Web Locks coordinate all tabs. */
export declare class BrowserStorage implements Storage {
    private readonly options;
    private dbPromise;
    private dataKey;
    private unlocking;
    private listeners;
    private channel;
    private readonly name;
    lockVersion: number;
    constructor(options: BrowserStorageOptions);
    private db;
    withLock<T>(name: string, action: () => Promise<T>): Promise<T>;
    private read;
    get<T>(key: string): Promise<T | null>;
    list<T>(prefix: string): Promise<StorageEntry<T>[]>;
    private ensureKey;
    commit(changes: readonly StorageChange[], roots?: readonly RootKeyWrite[]): Promise<void>;
    getRootKey(id: string): Promise<Uint8Array>;
    onLock(listener: LockListener): () => void;
    isLocked(): boolean;
    lock(broadcast?: boolean): void;
    unlock(): Promise<void>;
    changePassword({ oldPassword, newPassword, }: {
        oldPassword: string;
        newPassword: string;
    }): Promise<void>;
    exportBackup(password: string): Promise<string>;
    importBackup(backup: string, password: string): Promise<void>;
    close(): Promise<void>;
}
//# sourceMappingURL=storage.d.ts.map