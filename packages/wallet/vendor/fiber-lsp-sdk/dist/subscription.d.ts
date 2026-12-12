import type { WebSocketFactory, WebSocketLike } from './types.js';
import type { Hex } from './utils.js';
export interface ChannelSigningUpdate {
    channel_id: Hex;
    status: Record<string, unknown>;
}
export declare function defaultWebSocket(url: string, token: string, factory?: WebSocketFactory): Promise<WebSocketLike>;
export declare class SigningSubscription {
    private readonly wake;
    private readonly disconnected;
    private socket;
    private closed;
    private subscriptions;
    private id;
    private token;
    private pending;
    private rejectOpen;
    constructor(wake: (update: ChannelSigningUpdate) => void, disconnected: (error: Error) => void);
    get connected(): boolean;
    connect(url: string, token: string, factory?: WebSocketFactory, timeout?: number): Promise<void>;
    call<T>(method: string, params: unknown, timeout?: number, signal?: AbortSignal): Promise<T>;
    private request;
    private message;
    private fail;
    close(error?: Error): void;
}
//# sourceMappingURL=subscription.d.ts.map