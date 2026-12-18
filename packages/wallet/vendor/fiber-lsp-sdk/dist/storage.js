import { FiberLspError, check } from './errors.js';
import { Mutex, bytesToHex, hexToBytes, randomBytes, canonical, clone, tenantId } from './utils.js';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const ITERATIONS = 600_000;
const keyAad = 'fiber-lsp-sdk/storage-key/v1';
function buffer(bytes) {
    return Uint8Array.from(bytes).buffer;
}
async function aes(raw) {
    return crypto.subtle.importKey('raw', buffer(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encrypt(key, data, aad) {
    const iv = randomBytes(12);
    const result = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buffer(iv), additionalData: buffer(encoder.encode(aad)) }, key, buffer(data));
    return { iv: bytesToHex(iv), ciphertext: bytesToHex(new Uint8Array(result)) };
}
async function decrypt(key, data, aad) {
    check(data && typeof data.iv === 'string' && typeof data.ciphertext === 'string', 'CORRUPT_DATA', 'Invalid encrypted record');
    try {
        return new Uint8Array(await crypto.subtle.decrypt({
            name: 'AES-GCM',
            iv: buffer(hexToBytes(data.iv)),
            additionalData: buffer(encoder.encode(aad)),
        }, key, buffer(hexToBytes(data.ciphertext))));
    }
    catch (cause) {
        throw new FiberLspError('LOCKED', 'Incorrect password or damaged encrypted data', { cause });
    }
}
async function passwordKey(password, salt, iterations) {
    check(typeof password === 'string' && password.length > 0, 'INVALID_ARGUMENT', 'Password must not be empty');
    check(Number.isInteger(iterations) && iterations >= 100_000 && iterations <= 10_000_000, 'CORRUPT_DATA', 'Invalid password derivation parameters');
    const material = await crypto.subtle.importKey('raw', buffer(encoder.encode(password)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: buffer(salt), iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function wrap(raw, password) {
    const salt = randomBytes(32);
    return {
        format: 1,
        salt: bytesToHex(salt),
        iterations: ITERATIONS,
        wrapped: await encrypt(await passwordKey(password, salt, ITERATIONS), raw, keyAad),
    };
}
async function unwrap(meta, password) {
    check(meta?.format === 1, 'CORRUPT_DATA', 'Unsupported storage encryption format');
    const raw = await decrypt(await passwordKey(password, hexToBytes(meta.salt), meta.iterations), meta.wrapped, keyAad);
    check(raw.length === 32, 'CORRUPT_DATA', 'Invalid storage encryption key');
    return raw;
}
// Wrapping a backup key with the password takes 600,000 hash rounds (about 175 ms of CPU). A wallet that saves after
// every change would pay that each time, so one backup key per password is wrapped once and kept for this process.
// Each backup still gets its own random IV, and the file format is unchanged, so every backup reads back as before.
const backupKeys = new Map();
async function backupKey(password) {
    let k = backupKeys.get(password);
    if (!k) {
        k = (async () => {
            const raw = randomBytes();
            try {
                return { wrapped: await wrap(raw, password), aesKey: await aes(raw) };
            }
            finally {
                raw.fill(0);
            }
        })();
        backupKeys.set(password, k);
        k.catch(() => backupKeys.delete(password));
    }
    return k;
}
async function encodeBackup(records, roots, password) {
    const { wrapped, aesKey } = await backupKey(password);
    const result = {
        format: 'fiber-lsp-sdk-backup',
        version: 1,
        key: wrapped,
        payload: await encrypt(aesKey, encoder.encode(JSON.stringify({ records, roots }, (_, v) => typeof v === 'bigint' ? { $fiberBigint: v.toString() } : v)), 'fiber-lsp-sdk/backup/v1'),
    };
    return JSON.stringify(result);
}
async function decodeBackup(backup, password) {
    const b = JSON.parse(backup);
    check(b.format === 'fiber-lsp-sdk-backup' && b.version === 1, 'CORRUPT_DATA', 'Unsupported backup format');
    const raw = await unwrap(b.key, password);
    let clear;
    try {
        clear = await decrypt(await aes(raw), b.payload, 'fiber-lsp-sdk/backup/v1');
        const data = JSON.parse(decoder.decode(clear), (_, v) => v && typeof v === 'object' && '$fiberBigint' in v ? BigInt(String(v.$fiberBigint)) : v);
        check(Array.isArray(data.records) && Array.isArray(data.roots), 'CORRUPT_DATA', 'Invalid backup contents');
        check(new Set(data.records.map((r) => r.key)).size === data.records.length &&
            new Set(data.roots.map((r) => r.tenantId)).size === data.roots.length, 'CORRUPT_DATA', 'Duplicate backup records');
        for (const r of data.records)
            check(typeof r.key === 'string' && r.key.startsWith('tenant/'), 'CORRUPT_DATA', 'Invalid backup record key');
        return {
            records: data.records,
            roots: data.roots.map((r) => {
                tenantId(r.tenantId);
                const key = hexToBytes(r.key);
                check(key.length === 32, 'CORRUPT_DATA', 'Invalid root key in backup');
                return { tenantId: r.tenantId, key };
            }),
        };
    }
    finally {
        raw.fill(0);
        clear?.fill(0);
    }
}
function checkChanges(changes, current) {
    check(new Set(changes.map((c) => c.key)).size === changes.length, 'INVALID_ARGUMENT', 'Duplicate record in transaction');
    for (const c of changes) {
        check(typeof c.key === 'string' && c.key.length > 0, 'INVALID_ARGUMENT', 'Empty storage key');
        if ('expected' in c) {
            const now = current.get(c.key) ?? null;
            // A wallet's own record carries a counter that goes up on every save, and saves happen one at a time
            // under the wallet's lock. Comparing the counters is the same test as comparing the whole record,
            // without walking all of its history each time.
            const counted = now && c.expected && typeof now === 'object' && typeof c.expected === 'object' &&
                now.schema === 1 && c.expected.schema === 1 && Number.isSafeInteger(now.revision) && Number.isSafeInteger(c.expected.revision);
            if (counted)
                check(now.revision === c.expected.revision && now.info?.tenantId === c.expected.info?.tenantId, 'CONFLICT', `Record changed: ${c.key}`);
            else
                check(canonical(now) === canonical(c.expected), 'CONFLICT', `Record changed: ${c.key}`);
        }
    }
}
/** Ephemeral storage. Keys are copied on access and never returned by get/list. */
export class MemoryStorage {
    records = new Map();
    roots = new Map();
    locks = new Map();
    listeners = new Set();
    locked = false;
    lockVersion = 0;
    async get(key) {
        return clone((this.records.get(key) ?? null));
    }
    /** The stored record itself, not a copy. For checks that only read it. */
    peek(key) {
        return this.records.get(key) ?? null;
    }
    async list(prefix) {
        return [...this.records]
            .filter(([k]) => k.startsWith(prefix))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => ({ key, value: clone(value) }));
    }
    async commit(changes, roots = []) {
        checkChanges(changes, this.records);
        check(new Set(roots.map((r) => r.tenantId)).size === roots.length, 'INVALID_ARGUMENT', 'Duplicate root key in transaction');
        for (const r of roots) {
            tenantId(r.tenantId);
            check(r.key.length === 32, 'INVALID_ARGUMENT', 'Invalid root key');
            check(!this.roots.has(r.tenantId), 'CONFLICT', 'Root key already exists');
            check(!this.locked, 'LOCKED', 'Storage is locked');
        }
        const records = new Map(this.records), keys = new Map(this.roots);
        for (const c of changes) {
            if (c.value === undefined)
                records.delete(c.key);
            else
                records.set(c.key, clone(c.value));
        }
        for (const r of roots)
            keys.set(r.tenantId, r.key.slice());
        this.records = records;
        this.roots = keys;
    }
    async getRootKey(id) {
        check(!this.locked, 'LOCKED', 'Storage is locked');
        const key = this.roots.get(id);
        check(key, 'NOT_FOUND', 'Root key not found');
        return key.slice();
    }
    withLock(name, action) {
        let lock = this.locks.get(name);
        if (!lock) {
            lock = new Mutex();
            this.locks.set(name, lock);
        }
        return lock.run(action);
    }
    onLock(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    isLocked() {
        return this.locked;
    }
    lock() {
        this.locked = true;
        this.lockVersion++;
        for (const l of this.listeners)
            l(null);
    }
    unlock() {
        this.locked = false;
    }
    async exportBackup(password) {
        check(!this.locked, 'LOCKED', 'Storage is locked');
        return encodeBackup([...this.records].map(([key, value]) => ({ key, value: clone(value) })), [...this.roots].map(([id, key]) => ({ tenantId: id, key: bytesToHex(key) })), password);
    }
    async importBackup(backup, password) {
        const data = await decodeBackup(backup, password);
        try {
            await this.commit(data.records.map((r) => ({ ...r, expected: null })), data.roots);
        }
        finally {
            data.roots.forEach((r) => r.key.fill(0));
        }
    }
}
function request(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new FiberLspError('STORAGE', req.error?.message ?? 'IndexedDB request failed'));
    });
}
function done(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new FiberLspError('STORAGE', tx.error?.message ?? 'IndexedDB transaction aborted'));
        tx.onerror = () => { };
    });
}
/** IndexedDB + AES-256-GCM envelope encryption; Web Locks coordinate all tabs. */
export class BrowserStorage {
    options;
    dbPromise;
    dataKey;
    unlocking;
    listeners = new Set();
    channel;
    name;
    lockVersion = 0;
    constructor(options) {
        this.options = options;
        this.name = options.name ?? 'fiber-lsp-sdk';
    }
    async db() {
        if (!this.dbPromise) {
            check(typeof indexedDB !== 'undefined', 'STORAGE', 'IndexedDB is unavailable');
            this.dbPromise = new Promise((resolve, reject) => {
                const r = indexedDB.open(this.name, 1);
                r.onupgradeneeded = () => {
                    for (const s of ['records', 'roots', 'meta'])
                        r.result.createObjectStore(s);
                };
                r.onsuccess = () => {
                    r.result.onversionchange = () => r.result.close();
                    resolve(r.result);
                };
                r.onerror = () => reject(new FiberLspError('STORAGE', r.error?.message ?? 'Cannot open IndexedDB'));
                r.onblocked = () => reject(new FiberLspError('STORAGE', 'IndexedDB upgrade is blocked'));
            });
            if (typeof BroadcastChannel !== 'undefined') {
                this.channel = new BroadcastChannel(`fiber-lsp-sdk/${this.name}`);
                this.channel.onmessage = () => this.lock(false);
            }
        }
        return this.dbPromise;
    }
    async withLock(name, action) {
        check(typeof navigator !== 'undefined' && navigator.locks, 'STORAGE', 'BrowserStorage requires the Web Locks API (use HTTPS or localhost)');
        return navigator.locks.request(`fiber-lsp-sdk/${this.name}/${name}`, action);
    }
    async read(store, key) {
        const db = await this.db();
        const tx = db.transaction(store, 'readonly');
        const completion = done(tx);
        const value = await request(tx.objectStore(store).get(key));
        await completion;
        return (value ?? null);
    }
    async get(key) {
        return this.read('records', key);
    }
    async list(prefix) {
        const db = await this.db();
        const tx = db.transaction('records', 'readonly');
        const completion = done(tx);
        const s = tx.objectStore('records');
        const [keys, values] = await Promise.all([request(s.getAllKeys()), request(s.getAll())]);
        await completion;
        return keys.flatMap((k, i) => typeof k === 'string' && k.startsWith(prefix) ? [{ key: k, value: values[i] }] : []);
    }
    async ensureKey() {
        if (this.dataKey)
            return this.dataKey;
        if (!this.unlocking) {
            const generation = this.lockVersion;
            this.unlocking = this.withLock('encryption', async () => {
                const meta = await this.read('meta', 'encryption');
                const password = await this.options.onUnlock({ reason: meta ? 'unlock' : 'create' });
                const raw = meta ? await unwrap(meta, password) : randomBytes();
                try {
                    const key = await aes(raw);
                    check(this.lockVersion === generation, 'LOCKED', 'Storage was locked during unlock');
                    if (!meta) {
                        const wrapped = await wrap(raw, password);
                        check(this.lockVersion === generation, 'LOCKED', 'Storage was locked during unlock');
                        const db = await this.db();
                        const tx = db.transaction('meta', 'readwrite');
                        const completion = done(tx);
                        tx.objectStore('meta').add(wrapped, 'encryption');
                        await completion;
                    }
                    this.dataKey = key;
                    return key;
                }
                finally {
                    raw.fill(0);
                }
            }).finally(() => {
                this.unlocking = undefined;
            });
        }
        return this.unlocking;
    }
    async commit(changes, roots = []) {
        const generation = this.lockVersion;
        const encrypted = [];
        if (roots.length) {
            const key = await this.ensureKey();
            for (const r of roots) {
                tenantId(r.tenantId);
                check(r.key.length === 32, 'INVALID_ARGUMENT', 'Invalid root key');
                encrypted.push({
                    tenantId: r.tenantId,
                    cipher: await encrypt(key, r.key, `fiber-lsp-sdk/root/v1/${r.tenantId}`),
                });
            }
            check(this.lockVersion === generation, 'LOCKED', 'Storage was locked during key save');
        }
        const db = await this.db();
        const tx = db.transaction(['records', 'roots'], 'readwrite');
        const completion = done(tx);
        try {
            const s = tx.objectStore('records');
            const current = new Map();
            const values = await Promise.all(changes.map((c) => request(s.get(c.key))));
            changes.forEach((c, i) => current.set(c.key, values[i]));
            checkChanges(changes, current);
            for (const c of changes) {
                if (c.value === undefined)
                    s.delete(c.key);
                else
                    s.put(c.value, c.key);
            }
            for (const r of encrypted)
                tx.objectStore('roots').add(r.cipher, r.tenantId);
            await completion;
        }
        catch (error) {
            try {
                tx.abort();
            }
            catch { }
            await completion.catch(() => { });
            throw error;
        }
    }
    async getRootKey(id) {
        tenantId(id);
        const key = await this.ensureKey();
        const generation = this.lockVersion;
        const cipher = await this.read('roots', id);
        check(cipher, 'NOT_FOUND', 'Root key not found');
        const raw = await decrypt(key, cipher, `fiber-lsp-sdk/root/v1/${id}`);
        if (this.lockVersion !== generation) {
            raw.fill(0);
            throw new FiberLspError('LOCKED', 'Storage was locked during key access');
        }
        check(raw.length === 32, 'CORRUPT_DATA', 'Invalid root key');
        return raw;
    }
    onLock(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    isLocked() {
        return !this.dataKey;
    }
    lock(broadcast = true) {
        this.dataKey = undefined;
        this.lockVersion++;
        for (const l of this.listeners)
            l(null);
        if (broadcast)
            this.channel?.postMessage('lock');
    }
    async unlock() {
        await this.ensureKey();
    }
    async changePassword({ oldPassword, newPassword, }) {
        await this.withLock('encryption', async () => {
            const previous = await this.read('meta', 'encryption');
            check(previous, 'NOT_READY', 'Storage encryption has not been initialized');
            const raw = await unwrap(previous, oldPassword);
            try {
                const replacement = await wrap(raw, newPassword);
                const db = await this.db();
                const tx = db.transaction('meta', 'readwrite');
                const completion = done(tx);
                tx.objectStore('meta').put(replacement, 'encryption');
                await completion;
                this.lock();
            }
            finally {
                raw.fill(0);
            }
        });
    }
    async exportBackup(password) {
        const key = await this.ensureKey();
        const generation = this.lockVersion;
        const db = await this.db();
        const tx = db.transaction(['records', 'roots'], 'readonly');
        const completion = done(tx);
        const [recordKeys, values, ids, ciphers] = await Promise.all([
            request(tx.objectStore('records').getAllKeys()),
            request(tx.objectStore('records').getAll()),
            request(tx.objectStore('roots').getAllKeys()),
            request(tx.objectStore('roots').getAll()),
        ]);
        await completion;
        const records = recordKeys.map((k, i) => {
            check(typeof k === 'string', 'CORRUPT_DATA', 'Invalid record key');
            return { key: k, value: values[i] };
        });
        const roots = [];
        for (let i = 0; i < ids.length; i++) {
            const id = ids[i];
            check(typeof id === 'string', 'CORRUPT_DATA', 'Invalid root key ID');
            const raw = await decrypt(key, ciphers[i], `fiber-lsp-sdk/root/v1/${id}`);
            try {
                roots.push({ tenantId: id, key: bytesToHex(raw) });
            }
            finally {
                raw.fill(0);
            }
        }
        check(generation === this.lockVersion, 'LOCKED', 'Storage was locked during backup');
        return encodeBackup(records, roots, password);
    }
    async importBackup(backup, password) {
        const data = await decodeBackup(backup, password);
        try {
            await this.withLock('backup', () => this.commit(data.records.map((r) => ({ ...r, expected: null })), data.roots));
        }
        finally {
            data.roots.forEach((r) => r.key.fill(0));
        }
    }
    async close() {
        this.lock();
        this.channel?.close();
        if (this.dbPromise)
            (await this.dbPromise).close();
        this.dbPromise = undefined;
    }
}
//# sourceMappingURL=storage.js.map