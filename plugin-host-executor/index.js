// S2 alpha Host executor plugin entry. Inert unless explicitly enabled with controlled config.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { HostExecutor } from './src/host-executor.mjs';
import { BridgeAuthenticator } from './src/bridge-auth.mjs';
import { BridgeService } from './src/bridge-service.mjs';
import { startLoopbackBridge } from './src/bridge-http.mjs';
export const name = 'chain-launch-host-executor';
export const inject = ['agents', 'agentPresets', 'tools', 'sessionController'];
export function secureControlFileAcl(file) {
  if (process.platform !== 'win32') return;
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  if (!user) throw Object.assign(new Error('CURRENT_USER_UNKNOWN'), { code: 'CURRENT_USER_UNKNOWN' });
  execFileSync('icacls.exe', [file, '/inheritance:r', '/grant:r', `${user}:F`], { stdio: 'ignore', windowsHide: true });
}
export async function createHostExecutorRuntime(ctx, config = {}) {
  if (config.enabled !== true) return { enabled: false };
  if (typeof config.controlFile !== 'string' || !config.controlFile || typeof config.envelopesDir !== 'string' || !config.envelopesDir) throw Object.assign(new Error('CONTROL_AND_ENVELOPES_REQUIRED'), { code: 'CONTROL_AND_ENVELOPES_REQUIRED' });
  const executor = new HostExecutor(ctx, { preset: config.preset ?? 'standard', provider: config.provider ?? 'deepseek-account', model: config.model ?? 'deepseek-flash', timeoutMs: config.timeoutMs ?? 60000 });
  const auth = new BridgeAuthenticator();
  const resolveEnvelope = async (targetCode) => {
    if (typeof targetCode !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(targetCode)) return null;
    try {
      const raw = fs.readFileSync(path.join(config.envelopesDir, `${targetCode}.json`));
      const envelope = JSON.parse(raw.toString('utf8'));
      return { envelope, expectedSha256: createHash('sha256').update(raw).digest('hex') };
    } catch { return null; }
  };
  const service = new BridgeService({ auth, executor, resolveEnvelope });
  const server = await startLoopbackBridge({ service, auth, maxBodyBytes: config.maxBodyBytes ?? 131072 });
  const pairing = auth.issuePairing({ ttlMs: config.pairingTtlMs ?? 600000 });
  try {
    fs.mkdirSync(path.dirname(config.controlFile), { recursive: true });
    fs.writeFileSync(config.controlFile, JSON.stringify({ schema: 1, origin: server.origin, pairing, createdAt: new Date().toISOString() }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { secureControlFileAcl(config.controlFile); } catch (e) { throw Object.assign(new Error('CONTROL_FILE_ACL_FAILED'), { code: 'CONTROL_FILE_ACL_FAILED', cause: e }); }
  } catch (e) {
    await server.close();
    try { fs.unlinkSync(config.controlFile); } catch {}
    if (e?.code === 'CONTROL_FILE_ACL_FAILED') throw e;
    throw Object.assign(new Error('CONTROL_FILE_CREATE_FAILED'), { code: 'CONTROL_FILE_CREATE_FAILED', cause: e });
  }
  return { enabled: true, origin: server.origin, close: async () => { await server.close(); try { fs.unlinkSync(config.controlFile); } catch {} } };
}
export function apply(ctx, config = {}) {
  if (config?.enabled !== true) return { status: 'disabled', registered: 0 };
  // Follow the same synchronous Cordis effect-factory pattern as the existing dashboard routes.
  ctx.inject(['agents', 'agentPresets', 'tools', 'sessionController'], (scoped) => {
    scoped.effect(() => {
      let runtime = null; let closed = false;
      createHostExecutorRuntime(scoped, config).then((r) => {
        if (closed) { try { r?.close?.(); } catch {} } else { runtime = r; }
      }).catch(() => {});
      return () => { closed = true; if (runtime) { try { runtime.close(); } catch {} runtime = null; } };
    }, 'chain-launch-host-executor: loopback bridge lifecycle');
  });
  return { status: 'starting', registered: 0 };
}
