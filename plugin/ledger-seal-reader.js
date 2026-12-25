/**
 * G1 lab candidate: read-only segmented ledger reader for Chain Launch seal chains.
 * No writes. Used by dashboard-core only after an index exists; without index/segments
 * it preserves the legacy single-file behavior (including the 8 MiB legacy limit).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const LEDGER_SEAL_SCHEMA = 'chain-launch.ledger-seal/v1';
export const LEDGER_RECORDS_SCHEMA = 'chain-launch.ledger-seal-records/v1';
export const ZERO_HASH = '0'.repeat(64);
export const MAX_LEGACY_LEDGER_BYTES = 8 * 1024 * 1024;
export const ACTIVE_WARN_BYTES = 8 * 1024 * 1024;
export const DEFAULT_SEAL_PAGE_SIZE = 20;
const REQUIRED_ARTIFACTS = ['SHA256SUMS.txt', 'records.json', 'segment.md', 'segment.raw'];
const DATA_ROW_RE = /^\|\s*C-/;
const CONCISE_LIMIT_CHARS = 160;

class LedgerSealReadError extends Error {
  constructor(code, message, detail = null) { super(`${code}: ${message}`); this.code = code; this.message = message; this.detail = detail; }
  asDict() { return { code: this.code, message: this.message, ...(this.detail ? { detail: this.detail } : {}) }; }
}
function sha256(data) { return createHash('sha256').update(data).digest('hex'); }
function isoNow(ms) { return new Date(ms).toISOString(); }
function sharePercent(part, whole) { return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0; }
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
function chainHashOf(core, prevChainHash) {
  return sha256(Buffer.from(`${LEDGER_SEAL_SCHEMA}\n${prevChainHash}\n${canonical(core)}\n`, 'utf8'));
}
function isRegularNoSymlink(p) { try { const st = fs.lstatSync(p); return st.isFile() && !st.isSymbolicLink(); } catch { return false; } }
function isDirNoSymlink(p) { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } }
function readFileOrThrow(p, label) { try { return fs.readFileSync(p); } catch (e) { throw new LedgerSealReadError('FILE_MISSING', `cannot read ${label}: ${p}`, { path: label }); } }

function unavailableLedger() {
  return {
    available: false, total_rows: 0, updated_at: null,
    context_audit: { available: false, assessment: { level: 'notice', headline: '台账暂不可读，未做上下文堆积检查。', details: [] } },
  };
}

function createAccumulator() {
  return {
    total: 0, triggers: 0, receiptRows: 0, malformedRows: 0,
    counts: { waiting: 0, returned: 0, closed: 0, escalated: 0, other: 0 },
    driverCounts: { router: 0, scheduler: 0, ledger_manual: 0, other: 0 },
    levelRows: { L1: 0, L2: 0, L3: 0 }, levelBytes: { L1: 0, L2: 0, L3: 0 },
    noteBytesTotal: 0, noteCharsTotal: 0, maxNoteChars: 0, noteFrequency: new Map(),
  };
}

function consumeLine(acc, line) {
  if (!DATA_ROW_RE.test(line)) return;
  acc.total += 1;
  const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
  if (cells.length !== 8) { acc.malformedRows += 1; return; }
  const state = cells[4] || '';
  const doc = cells[2] || '';
  const note = cells[5] || '';
  if (doc.startsWith('TRIGGER ')) acc.triggers += 1;
  if (doc.startsWith('RECEIPT ')) acc.receiptRows += 1;
  if (state.startsWith('已回流')) acc.counts.returned += 1;
  else if (state.startsWith('已闭环')) acc.counts.closed += 1;
  else if (state.startsWith('已升级')) acc.counts.escalated += 1;
  else if (state === '待回流') acc.counts.waiting += 1;
  else acc.counts.other += 1;
  const rawDriver = cells[7] || '';
  const driver = rawDriver === 'router' ? 'router' : rawDriver === 'scheduler' ? 'scheduler' : rawDriver === '-' ? 'ledger_manual' : 'other';
  acc.driverCounts[driver] += 1;
  const bytes = Buffer.byteLength(note, 'utf8');
  const chars = note.length;
  acc.noteBytesTotal += bytes;
  acc.noteCharsTotal += chars;
  if (chars > acc.maxNoteChars) acc.maxNoteChars = chars;
  if (!note) return;
  acc.noteFrequency.set(note, (acc.noteFrequency.get(note) || 0) + 1);
  let level;
  if (chars > CONCISE_LIMIT_CHARS) level = 'L3';
  else if (driver === 'router' || driver === 'scheduler') level = 'L2';
  else level = 'L1';
  acc.levelRows[level] += 1;
  acc.levelBytes[level] += bytes;
}

function consumeText(acc, text) {
  for (const line of text.split(/\r?\n/)) consumeLine(acc, line);
}

function finalizeResult(acc, ledgerBytes, updatedAt, extras = {}) {
  const noteFrequency = acc.noteFrequency;
  let duplicateNoteRows = 0;
  for (const count of noteFrequency.values()) if (count > 1) duplicateNoteRows += count - 1;
  const l0Bytes = Math.max(0, ledgerBytes - acc.noteBytesTotal);
  const nonessentialBytes = acc.levelBytes.L2 + acc.levelBytes.L3;
  const nonessentialRows = acc.levelRows.L2 + acc.levelRows.L3;
  const share = (bytes) => sharePercent(bytes, ledgerBytes);
  const details = [`台账 ${acc.total} 行、${ledgerBytes} B；备注列 ${acc.noteBytesTotal} B，占 ${share(acc.noteBytesTotal)}%。`];
  if (acc.levelRows.L2 > 0) details.push(`L2 自动过程回声 ${acc.levelRows.L2} 行、${acc.levelBytes.L2} B（${share(acc.levelBytes.L2)}%）：router/scheduler 写入的任务/结果短片段，会随派发追加，不应默认跨会话注入。`);
  if (acc.levelRows.L3 > 0) details.push(`L3 超长备注 ${acc.levelRows.L3} 行、${acc.levelBytes.L3} B（${share(acc.levelBytes.L3)}%）：超过 ${CONCISE_LIMIT_CHARS} 字的备注，倾向过程说明或长证据；默认只留引用，是否提炼为 L1 需人工核验。`);
  if (duplicateNoteRows > 0) details.push(`检测到 ${duplicateNoteRows} 行重复备注；重复状态/回声不应继续扩散到后续上下文。`);
  if (acc.malformedRows > 0) details.push(`有 ${acc.malformedRows} 行非 8 列历史/异常记录未纳入分级，仅提示不改写。`);
  details.push(`口径：按驱动与备注长度机械分级（非语义判断）；≤${CONCISE_LIMIT_CHARS} 字非自动备注仅列为 L1 候选，仍需人工确认是否为真正决策/判据。`);
  for (const text of extras.warnings || []) details.push(text);
  let assessment;
  if (acc.total === 0) assessment = { level: 'ok', headline: '台账暂无记录，未发现上下文堆积。', details };
  else if (acc.levelRows.L3 > 0) assessment = { level: 'warning', headline: `存在非必要上下文堆积风险：超长备注 ${acc.levelRows.L3} 行，自动过程回声 ${acc.levelRows.L2} 行，合计占台账 ${share(nonessentialBytes)}%。`, details };
  else if (acc.levelRows.L2 > 0) assessment = { level: 'notice', headline: `存在自动过程回声 ${acc.levelRows.L2} 行（${share(acc.levelBytes.L2)}%），建议按 L2 按需携带、不默认注入。`, details };
  else assessment = { level: 'ok', headline: '未发现明显的非必要上下文堆积。', details };
  if (extras.activeOver8mb && assessment.level === 'ok') {
    assessment.level = 'notice';
    assessment.headline = '活跃段超过 8 MiB，建议尽快封存；已按分段/流式读取，未拒绝。';
  }
  return {
    available: true, total_rows: acc.total, trigger_rows: acc.triggers, receipt_rows: acc.receiptRows,
    by_category: acc.counts, updated_at: updatedAt,
    ...extras.ledgerExtra,
    context_audit: {
      available: true, bytes: ledgerBytes, data_rows: acc.total,
      note_bytes: acc.noteBytesTotal, note_share_percent: share(acc.noteBytesTotal),
      avg_note_chars: acc.total ? Math.round((acc.noteCharsTotal / acc.total) * 10) / 10 : 0,
      max_note_chars: acc.maxNoteChars, duplicate_note_rows: duplicateNoteRows,
      nonessential_rows: nonessentialRows, nonessential_bytes: nonessentialBytes,
      nonessential_share_percent: share(nonessentialBytes), driver_counts: acc.driverCounts,
      levels: {
        L0: { rows: acc.total, bytes: l0Bytes, share_percent: share(l0Bytes) },
        L1: { rows: acc.levelRows.L1, bytes: acc.levelBytes.L1, share_percent: share(acc.levelBytes.L1) },
        L2: { rows: acc.levelRows.L2, bytes: acc.levelBytes.L2, share_percent: share(acc.levelBytes.L2) },
        L3: { rows: acc.levelRows.L3, bytes: acc.levelBytes.L3, share_percent: share(acc.levelBytes.L3) },
      },
      growth: 'append_only', assessment,
      ...(extras.auditExtra || {}),
    },
  };
}

export function readLegacyLedger(ledgerFile, nowMs) {
  let stat;
  try { stat = fs.statSync(ledgerFile); } catch { return unavailableLedger(); }
  if (!stat.isFile() || stat.size > MAX_LEGACY_LEDGER_BYTES) return unavailableLedger();
  let raw;
  try { raw = fs.readFileSync(ledgerFile); } catch { return unavailableLedger(); }
  const acc = createAccumulator();
  consumeText(acc, raw.toString('utf8'));
  return finalizeResult(acc, raw.length, isoNow(stat.mtimeMs || nowMs));
}

function hashFileRangeChunked(file, start, length) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(256 * 1024);
    let pos = start; let remaining = length;
    while (remaining > 0) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, remaining), pos);
      if (n <= 0) throw new LedgerSealReadError('SOURCE_PREFIX_CHANGED', 'source ledger ended while hashing sealed prefix');
      hash.update(buf.subarray(0, n)); pos += n; remaining -= n;
    }
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function streamActiveTail(file, startOffset, acc) {
  const fd = fs.openSync(file, 'r');
  let remainder = Buffer.alloc(0);
  let unterminatedBytes = 0;
  try {
    const chunk = Buffer.allocUnsafe(256 * 1024);
    let pos = startOffset;
    while (true) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      pos += n;
      let data = remainder.length ? Buffer.concat([remainder, chunk.subarray(0, n)]) : chunk.subarray(0, n);
      let nl;
      while ((nl = data.indexOf(0x0a)) >= 0) {
        let lineBuf = data.subarray(0, nl);
        if (lineBuf.length && lineBuf[lineBuf.length - 1] === 0x0d) lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
        consumeLine(acc, lineBuf.toString('utf8'));
        data = data.subarray(nl + 1);
      }
      remainder = Buffer.from(data);
    }
  } finally { fs.closeSync(fd); }
  if (remainder.length) {
    unterminatedBytes = remainder.length;
    consumeLine(acc, remainder.toString('utf8'));
  }
  return { unterminatedBytes };
}

function failedSealedResult(errors, nowMs, ledgerSealsBase) {
  const headline = `台账封存完整性校验失败：${errors.map((e) => e.code).join('、') || 'UNKNOWN'}；统计不可用，不静默跳过。`;
  const fail = {
    available: false, total_rows: 0, updated_at: null,
    integrity: { status: 'failed', errors, checked_at: isoNow(nowMs) },
    context_audit: {
      available: false, status: 'failed', errors, partial: false,
      assessment: { level: 'warning', headline, details: errors.map((e) => `${e.code}: ${e.message}`) },
    },
  };
  return {
    ledger: fail,
    ledger_seals: { ...ledgerSealsBase, mode: 'sealed', integrity: 'failed', errors, total_segments: null, segments: [], has_more: false },
  };
}

function buildSealedView(entries, sealsBase, page, pageSize) {
  const total = entries.length;
  const start = (page - 1) * pageSize;
  const segments = entries.slice(start, start + pageSize).map((e) => ({
    sequence: e.sequence, seal_id: e.seal_id, kind: e.kind, period_key: e.period_key,
    generated_at: e.published_at, cutoff_at: e.cutoff_at || null, end_offset: e.end_offset,
    slice_bytes: e.slice_bytes, data_rows: e.data_rows, chain_hash: e.chain_hash,
  }));
  return { ...sealsBase, segments, total_segments: total, page, page_size: pageSize, has_more: start + segments.length < total };
}

export function readLedgerWithSeals(ledgerFile, nowMs, options = {}) {
  const sealRoot = path.resolve(String(options.sealRoot || ''));
  const page = Math.max(1, Number(options.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(options.pageSize) || DEFAULT_SEAL_PAGE_SIZE));
  const sealsBase = {
    mode: 'legacy', integrity: 'legacy', read_only: true, total_segments: 0, page, page_size: pageSize,
    has_more: false, segments: [], errors: [], warnings: [], active: null,
  };
  if (!options.sealRoot) {
    const legacy = readLegacyLedger(ledgerFile, nowMs);
    return { ledger: legacy, ledger_seals: sealsBase };
  }
  const indexPath = path.join(sealRoot, 'index.jsonl');
  const segmentsDir = path.join(sealRoot, 'segments');
  let indexExists = false;
  try { indexExists = fs.existsSync(indexPath); } catch { indexExists = false; }
  let hasSegments = false;
  try { hasSegments = fs.existsSync(segmentsDir) && fs.readdirSync(segmentsDir).filter((n) => !n.startsWith('.')).length > 0; } catch { hasSegments = false; }
  if (!indexExists && !hasSegments) {
    return { ledger: readLegacyLedger(ledgerFile, nowMs), ledger_seals: sealsBase };
  }
  const errors = [];
  const fail = (code, message) => { errors.push({ code, message }); throw new LedgerSealReadError(code, message); };
  try {
    if (!indexExists) fail('INDEX_MISSING_WITH_SEGMENTS', 'segments directory exists without index.jsonl');
    if (!isRegularNoSymlink(indexPath)) fail('INDEX_INVALID', 'index.jsonl is not a regular file');
    const rawIndex = readFileOrThrow(indexPath, 'index.jsonl');
    if (!rawIndex.length || rawIndex[rawIndex.length - 1] !== 0x0a) fail('INDEX_TRUNCATED', 'index.jsonl is empty or last line is unterminated');
    const lines = rawIndex.toString('utf8').split('\n').slice(0, -1);
    const entries = [];
    const seenPeriods = new Set();
    let prevChain = ZERO_HASH; let prevEnd = 0; let prevSeal = null; let prevPrefix = null; let prevCutoff = null;
    const acc = createAccumulator();
    let concatHash = createHash('sha256');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim()) fail('INDEX_INVALID', `blank index line ${i + 1}`);
      let entry;
      try { entry = JSON.parse(line); } catch { fail('INDEX_INVALID', `index line ${i + 1} is not valid JSON`); }
      const required = ['sequence', 'seal_id', 'period_key', 'kind', 'end_offset', 'slice_sha256', 'prefix_sha256', 'manifest_sha256', 'prev_chain_hash', 'chain_hash', 'published_at'];
      for (const k of required) if (!(k in entry)) fail('INDEX_INVALID', `index line ${i + 1} missing ${k}`);
      if (entry.sequence !== i + 1) fail('INDEX_INVALID', `sequence mismatch at line ${i + 1}`);
      if (entry.prev_chain_hash !== prevChain) fail('CHAIN_BROKEN', `prev_chain_hash mismatch at line ${i + 1}`);
      if (seenPeriods.has(entry.period_key)) fail('PERIOD_ALREADY_SEALED', `duplicate period_key ${entry.period_key}`);
      seenPeriods.add(entry.period_key);
      const sid = String(entry.seal_id);
      if (!/^[A-Za-z0-9._-]+$/.test(sid)) fail('INDEX_INVALID', `unsafe seal_id ${sid}`);
      const segDir = path.join(segmentsDir, sid);
      if (!isDirNoSymlink(segDir)) fail('SEGMENT_MISSING', `segment directory missing: ${sid}`);
      const manifestPath = path.join(segDir, 'manifest.json');
      if (!isRegularNoSymlink(manifestPath)) fail('SEGMENT_MISSING', `manifest missing: ${sid}`);
      const manifestBytes = readFileOrThrow(manifestPath, `manifest.json/${sid}`);
      if (sha256(manifestBytes) !== entry.manifest_sha256) fail('SEGMENT_HASH_MISMATCH', `manifest hash mismatch: ${sid}`);
      let manifest;
      try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { fail('SEGMENT_INVALID', `manifest invalid JSON: ${sid}`); }
      if (manifest.schema !== LEDGER_SEAL_SCHEMA || manifest.sequence !== entry.sequence || manifest.seal_id !== sid) fail('SEGMENT_INVALID', `manifest identity/schema mismatch: ${sid}`);
      if (manifest.period?.key !== entry.period_key || manifest.period?.kind !== entry.kind) fail('SEGMENT_INVALID', `manifest period mismatch: ${sid}`);
      const chain = manifest.chain || {};
      if (chain.prev_seal_id !== prevSeal || chain.prev_chain_hash !== prevChain) fail('CHAIN_BROKEN', `manifest chain link mismatch: ${sid}`);
      const core = { ...manifest }; delete core.chain;
      const expectedChain = chainHashOf(core, prevChain);
      if (chain.chain_hash !== expectedChain || entry.chain_hash !== expectedChain) fail('CHAIN_BROKEN', `chain_hash mismatch: ${sid}`);
      const b = manifest.boundary || {};
      if (b.start_offset !== prevEnd || b.prev_end_offset !== prevEnd) fail('BOUNDARY_MISMATCH', `boundary start mismatch: ${sid}`);
      if (b.prev_prefix_sha256 !== prevPrefix) fail('BOUNDARY_MISMATCH', `prev_prefix_sha256 mismatch: ${sid}`);
      if (b.end_offset !== entry.end_offset || b.slice_sha256 !== entry.slice_sha256 || b.prefix_sha256 !== entry.prefix_sha256) fail('BOUNDARY_MISMATCH', `boundary index mismatch: ${sid}`);
      const cutoff = manifest.period?.cutoff_at || null;
      if (prevCutoff && entry.kind !== 'baseline' && cutoff && Date.parse(cutoff) <= Date.parse(prevCutoff)) fail('PERIOD_NON_MONOTONIC', `cutoff_at not increasing at ${sid}`);
      const artifacts = manifest.artifacts || {};
      if (Object.keys(artifacts).sort().join(',') !== [...REQUIRED_ARTIFACTS].sort().join(',')) fail('SEGMENT_INVALID', `artifact list mismatch: ${sid}`);
      const buffers = {};
      for (const name of REQUIRED_ARTIFACTS) {
        const fp = path.join(segDir, name);
        if (!isRegularNoSymlink(fp)) fail('SEGMENT_MISSING', `artifact missing: ${sid}/${name}`);
        const data = readFileOrThrow(fp, `${sid}/${name}`);
        const info = artifacts[name] || {};
        if (data.length !== info.bytes || sha256(data) !== info.sha256) fail('SEGMENT_HASH_MISMATCH', `artifact hash/size mismatch: ${sid}/${name}`);
        buffers[name] = data;
      }
      const raw = buffers['segment.raw'];
      if (!raw.length || raw[raw.length - 1] !== 0x0a || raw.length !== b.slice_bytes || raw.length !== b.end_offset - b.start_offset) fail('SEGMENT_INVALID', `raw slice size/termination invalid: ${sid}`);
      if (sha256(raw) !== b.slice_sha256) fail('SEGMENT_HASH_MISMATCH', `raw slice hash mismatch: ${sid}`);
      concatHash.update(raw);
      if (concatHash.copy().digest('hex') !== b.prefix_sha256) fail('BOUNDARY_MISMATCH', `prefix hash mismatch: ${sid}`);
      let records;
      try { records = JSON.parse(buffers['records.json'].toString('utf8')); } catch { fail('SEGMENT_INVALID', `records.json invalid: ${sid}`); }
      if (records.schema !== LEDGER_RECORDS_SCHEMA || records.seal_id !== sid || !Array.isArray(records.rows) || !Array.isArray(records.malformed)) fail('SEGMENT_INVALID', `records identity/schema mismatch: ${sid}`);
      // Recompute statistics from authoritative raw; manifest summary must agree.
      const segAcc = createAccumulator();
      consumeText(segAcc, raw.toString('utf8'));
      const ms = manifest.summary || {};
      const expectedSummary = {
        data_rows: segAcc.total, trigger_rows: segAcc.triggers, receipt_rows: segAcc.receiptRows, malformed_rows: segAcc.malformedRows,
        by_category: segAcc.counts, driver_counts: segAcc.driverCounts, note_bytes_total: segAcc.noteBytesTotal,
        note_chars_total: segAcc.noteCharsTotal, max_note_chars: segAcc.maxNoteChars, level_rows: segAcc.levelRows, level_bytes: segAcc.levelBytes,
      };
      if (canonical(ms) !== canonical(expectedSummary)) fail('SUMMARY_MISMATCH', `manifest summary mismatch: ${sid}`);
      if (records.rows.length + records.malformed.length !== segAcc.total) fail('SUMMARY_MISMATCH', `records row count mismatch: ${sid}`);
      // Merge raw-parsed stats into global accumulator (do not trust derived records for stats).
      for (const line of raw.toString('utf8').split(/\r?\n/)) consumeLine(acc, line);
      entries.push({ ...entry, cutoff_at: cutoff, slice_bytes: b.slice_bytes, data_rows: segAcc.total });
      prevEnd = entry.end_offset; prevChain = entry.chain_hash; prevSeal = sid; prevPrefix = b.prefix_sha256; prevCutoff = cutoff;
    }
    if (isDirNoSymlink(segmentsDir)) {
      for (const child of fs.readdirSync(segmentsDir)) {
        if (child.startsWith('.')) continue;
        if (!entries.some((e) => e.seal_id === child)) fail('ORPHAN_SEGMENT', `segment exists without index entry: ${child}`);
      }
    }
    let sourceStat;
    try { sourceStat = fs.statSync(ledgerFile); } catch { fail('SOURCE_MISSING', `source ledger missing: ${ledgerFile}`); }
    if (!sourceStat.isFile()) fail('SOURCE_MISSING', `source ledger not a file: ${ledgerFile}`);
    if (sourceStat.size < prevEnd) fail('SOURCE_PREFIX_CHANGED', 'source ledger shorter than sealed prefix');
    const sourcePrefixHash = prevEnd === 0 ? sha256(Buffer.alloc(0)) : hashFileRangeChunked(ledgerFile, 0, prevEnd);
    if (sourcePrefixHash !== prevPrefix) fail('SOURCE_PREFIX_CHANGED', 'source ledger sealed prefix hash no longer matches chain');
    const activeStart = prevEnd;
    const activeBytes = sourceStat.size - activeStart;
    const { unterminatedBytes } = streamActiveTail(ledgerFile, activeStart, acc);
    const warnings = [];
    if (activeBytes > ACTIVE_WARN_BYTES) warnings.push(`活跃段 ${activeBytes} B 超过 8 MiB；已按分段/流式读取并告警，建议尽快封存，不拒绝读取。`);
    if (unterminatedBytes > 0) warnings.push(`活跃段末尾有 ${unterminatedBytes} 字节未换行残尾；未纳入封存边界，原文保留。`);
    const ledgerExtra = {
      integrity: { status: 'ok', errors: [], checked_at: isoNow(nowMs) },
      mode: 'sealed', sealed_segments: entries.length, sealed_bytes: prevEnd, active_bytes: activeBytes,
      active_start_offset: activeStart, active_over_8mb: activeBytes > ACTIVE_WARN_BYTES, unterminated_tail_bytes: unterminatedBytes,
    };
    const result = finalizeResult(acc, sourceStat.size, isoNow(sourceStat.mtimeMs || nowMs), {
      activeOver8mb: activeBytes > ACTIVE_WARN_BYTES, warnings,
      ledgerExtra, auditExtra: { mode: 'sealed', sealed_segments: entries.length, sealed_bytes: prevEnd, active_start_offset: activeStart, sealed_integrity: 'passed' },
    });
    const ledgerSeals = buildSealedView(entries, {
      ...sealsBase, mode: 'sealed', integrity: 'ok',
      active: { start_offset: activeStart, bytes: activeBytes, over_8mb: activeBytes > ACTIVE_WARN_BYTES, unterminated_tail_bytes: unterminatedBytes },
      warnings,
    }, page, pageSize);
    return { ledger: result, ledger_seals: ledgerSeals };
  } catch (e) {
    const err = e instanceof LedgerSealReadError ? e.asDict() : { code: 'READER_FAILURE', message: String(e?.message || e) };
    if (!errors.some((x) => x.code === err.code && x.message === err.message)) errors.push(err);
    return failedSealedResult(errors, nowMs, sealsBase);
  }
}
