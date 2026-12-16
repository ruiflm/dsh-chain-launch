// Loopback bridge authentication primitive. No network/socket code here; secrets never logged.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
export class BridgeAuthError extends Error {
  constructor(code) { super(`BRIDGE_AUTH_DENIED ${code}`); this.name = 'BridgeAuthError'; this.code = code; }
}
const deny = (code) => { throw new BridgeAuthError(code); };
const hmac = (key, data) => createHmac('sha256', key).update(data).digest('base64url');
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
export class BridgeAuthenticator {
  constructor({ secret = randomBytes(32).toString('base64url'), now = () => Date.now(), requestWindowMs = 30_000, maxFutureSkewMs = 5_000 } = {}) {
    this.secret = secret; this.now = now; this.requestWindowMs = requestWindowMs; this.maxFutureSkewMs = maxFutureSkewMs; this.pairings = new Map(); this.nonces = new Map();
  }
  issuePairing({ ttlMs = 10 * 60_000, label = 'loopback' } = {}) {
    const expiresAt = this.now() + ttlMs, nonce = randomBytes(18).toString('base64url');
    const mac = hmac(this.secret, `pairing-v1|${label}|${expiresAt}|${nonce}`);
    this.pairings.set(nonce, { expiresAt, label, used: false });
    return `pair-v1.${label}.${expiresAt}.${nonce}.${mac}`;
  }
  verifyPairing(code) {
    if (typeof code !== 'string') deny('PAIRING_MALFORMED');
    const [v, label, exp, nonce, mac] = code.split('.'); const expiresAt = Number(exp);
    const rec = this.pairings.get(nonce);
    if (v !== 'pair-v1' || !label || !nonce || !mac || !Number.isFinite(expiresAt) || !rec || rec.label !== label || rec.expiresAt !== expiresAt) deny('PAIRING_UNKNOWN');
    if (!safeEqual(hmac(this.secret, `pairing-v1|${label}|${expiresAt}|${nonce}`), mac)) deny('PAIRING_BAD_MAC');
    if (rec.used) deny('PAIRING_REPLAYED');
    if (this.now() > rec.expiresAt) deny('PAIRING_EXPIRED');
    rec.used = true; return { label: rec.label, sessionKey: hmac(this.secret, `session-v1|${nonce}`) };
  }
  signRequest(sessionKey, { method, path, body = '', timestamp = this.now(), nonce = randomBytes(18).toString('base64url') }) {
    const bodyHash = hmac(sessionKey, `body|${body}`);
    const mac = hmac(sessionKey, `request-v1|${method}|${path}|${timestamp}|${nonce}|${bodyHash}`);
    return { method, path, body, timestamp, nonce, mac };
  }
  verifyRequest(sessionKey, req) {
    if (!req || typeof req !== 'object') deny('REQUEST_MALFORMED');
    const { method, path, body = '', timestamp, nonce, mac } = req;
    if (typeof method !== 'string' || typeof path !== 'string' || typeof nonce !== 'string' || !nonce || !Number.isFinite(timestamp) || typeof mac !== 'string') deny('REQUEST_MALFORMED');
    if (this.now() - timestamp > this.requestWindowMs) deny('REQUEST_STALE'); if (timestamp - this.now() > this.maxFutureSkewMs) deny('REQUEST_FROM_FUTURE');
    const expected = hmac(sessionKey, `request-v1|${method}|${path}|${timestamp}|${nonce}|${hmac(sessionKey, `body|${body}`)}`);
    if (!safeEqual(expected, mac)) deny('REQUEST_BAD_MAC');
    for (const [k, exp] of this.nonces) if (exp <= this.now()) this.nonces.delete(k);
    if (this.nonces.has(nonce)) deny('REQUEST_REPLAYED'); this.nonces.set(nonce, this.now() + this.requestWindowMs + this.maxFutureSkewMs);
    return { method, path, body };
  }
}
