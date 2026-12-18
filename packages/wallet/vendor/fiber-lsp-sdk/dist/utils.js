import { check } from './errors.js';
export function toHex(value) {
    check(typeof value === 'bigint' || Number.isSafeInteger(value), 'INVALID_ARGUMENT', 'Integer must be a bigint or safe integer');
    check(value >= 0, 'INVALID_ARGUMENT', 'Integer must be nonnegative');
    return `0x${value.toString(16)}`;
}
export function fromHex(value) {
    check(typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value), 'CORRUPT_DATA', 'Invalid hexadecimal integer');
    return BigInt(value);
}
// One string per byte value, so turning a wallet's whole saved state into text is one lookup per byte
// (it was an array of small strings joined at the end, most of a busy server's time when saving).
const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, '0'));
export function bytesToHex(value) {
    let out = '0x';
    for (let i = 0; i < value.length; i++)
        out += HEX[value[i]];
    return out;
}
export function hexToBytes(value) {
    const s = value.startsWith('0x') ? value.slice(2) : value;
    check(/^(?:[0-9a-fA-F]{2})*$/.test(s), 'CORRUPT_DATA', 'Invalid hexadecimal bytes');
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++)
        out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
    return out;
}
export function randomBytes(size = 32) {
    return crypto.getRandomValues(new Uint8Array(size));
}
export function hash(value) {
    check(typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value), 'INVALID_ARGUMENT', 'Expected a 32-byte 0x-prefixed hash');
}
export function tenantId(value) {
    check(/^[0-9a-f]{64}$/.test(value), 'INVALID_ARGUMENT', 'Invalid tenantId');
}
export function pubkey(value) {
    check(/^(02|03)[0-9a-f]{64}$/.test(value), 'INVALID_ARGUMENT', 'Expected a compressed public key without 0x');
}
export function canonical(value) {
    if (typeof value === 'bigint')
        return JSON.stringify(toHex(value));
    if (value === null || typeof value !== 'object')
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(canonical).join(',')}]`;
    return `{${Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
        .join(',')}}`;
}
export function json(value) {
    return JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? toHex(v) : v));
}
export function clone(value) {
    return structuredClone(value);
}
export class Mutex {
    tail = Promise.resolve();
    run(fn) {
        const next = this.tail.then(fn, fn);
        this.tail = next.catch(() => undefined);
        return next;
    }
}
//# sourceMappingURL=utils.js.map