// Minimal loopback-only authenticated HTTP adapter around BridgeService. No production plugin loading here.
import http from 'node:http';
export async function startLoopbackBridge({ service, auth = null, maxBodyBytes = 131072, host = '127.0.0.1' }) {
  if (host !== '127.0.0.1') throw new Error('LOOPBACK_ONLY');
  const server = http.createServer(async (req, res) => {
    const send = (status, obj) => { const body = JSON.stringify(obj); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) }); res.end(body); };
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > maxBodyBytes) return send(413, { ok: false, errorCode: 'BODY_TOO_LARGE' }); chunks.push(chunk); }
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'POST' && req.url === '/bridge/pair') {
        if (!auth || typeof auth.verifyPairing !== 'function') return send(404, { ok: false, errorCode: 'PAIRING_UNAVAILABLE' });
        try { const parsed = JSON.parse(body); const paired = auth.verifyPairing(parsed?.code); return send(200, { ok: true, label: paired.label, sessionKey: paired.sessionKey }); }
        catch { return send(401, { ok: false, errorCode: 'PAIRING_DENIED' }); }
      }
      const timestamp = Number(req.headers['x-chain-timestamp']); const nonce = req.headers['x-chain-nonce']; const mac = req.headers['x-chain-mac']; const key = req.headers['x-chain-session-key'];
      if (!Number.isFinite(timestamp) || typeof nonce !== 'string' || typeof mac !== 'string' || typeof key !== 'string') return send(401, { ok: false, errorCode: 'BRIDGE_AUTH_HEADERS_REQUIRED' });
      const out = await service.execute(key, { method: req.method, path: req.url, body, timestamp, nonce, mac });
      return send(out.status ?? 500, out);
    } catch { return send(500, { ok: false, errorCode: 'BRIDGE_INTERNAL_FAILURE' }); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
  const address = server.address();
  return { host, port: address.port, origin: `http://${host}:${address.port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}
