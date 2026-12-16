// Pure attestation validation core. It does not itself observe DSH; callers must supply real evidence.
import { createHash } from 'node:crypto';
export class AttestationError extends Error {
  constructor(code) { super(`ATTESTATION_DENIED ${code}`); this.name = 'ChainAttestationError'; this.code = code; }
}
const deny = (code) => { throw new AttestationError(code); };
const HEX64 = /^[0-9a-f]{64}$/;
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}
export function sha256Hex(value) { return createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex'); }
export function validateEvidence(input, policy) {
  const fail = (code) => deny(code);
  if (!input || typeof input !== 'object') fail('MISSING_EVIDENCE');
  if (!HEX64.test(input.envelopeSha256 ?? '')) fail('INVALID_ENVELOPE_HASH');
  if (!input.targetCode || typeof input.targetCode !== 'string') fail('MISSING_TARGET');
  if (!input.parentSessionId || !input.childId) fail('MISSING_SESSION');
  if (input.parentSessionId === input.childId) fail('NOT_FRESH_SESSION');
  if (input.freshSession !== true) fail('FRESH_SESSION_NOT_PROVEN');
  if (input.preset !== policy.preset) fail('PRESET_MISMATCH');
  if (input.observedModel?.provider !== policy.provider || input.observedModel?.model !== policy.model) fail('MODEL_MISMATCH');
  if (input.permissionPreset !== 'read-only' || input.sandboxMode !== 'read-only') fail('PERMISSION_NOT_READONLY');
  if (input.approvalPolicy !== 'ask') fail('APPROVAL_POLICY_MISMATCH');
  if (!Array.isArray(input.visibleTools)) fail('TOOLS_NOT_OBSERVED');
  const allowed = new Set(policy.allowedTools ?? []);
  if (input.visibleTools.some((t) => !allowed.has(t))) fail('TOOL_NOT_ALLOWED');
  if (!Array.isArray(input.toolCalls) || input.toolCalls.length !== 0) fail('UNEXPECTED_TOOL_CALL');
  if (!input.result || input.result.stopReason !== 'completed') fail('RESULT_NOT_COMPLETED');
  if (!input.disposed || input.liveAfterDispose !== false) fail('DISPOSAL_NOT_PROVEN');
  if (input.queuedAfterDispose !== 0) fail('QUEUE_NOT_EMPTY');
  if (input.cleanupComplete !== true) fail('CLEANUP_NOT_PROVEN');
  return { schema_version: 1, kind: 'dsh-host-bound', verified: true, envelopeSha256: input.envelopeSha256, targetCode: input.targetCode, parentSessionId: input.parentSessionId, childId: input.childId, preset: input.preset, provider: input.observedModel.provider, model: input.observedModel.model, permissionPreset: input.permissionPreset, sandboxMode: input.sandboxMode, approvalPolicy: input.approvalPolicy, visibleTools: [...input.visibleTools].sort(), toolCalls: 0, stopReason: 'completed', disposed: true, queuedAfterDispose: 0, output: input.result.output ?? null, evidenceHash: sha256Hex(input) };
}
