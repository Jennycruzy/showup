import { ed25519 } from "@noble/curves/ed25519";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.replace(/^0x/, "").match(/../g) ?? [], (h) => parseInt(h, 16));

/** The text that is signed: the time, a dot, and the exact body that is sent. */
export const webhookText = (timestamp: string, body: string) => `showup-webhook-1.${timestamp}.${body}`;

export function signWebhook(timestamp: string, body: string, secretKeyHex: string): string {
  return hex(ed25519.sign(new TextEncoder().encode(webhookText(timestamp, body)), fromHex(secretKeyHex)));
}

/** For whoever receives a webhook: true when it was signed by our published key. */
export function verifyWebhook(timestamp: string, body: string, signatureHex: string, publicKeyHex: string): boolean {
  try {
    return ed25519.verify(fromHex(signatureHex), new TextEncoder().encode(webhookText(timestamp, body)), fromHex(publicKeyHex));
  } catch {
    return false;
  }
}
