// Transport-independent authenticated bridge dispatcher (no sockets/HTTP server here).
import { BridgeAuthError } from './bridge-auth.mjs';
export class BridgeService {
  constructor({ auth, executor, resolveEnvelope }) { this.auth = auth; this.executor = executor; this.resolveEnvelope = resolveEnvelope; }
  async execute(sessionKey, signedRequest) {
    let verified;
    try { verified = this.auth.verifyRequest(sessionKey, signedRequest); }
    catch (e) { return { status: 401, ok: false, errorCode: e?.code ?? 'BRIDGE_AUTH_DENIED' }; }
    if (verified.method !== 'POST' || verified.path !== '/bridge/execute') return { status: 404, ok: false, errorCode: 'ROUTE_NOT_ALLOWED' };
    let body;
    try { body = JSON.parse(verified.body); if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('shape'); }
    catch { return { status: 400, ok: false, errorCode: 'INVALID_JSON_BODY' }; }
    let resolved;
    try { resolved = await this.resolveEnvelope(body.targetCode); }
    catch { return { status: 403, ok: false, errorCode: 'ENVELOPE_UNAVAILABLE' }; }
    if (!resolved || !resolved.envelope || typeof resolved.expectedSha256 !== 'string') return { status: 403, ok: false, errorCode: 'ENVELOPE_UNAVAILABLE' };
    try {
      const result = await this.executor.execute(body, resolved.envelope, resolved.expectedSha256);
      if (!result?.ok) return { status: 422, ok: false, errorCode: result?.errorCode ?? 'EXECUTION_REJECTED', diagnostics: result?.diagnostics ?? null };
      return { status: 200, ok: true, attestation: result.attestation, temporarySessionId: result.temporarySessionId };
    } catch (e) { return { status: 403, ok: false, errorCode: e?.code ?? 'REQUEST_REJECTED' }; }
  }
}
