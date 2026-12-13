/**
 * How often an open wallet looks for something to sign (a release, a refund) when it is not told. A wallet with an open socket is
 * told at once about most things; this is the safety net. Five seconds made a refund wait for the next look.
 */
export const WALLET_POLLING = { pollIntervalMs: 700, webSocketPollIntervalMs: 1000 } as const;
