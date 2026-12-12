import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ccc } from "@ckb-ccc/core";

export interface DepositSecret {
  /** 0x plus 64 hex: the secret that pays a no-show deposit to the host. Never logged, never shown. */
  secret: string;
  /** The public payment hash the host's invoice is made for. */
  hash: string;
}

/** Makes a new secret and its payment hash (blake2b-256 with the CKB personalisation, the library's default). */
export function newSecret(random: (n: number) => Uint8Array = randomBytes): DepositSecret {
  const secret = ccc.hexFrom(random(32));
  return { secret, hash: hashOfSecret(secret) };
}

export function hashOfSecret(secret: string): string {
  return ccc.hashCkb(ccc.bytesFrom(secret));
}

function keyBytes(keyHex: string): Buffer {
  const key = Buffer.from(keyHex.replace(/^0x/, ""), "hex");
  if (key.length !== 32) throw new Error("the engine secret key must be 32 bytes");
  return key;
}

/** Encrypts a secret for the database. The payment hash is bound in, so a secret cannot be moved to another row. */
export function sealSecret(secret: string, hash: string, keyHex: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(keyHex), iv);
  cipher.setAAD(Buffer.from(hash));
  const body = Buffer.concat([cipher.update(Buffer.from(secret.replace(/^0x/, ""), "hex")), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function openSecret(sealed: string, hash: string, keyHex: string): string {
  const raw = Buffer.from(sealed, "base64");
  if (raw.length !== 12 + 16 + 32) throw new Error("the stored secret is damaged");
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(keyHex), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(hash));
  decipher.setAuthTag(raw.subarray(12, 28));
  const secret = `0x${Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("hex")}`;
  if (hashOfSecret(secret) !== hash) throw new Error("the stored secret does not match its payment hash");
  return secret;
}
