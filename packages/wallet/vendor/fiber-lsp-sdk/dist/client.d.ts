import { FiberLspEvent } from './types.js';
import type { Hex } from './utils.js';
import type { FiberLspOptions, EventMap, ChannelInfo, PaymentInfo, ParsedInvoice, OpenChannelOptions, CreateInvoiceOptions, PayInvoiceOptions, KeysendOptions } from './types.js';
/** A tenant-scoped runtime that starts recovery in the background when created. */
export declare class FiberLspClient {
    readonly tenantId: string;
    private readonly options;
    private readonly onCleanup?;
    private listeners;
    private queue;
    private recovery;
    private restored;
    private stopped;
    private paused;
    private controller;
    private timer;
    private timerAt;
    private roundRunning;
    private wakePending;
    private progressing;
    private nextSigningPollAt;
    private signingUpdates;
    private socket;
    private socketToken;
    private cleanupPromise;
    private unlisten;
    private chain;
    private reconnectAt;
    private reconnectDelay;
    private keyGeneration;
    constructor(tenantId: string, options: FiberLspOptions, onCleanup?: ((completion: Promise<void>) => void) | undefined);
    private wait;
    private now;
    private assertActive;
    private guard;
    private emit;
    on<E extends FiberLspEvent>(event: E, listener: (value: EventMap[E]) => void): () => void;
    private report;
    private pauseForError;
    private clearTimer;
    private schedule;
    private load;
    private save;
    private action;
    private rpc;
    private confirm;
    private connect;
    private ensureRecovery;
    private run;
    private round;
    private opening;
    private records;
    private queryChannels;
    private invoiceChannelConflict;
    private updateChannels;
    private processSignatures;
    private processChannelSignature;
    private findUnknownKeysend;
    private bindKeysend;
    private authorizeKeysend;
    private finishUnissuedInvoice;
    private submitInvoice;
    private refreshPayment;
    private chainMedianTime;
    private advanceFunding;
    private resume;
    private sync;
    listChannels(): Promise<ChannelInfo[]>;
    /** Read locally saved payments and invoices, including payments awaiting a hash. */
    listPayments(): Promise<PaymentInfo[]>;
    getPayment({ paymentHash: payment, direction, }: {
        paymentHash: Hex;
        direction: 'incoming' | 'outgoing';
    }): Promise<PaymentInfo | null>;
    parseInvoice(invoice: string): ParsedInvoice;
    openChannel({ wallet, newChannel }: OpenChannelOptions): Promise<ChannelInfo>;
    private requestClose;
    closeChannel(channelId: Hex): Promise<ChannelInfo>;
    private paymentContext;
    private authorization;
    createInvoice(options: CreateInvoiceOptions): Promise<PaymentInfo & {
        paymentHash: Hex;
        invoice: string;
    }>;
    settleInvoice(options: {
        paymentHash: Hex;
        preimage: Hex;
    }): Promise<PaymentInfo>;
    revealedSecret(options: {
        paymentHash: Hex;
    }): Promise<Hex | null>;
    approveRefunds(options: {
        paymentHashes: Hex[];
    }): Promise<PaymentInfo[]>;
    approveRefund(options: {
        paymentHash: Hex;
    }): Promise<PaymentInfo>;
    payInvoice(options: PayInvoiceOptions): Promise<PaymentInfo>;
    keysend(options: KeysendOptions): Promise<PaymentInfo>;
    credentialsChanged(): void;
    cleanup(): Promise<void>;
}
//# sourceMappingURL=client.d.ts.map