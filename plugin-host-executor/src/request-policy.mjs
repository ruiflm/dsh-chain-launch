// Pure admission policy between router/bridge and Host execution. Does not execute anything.
import path from 'node:path';
export class RequestPolicyError extends Error { constructor(code) { super(`REQUEST_POLICY_DENIED ${code}`); this.name = 'ChainRequestPolicyError'; this.code = code; } }
const deny = (code) => { throw new RequestPolicyError(code); };
const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ALLOWED_KEYS = new Set(['code','targetCode','envelopeSha256','prompt','cwd','permissionMode','approvalPolicy','timeoutMs','idempotencyKey']);
export function normalizeWinPath(p) { return path.win32.resolve(p).replace(/[\\/]+$/, '').toLowerCase(); }
export function validateHostExecuteRequest(request, envelope, expectedEnvelopeSha256) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) deny('REQUEST_NOT_OBJECT');
  for (const key of Object.keys(request)) if (!ALLOWED_KEYS.has(key)) deny('UNKNOWN_FIELD');
  if (!envelope || envelope.schema_version !== 2 || envelope.status !== 'bound' || envelope.runtime?.kind !== 'dsh-host-bound') deny('ENVELOPE_NOT_HOST_BOUND');
  if (!HEX64.test(expectedEnvelopeSha256 ?? '')) deny('EXPECTED_ENVELOPE_SHA_REQUIRED');
  if (!HEX64.test(request.envelopeSha256 ?? '') || request.envelopeSha256.toLowerCase() !== expectedEnvelopeSha256) deny('ENVELOPE_SHA_MISMATCH');
  if (!SAFE_ID.test(request.code ?? '') || !SAFE_ID.test(request.targetCode ?? '')) deny('INVALID_IDENTIFIER');
  if (request.targetCode !== envelope.target_code) deny('TARGET_MISMATCH');
  if (typeof request.cwd !== 'string' || !path.win32.isAbsolute(request.cwd) || normalizeWinPath(request.cwd) !== normalizeWinPath(envelope.workspace?.cwd ?? envelope.workspace ?? '')) deny('WORKSPACE_MISMATCH');
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.includes('\0') || request.prompt.length > 16000) deny('INVALID_PROMPT');
  if (request.permissionMode !== 'read-only' || envelope.runtime?.permission_mode !== 'read-only') deny('PERMISSION_MUST_BE_READONLY');
  if (request.approvalPolicy !== 'ask' || envelope.runtime?.approval_policy !== 'ask') deny('APPROVAL_MUST_BE_ASK');
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1000 || request.timeoutMs > 900000) deny('TIMEOUT_OUT_OF_RANGE');
  if (!SAFE_ID.test(request.idempotencyKey ?? '')) deny('INVALID_IDEMPOTENCY_KEY');
  const model = envelope.model; const runtime = envelope.runtime;
  if (!model || typeof model.provider !== 'string' || !model.provider || typeof model.model !== 'string' || !model.model) deny('ENVELOPE_MODEL_REQUIRED');
  if (typeof runtime.agent_preset !== 'string' || !runtime.agent_preset) deny('ENVELOPE_PRESET_REQUIRED');
  if (!Array.isArray(runtime.allowed_tools) || runtime.allowed_tools.some((t) => !/^chain_(read_file|list_dir)$/.test(t))) deny('TOOLS_NOT_RESTRICTED');
  if (runtime.permission_mode !== 'read-only' || runtime.approval_policy !== 'ask') deny('RUNTIME_POLICY_MISMATCH');
  return Object.freeze({ code: request.code, targetCode: request.targetCode, envelopeSha256: expectedEnvelopeSha256, prompt: request.prompt, cwd: path.win32.resolve(request.cwd), permissionMode: 'read-only', approvalPolicy: 'ask', timeoutMs: request.timeoutMs, idempotencyKey: request.idempotencyKey, preset: runtime.agent_preset, provider: model.provider, model: model.model, allowedTools: Object.freeze([...runtime.allowed_tools]) });
}
