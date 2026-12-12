import { FiberLspError, RpcError, check } from './errors.js';
import { json } from './utils.js';
export class RpcTransport {
    url;
    fetcher;
    timeout;
    id = 0;
    constructor(url, fetcher = globalThis.fetch, timeout = 30_000) {
        this.url = url;
        this.fetcher = fetcher;
        this.timeout = timeout;
        const u = new URL(url);
        check(['http:', 'https:'].includes(u.protocol), 'INVALID_ARGUMENT', 'RPC URL must use HTTP(S)');
        check(!u.username && !u.password, 'INVALID_ARGUMENT', 'RPC URL must not contain credentials');
    }
    /**
     * A node that is busy can answer "rejected" to a good token (its check of the token ran out of time).
     * A rejected call was not carried out, so it is asked again, a little later each time, up to six times in about six seconds, before the credential is called bad.
     */
    async call(method, params, token, signal) {
        for (let attempt = 0;; attempt++) {
            try {
                return await this.callOnce(method, params, token, signal);
            }
            catch (error) {
                const rejected = error instanceof FiberLspError && error.code === 'AUTH';
                if (!rejected || attempt >= 5 || signal?.aborted)
                    throw error;
                await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
            }
        }
    }
    async callOnce(method, params, token, signal) {
        check(typeof token === 'string' && token.trim().length > 0 && !/[\r\n]/.test(token), 'INVALID_ARGUMENT', 'Access token must not be empty');
        const id = ++this.id;
        const controller = new AbortController();
        const abort = () => controller.abort(signal?.reason);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted)
            abort();
        const timer = setTimeout(() => controller.abort(), this.timeout);
        try {
            const fetcher = this.fetcher;
            const response = await fetcher(this.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: json({ jsonrpc: '2.0', id, method, params: [params] }),
                signal: controller.signal,
                redirect: 'error',
            });
            if (response.status === 401 || response.status === 403)
                throw new FiberLspError('AUTH', 'Tenant credential was rejected');
            check(response.ok, 'NETWORK', `RPC HTTP status ${response.status}`);
            const body = (await response.json());
            check(body && body.jsonrpc === '2.0' && body.id === id && 'result' in body !== 'error' in body, 'NETWORK', 'Malformed JSON-RPC response');
            if (body.error?.code === -32999)
                throw new FiberLspError('AUTH', 'Tenant credential was rejected');
            if (body.error)
                throw new RpcError(body.error.code, String(body.error.message).replaceAll(token, '[REDACTED]'), body.error.data);
            return body.result;
        }
        catch (error) {
            if (error instanceof FiberLspError)
                throw error;
            throw new FiberLspError('NETWORK', controller.signal.aborted
                ? 'RPC request was interrupted; its outcome may be unknown'
                : 'RPC request failed', { cause: error });
        }
        finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }
}
/** A single privileged registration request for controlled local debugging. */
export async function debugRegisterTenant(options) {
    check(typeof options.token === 'string' && options.token.trim().length > 0, 'INVALID_ARGUMENT', 'Registration token must not be empty');
    return new RpcTransport(options.rpcUrl, options.fetch).call('lsp_register_tenant', options.params, options.token);
}
export function isInvoiceCreationRejected(error) {
    if (!(error instanceof RpcError))
        return false;
    if (error.rpcCode === -32602)
        return true;
    if (error.rpcCode !== -32000)
        return false;
    // Fiber also uses -32000 for errors after persisting the invoice. Match only
    // parameter and feature checks that run before the invoice can be written.
    return [
        /^Currency must be (?:Fibb|Fibt|Fibd) with the chain network$/,
        /^Description with length of \d+ is too long, max length is 639$/,
        /^final_expiry_delta must be (?:greater|less) than or equal to \d+$/,
        /^Node does not support trampoline routing, please enable trampoline routing feature$/,
        /^hosted tenant invoices do not support MPP$/,
    ].some((message) => message.test(error.message));
}
export function isMissing(error, direction) {
    if (!(error instanceof RpcError) || ![-32000, -32001, -32602].includes(error.rpcCode))
        return false;
    return direction === 'incoming'
        ? /^invoice not found$/i.test(error.message)
        : /^(?:invalid parameter:?\s*)?payment session not found(?:: (?:0x)?[0-9a-f]{64})?$/i.test(error.message);
}
//# sourceMappingURL=rpc.js.map