import init, { create_identity, execute, parse_invoice, payment_hash, transaction_hash, pack_script, close_template, verify_invoice_response, validate_public_key, clear_cache, } from './fiber_lsp_sdk_wasm.js';
import { FiberLspError } from '../errors.js';
import { json, fromHex } from '../utils.js';
const url = new URL('./fiber_lsp_sdk_wasm_bg.wasm', import.meta.url);
if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    await init({ module_or_path: await readFile(url) });
}
else {
    await init({ module_or_path: fetch(url) });
}
function wrap(action) {
    try {
        return action();
    }
    catch (cause) {
        throw new FiberLspError('VERIFICATION', String(cause), { cause });
    }
}
export async function createIdentity() {
    return JSON.parse(await create_identity());
}
export async function signerAction(root, state, command) {
    // Optional: a test can set globalThis.__signerCalls = [] to count the signer calls a step makes.
    globalThis.__signerCalls?.push(command.action);
    try {
        return JSON.parse(await execute(root, state.snapshot, state.session, json(command)));
    }
    catch (cause) {
        throw new FiberLspError('VERIFICATION', String(cause), { cause });
    }
}
export function parseInvoice(invoice) {
    const p = wrap(() => JSON.parse(parse_invoice(invoice)));
    const safe = (key) => {
        const n = fromHex(p[key]);
        if (n > BigInt(Number.MAX_SAFE_INTEGER))
            throw new FiberLspError('VERIFICATION', 'Invoice time exceeds safe integer range');
        return Number(n);
    };
    return {
        ...p,
        amount: p.amount === null ? null : fromHex(p.amount),
        timestamp: safe('timestamp'),
        expiresAt: safe('expiresAt'),
        expirySeconds: safe('expirySeconds'),
        finalTlcExpiryDelta: safe('finalTlcExpiryDelta'),
    };
}
export function paymentHash(preimage, algorithm) {
    return wrap(() => payment_hash(preimage, algorithm));
}
export function transactionHash(tx) {
    return wrap(() => transaction_hash(json(tx)));
}
export function packScript(script) {
    return wrap(() => pack_script(json(script)));
}
export function closeTemplate(args) {
    return wrap(() => JSON.parse(close_template(json(args))));
}
export function verifyInvoiceResponse(address, body) {
    wrap(() => verify_invoice_response(address, json(body)));
}
export function validatePublicKey(value) {
    wrap(() => validate_public_key(value));
}
//# sourceMappingURL=index.js.map/** Makes the signer forget the wallet state it keeps decoded in memory. Called when a wallet locks or closes. */
export function clearSignerCache() {
    clear_cache();
}
