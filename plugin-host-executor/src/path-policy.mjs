// Experimental, pure path-policy core for S2 small-batch work. Not a TOCTOU-safe reader by itself.
// Native handle-based containment is still required before production activation.
import fs from 'node:fs';
import path from 'node:path';
export class PathPolicyError extends Error {
  constructor(code) { super(`PATH_POLICY_DENIED ${code}`); this.name = 'ChainPathPolicyError'; this.code = code; }
}
export const MAX_INPUT = 1024;
export const DEFAULT_MAX_FILE = 64 * 1024;
export const SENSITIVE_SEGMENTS = new Set(['.git', '.deepseek-harness', '.dsh', '.ssh', '.gnupg', '.aws', 'registry', 'receipts', 'capability-envelopes', 'capability-drafts', 'ledger']);
export const DEFAULT_ALLOWED_EXTENSIONS = new Set(['.txt', '.md']);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const deny = (code) => { throw new PathPolicyError(code); };
export function validateRawPath(input) {
  if (typeof input !== 'string' || !input || input.length > MAX_INPUT || input.includes('\0')) deny('INVALID_PATH');
  if (input.startsWith('\\\\') || input.startsWith('//') || /^[\\/]{1,2}[?.][\\/]/.test(input)) deny('DEVICE_OR_UNC_PATH');
  if (/^[A-Za-z]:/.test(input) && !/^[A-Za-z]:[\\/]/.test(input)) deny('DRIVE_RELATIVE_PATH');
  let rest = /^[A-Za-z]:/.test(input) ? input.slice(2) : input;
  // Device prefixes of the form \\?\ or \\.\ after normalization are rejected as well.
  if (/^[\\/]{1,2}[?.][\\/]/.test(rest)) deny('DEVICE_OR_UNC_PATH');
  if (rest.includes(':')) deny('ADS_NOT_ALLOWED');
  for (const seg of rest.split(/[\\/]+/)) {
    if (!seg || seg === '.' || seg === '..') continue;
    if (/[. ]$/.test(seg)) deny('TRAILING_DOT_OR_SPACE');
    if (RESERVED.test(seg)) deny('RESERVED_DEVICE_NAME');
    if (/~\d+/.test(seg)) deny('SHORT_NAME_8_3');
  }
}
export function normalizeContained(root, candidate) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, candidate);
  const c = resolved.replace(/[\\/]+$/, '').toLowerCase();
  const r = base.replace(/[\\/]+$/, '').toLowerCase();
  if (c !== r && !c.startsWith(r + path.sep)) deny('OUTSIDE_ROOT');
  return resolved;
}
export function assertSensitiveAndType(root, physical, { isDirectory = false, allowedExtensions = DEFAULT_ALLOWED_EXTENSIONS } = {}) {
  const rel = path.relative(path.resolve(root), path.resolve(physical));
  if (!rel || rel === '') return;
  if (rel.startsWith('..') || path.isAbsolute(rel)) deny('OUTSIDE_ROOT');
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => SENSITIVE_SEGMENTS.has(p.toLowerCase()))) deny('SENSITIVE_PATH_DENIED');
  if (!isDirectory && !allowedExtensions.has(path.extname(physical).toLowerCase())) deny('CONTENT_TYPE_NOT_ALLOWED');
}
export function inspectExisting(root, input, options = {}) {
  validateRawPath(input);
  const lexical = normalizeContained(root, input);
  const canonicalRoot = fs.realpathSync.native(root);
  let stat, physical;
  try { physical = fs.realpathSync.native(lexical); stat = fs.statSync(physical); } catch (e) { deny(e?.code === 'ENOENT' ? 'NOT_FOUND' : 'UNREADABLE'); }
  const c = physical.replace(/[\\/]+$/, '').toLowerCase();
  const r = canonicalRoot.replace(/[\\/]+$/, '').toLowerCase();
  if (c !== r && !c.startsWith(r + path.sep)) deny('OUTSIDE_ROOT_LINK');
  assertSensitiveAndType(canonicalRoot, physical, { isDirectory: stat.isDirectory(), ...options });
  if (stat.isFile() && stat.size > (options.maxFileBytes ?? DEFAULT_MAX_FILE)) deny('FILE_TOO_LARGE');
  return { root: canonicalRoot, physical, stat };
}
