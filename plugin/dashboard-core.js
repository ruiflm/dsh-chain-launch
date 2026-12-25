/**
 * Chain Launch dashboard: an explicitly-curated participant roster plus a
 * read-only view of the existing registry, dispatch database, receipts and
 * append-only ledger. The board never edits registry.json, roles.json,
 * router.db or the ledger.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readLedgerWithSeals } from './ledger-seal-reader.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older runtimes still get the participant roster; DB-derived counters degrade explicitly.
}

export const BOARD_SCHEMA_VERSION = 2;
export const BOARD_FILENAME = 'chain-launch-board.json';
export const DEFAULT_COLLAB_MODE = 'coordinated';
export const DEFAULT_GROUP_NAME = '默认协作组';
export const LEGACY_GROUP_ID = 'g_00000000-0000-4000-8000-000000000001';
export const COLLAB_MODES = {
  centralized: {
    id: 'centralized', label: '中心集权协同', tagline: '一个中心统一决策与收口',
    description: '由一个中心会话统一分配任务、决定优先级、裁决冲突并收口；成员在边界内执行，只向中心回流，不自行跨域发号施令。',
    requires_center: true,
    authority: '最终裁决：协同中心', direct_peers: '默认禁止成员直连派发，统一经中心',
    escalation: '成员分歧 → 协同中心裁决 → 用户',
    context_policy: '成员只向中心提交精炼 L0/L1；中心按需调阅 L2，L3 原始轨迹绝不进入上下文包。',
    context_default: ['L0', 'L1'], context_on_demand: ['L2'], context_reference_only: ['L3'],
  },
  coordinated: {
    id: 'coordinated', label: '中心协调', tagline: '中心定路线，域主自执行',
    description: '中心维护路线、依赖与跨域冲突裁决；各域主在自己的职责域内自主执行并精简回流，执行层可以点对点协作，但关键决策仍回报中心。',
    requires_center: true,
    authority: '最终裁决：协同中心；域内执行：域主', direct_peers: '允许执行层直连；跨域决策回报中心',
    escalation: '跨域冲突 → 协同中心 → 用户',
    context_policy: '中心汇总 L0/L1；域主只附本人域内 L1，L2 按需申请，L3 只留引用。',
    context_default: ['L0', 'L1'], context_on_demand: ['L2'], context_reference_only: ['L3'],
  },
  federated: {
    id: 'federated', label: '联邦自治', tagline: '域内主权，跨域协商',
    description: '每个参与会话是自己域内的最终裁决者；跨域任务须由对方显式接受，可选协调者只维护接口、记录与看板，不越权指挥。',
    requires_center: false,
    authority: '域内最终裁决：各域主；联邦事务：相关域协商', direct_peers: '允许显式点对点请求；不得默认越过域边界',
    escalation: '跨域分歧 → 相关域协商 → 用户；协调者仅记录',
    context_policy: '默认只交换 L0/L1 摘要；跨域 L2 需显式同意，L3 不出本域，仅提供引用。',
    context_default: ['L0', 'L1'], context_on_demand: ['L2'], context_reference_only: ['L3'],
  },
  decentralized: {
    id: 'decentralized', label: '去中心协同', tagline: '点对点协作，无固定中心',
    description: '没有常设指挥中心，参与者按共同规则点对点发起、承接和回执；决策由相关方协商，冲突或僵局显式交用户裁决。',
    requires_center: false,
    authority: '共同协商；无单一固定中心', direct_peers: '鼓励点对点直连；回执与边界各自负责',
    escalation: '协商不成 → 用户裁决；可临时指定记录人',
    context_policy: '点对点只带 L0/L1 最小摘要；不广播工作草稿，L2 逐请求按需，L3 仅本地引用。',
    context_default: ['L0', 'L1'], context_on_demand: ['L2'], context_reference_only: ['L3'],
  },
};
export const CONTEXT_LEVELS = [
  { id: 'L0', name: '路由元数据', contains: '链、跳、派发件、承接方、状态、驱动方式、复检点引用', default_policy: 'always', policy_label: '默认可带 · 最小结构化', budget: '只带标识/状态/引用，不带正文或凭据' },
  { id: 'L1', name: '决策与验收摘要', contains: '已确认决策、验收判据、未决项、边界与最终结论', default_policy: 'bounded', policy_label: '默认可带 · 有界精炼', budget: '建议单条 ≤160 字；只写结论/判据，不复述过程' },
  { id: 'L2', name: '工作上下文回声', contains: '任务/结果片段、自动状态回声、临时假设、过程笔记', default_policy: 'on_demand', policy_label: '按需申请 · 不默认注入', budget: '只随明确依赖请求携带；优先摘要或引用' },
  { id: 'L3', name: '原始轨迹 / 长证据', contains: '完整回执、stdout/日志、长备注、重复记录、原始工具输出', default_policy: 'reference_only', policy_label: '仅引用 · 永不默认注入', budget: '留存原始文件，只传路径/哈希；需要时人工按需展开' },
];
const KINDS = new Set(['both', 'source', 'target', 'observer']);
const MAX_PARTICIPANTS = 200;
const MAX_GROUPS = 24;
const MAX_BODY_BYTES = 65536;
const MAX_LEDGER_BYTES = 8 * 1024 * 1024;

export class DashboardError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'DashboardError';
    this.code = code;
    this.status = status;
  }
}

function emptyBoard() {
  return {
    schema_version: BOARD_SCHEMA_VERSION,
    updated_at: null,
    groups: [{ id: LEGACY_GROUP_ID, name: DEFAULT_GROUP_NAME, mode: DEFAULT_COLLAB_MODE, center_id: null, created_at: null, updated_at: null }],
    participants: [],
  };
}

function cleanText(value, max, multiline = false) {
  let s = String(value ?? '');
  s = multiline
    ? s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    : s.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  return s.trim().slice(0, max);
}

function normalizeTags(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,，\n]/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    let s = cleanText(item, 40).replace(/^#+/, '').replace(/\s+/g, ' ');
    if (!s) continue;
    s = s.slice(0, 20);
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 8) break;
  }
  return out;
}

function validId(value) {
  return typeof value === 'string' && /^p_[0-9a-f-]{36}$/i.test(value);
}

function validGroupId(value) {
  return typeof value === 'string' && /^g_[0-9a-f-]{36}$/i.test(value);
}

function normalizeStoredGroup(raw) {
  if (!raw || typeof raw !== 'object' || !validGroupId(raw.id)) return null;
  const name = cleanText(raw.name, 40);
  if (!name) return null;
  return {
    id: raw.id,
    name,
    mode: COLLAB_MODES[raw.mode] ? raw.mode : DEFAULT_COLLAB_MODE,
    center_id: validId(raw.center_id) ? raw.center_id : null,
    created_at: cleanText(raw.created_at, 40),
    updated_at: cleanText(raw.updated_at, 40),
  };
}

function normalizeStoredParticipant(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '');
  const code = cleanText(raw.code, 40);
  if (!validId(id) || !code) return null;
  const source = raw.source === 'registry' ? 'registry' : 'manual';
  return {
    id,
    code,
    source,
    kind: KINDS.has(raw.kind) ? raw.kind : 'both',
    enabled: raw.enabled !== false,
    title: cleanText(raw.title, 80),
    project: cleanText(raw.project, 32),
    tags: normalizeTags(raw.tags),
    note: cleanText(raw.note, 500, true),
    added_at: cleanText(raw.added_at, 40),
    updated_at: cleanText(raw.updated_at, 40),
    group_id: validGroupId(raw.group_id) ? raw.group_id : null,
  };
}

function readBoardFile(boardFile) {
  let raw;
  try {
    raw = fs.readFileSync(boardFile, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: true, board: emptyBoard(), exists: false };
    return { ok: false, board: emptyBoard(), error: '看板数据暂不可读，未改动原文件。' };
  }
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || ![1, BOARD_SCHEMA_VERSION].includes(data.schema_version) || !Array.isArray(data.participants)) {
      throw new Error('unsupported schema');
    }
    const participants = [];
    for (const entry of data.participants) {
      const p = normalizeStoredParticipant(entry);
      if (p) participants.push(p);
    }
    let groups;
    if (data.schema_version === 1) {
      // v1 stored one board-wide mode. Preserve it as one default group; the next
      // explicit board edit upgrades the file to v2 with independently editable groups.
      const legacy = data.collaboration && typeof data.collaboration === 'object' ? data.collaboration : {};
      const legacyCenter = validId(legacy.center_id) && participants.some((p) => p.id === legacy.center_id) ? legacy.center_id : null;
      groups = [{
        id: LEGACY_GROUP_ID, name: DEFAULT_GROUP_NAME,
        mode: COLLAB_MODES[legacy.mode] ? legacy.mode : DEFAULT_COLLAB_MODE,
        center_id: legacyCenter,
        created_at: cleanText(data.updated_at, 40) || null,
        updated_at: cleanText(legacy.updated_at, 40) || null,
      }];
      for (const p of participants) p.group_id = LEGACY_GROUP_ID;
    } else {
      if (!Array.isArray(data.groups) || data.groups.length < 1 || data.groups.length > MAX_GROUPS) throw new Error('unsupported groups');
      groups = [];
      const seenGroupIds = new Set();
      for (const entry of data.groups) {
        const g = normalizeStoredGroup(entry);
        if (!g || seenGroupIds.has(g.id)) throw new Error('invalid group');
        seenGroupIds.add(g.id);
        groups.push(g);
      }
      for (const p of participants) {
        if (!p.group_id || !seenGroupIds.has(p.group_id)) p.group_id = groups[0].id;
      }
    }
    return {
      ok: true,
      board: {
        schema_version: BOARD_SCHEMA_VERSION,
        updated_at: cleanText(data.updated_at, 40) || null,
        groups,
        participants,
      },
      exists: true,
    };
  } catch {
    return { ok: false, board: emptyBoard(), error: '看板数据文件损坏或版本不兼容；为保护数据，未写入、未覆盖原文件。' };
  }
}

function saveBoardFile(boardFile, board) {
  fs.mkdirSync(path.dirname(boardFile), { recursive: true });
  const tmp = `${boardFile}.tmp-${process.pid}-${randomUUID()}`;
  const body = JSON.stringify(board, null, 2) + '\n';
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, body, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, boardFile);
  } catch {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmp); } catch {}
    throw new DashboardError('board_write_failed', '看板数据保存失败，原文件保持不变。', 500);
  }
}

function readJson(file, fallback) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : fallback;
  } catch {
    return fallback;
  }
}

function isoNow(nowMs) {
  return new Date(nowMs).toISOString();
}

function sharePercent(part, whole) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
}

function unavailableLedger() {
  return {
    available: false, total_rows: 0, updated_at: null,
    context_audit: { available: false, assessment: { level: 'notice', headline: '台账暂不可读，未做上下文堆积检查。', details: [] } },
  };
}

function readLedger(ledgerFile, nowMs) {
  let stat;
  try { stat = fs.statSync(ledgerFile); } catch { return unavailableLedger(); }
  if (!stat.isFile() || stat.size > MAX_LEDGER_BYTES) return unavailableLedger();
  let raw;
  try { raw = fs.readFileSync(ledgerFile); } catch { return unavailableLedger(); }
  const text = raw.toString('utf8');
  const counts = { waiting: 0, returned: 0, closed: 0, escalated: 0, other: 0 };
  let total = 0;
  let triggers = 0;
  let receiptRows = 0;
  let malformedRows = 0;
  let noteBytesTotal = 0;
  let noteCharsTotal = 0;
  let maxNoteChars = 0;
  const noteFrequency = new Map();
  const driverCounts = { router: 0, scheduler: 0, ledger_manual: 0, other: 0 };
  const levelRows = { L1: 0, L2: 0, L3: 0 };
  const levelBytes = { L1: 0, L2: 0, L3: 0 };
  const CONCISE_LIMIT_CHARS = 160;
  for (const line of text.split(/\r?\n/)) {
    if (!/^\|\s*C-/.test(line)) continue;
    total += 1;
    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
    if (cells.length !== 8) {
      malformedRows += 1;
      continue;
    }
    const state = cells[4] || '';
    const doc = cells[2] || '';
    const note = cells[5] || '';
    if (doc.startsWith('TRIGGER ')) triggers += 1;
    if (doc.startsWith('RECEIPT ')) receiptRows += 1;
    if (state.startsWith('已回流')) counts.returned += 1;
    else if (state.startsWith('已闭环')) counts.closed += 1;
    else if (state.startsWith('已升级')) counts.escalated += 1;
    else if (state === '待回流') counts.waiting += 1;
    else counts.other += 1;

    const rawDriver = cells[7] || '';
    // Never echo arbitrary driver text: a legacy row embeds a real session identifier there.
    const driver = rawDriver === 'router' ? 'router'
      : rawDriver === 'scheduler' ? 'scheduler'
        : rawDriver === '-' ? 'ledger_manual' : 'other';
    driverCounts[driver] += 1;

    const bytes = Buffer.byteLength(note, 'utf8');
    const chars = note.length;
    noteBytesTotal += bytes;
    noteCharsTotal += chars;
    if (chars > maxNoteChars) maxNoteChars = chars;
    if (!note) continue;
    noteFrequency.set(note, (noteFrequency.get(note) || 0) + 1);
    let level;
    if (chars > CONCISE_LIMIT_CHARS) level = 'L3';
    else if (driver === 'router' || driver === 'scheduler') level = 'L2';
    else level = 'L1';
    levelRows[level] += 1;
    levelBytes[level] += bytes;
  }
  const ledgerBytes = raw.length;
  let duplicateNoteRows = 0;
  for (const count of noteFrequency.values()) if (count > 1) duplicateNoteRows += count - 1;
  const l0Bytes = Math.max(0, ledgerBytes - noteBytesTotal);
  const nonessentialBytes = levelBytes.L2 + levelBytes.L3;
  const nonessentialRows = levelRows.L2 + levelRows.L3;
  const share = (bytes) => sharePercent(bytes, ledgerBytes);
  const details = [
    `台账 ${total} 行、${ledgerBytes} B；备注列 ${noteBytesTotal} B，占 ${share(noteBytesTotal)}%。`,
  ];
  if (levelRows.L2 > 0) {
    details.push(`L2 自动过程回声 ${levelRows.L2} 行、${levelBytes.L2} B（${share(levelBytes.L2)}%）：router/scheduler 写入的任务/结果短片段，会随派发追加，不应默认跨会话注入。`);
  }
  if (levelRows.L3 > 0) {
    details.push(`L3 超长备注 ${levelRows.L3} 行、${levelBytes.L3} B（${share(levelBytes.L3)}%）：超过 ${CONCISE_LIMIT_CHARS} 字的备注，倾向过程说明或长证据；默认只留引用，是否提炼为 L1 需人工核验。`);
  }
  if (duplicateNoteRows > 0) details.push(`检测到 ${duplicateNoteRows} 行重复备注；重复状态/回声不应继续扩散到后续上下文。`);
  if (malformedRows > 0) details.push(`有 ${malformedRows} 行非 8 列历史/异常记录未纳入分级，仅提示不改写。`);
  details.push(`口径：按驱动与备注长度机械分级（非语义判断）；≤${CONCISE_LIMIT_CHARS} 字非自动备注仅列为 L1 候选，仍需人工确认是否为真正决策/判据。`);
  let assessment;
  if (total === 0) assessment = { level: 'ok', headline: '台账暂无记录，未发现上下文堆积。', details };
  else if (levelRows.L3 > 0) assessment = { level: 'warning', headline: `存在非必要上下文堆积风险：超长备注 ${levelRows.L3} 行，自动过程回声 ${levelRows.L2} 行，合计占台账 ${share(nonessentialBytes)}%。`, details };
  else if (levelRows.L2 > 0) assessment = { level: 'notice', headline: `存在自动过程回声 ${levelRows.L2} 行（${share(levelBytes.L2)}%），建议按 L2 按需携带、不默认注入。`, details };
  else assessment = { level: 'ok', headline: '未发现明显的非必要上下文堆积。', details };
  return {
    available: true,
    total_rows: total,
    trigger_rows: triggers,
    receipt_rows: receiptRows,
    by_category: counts,
    updated_at: isoNow(stat.mtimeMs || nowMs),
    context_audit: {
      available: true,
      bytes: ledgerBytes,
      data_rows: total,
      note_bytes: noteBytesTotal,
      note_share_percent: share(noteBytesTotal),
      avg_note_chars: total ? Math.round((noteCharsTotal / total) * 10) / 10 : 0,
      max_note_chars: maxNoteChars,
      duplicate_note_rows: duplicateNoteRows,
      nonessential_rows: nonessentialRows,
      nonessential_bytes: nonessentialBytes,
      nonessential_share_percent: share(nonessentialBytes),
      driver_counts: driverCounts,
      levels: {
        L0: { rows: total, bytes: l0Bytes, share_percent: share(l0Bytes) },
        L1: { rows: levelRows.L1, bytes: levelBytes.L1, share_percent: share(levelBytes.L1) },
        L2: { rows: levelRows.L2, bytes: levelBytes.L2, share_percent: share(levelBytes.L2) },
        L3: { rows: levelRows.L3, bytes: levelBytes.L3, share_percent: share(levelBytes.L3) },
      },
      growth: 'append_only',
      assessment,
    },
  };
}

function readQueue(chainRoot) {
  const count = (stage) => {
    try {
      return fs.readdirSync(path.join(chainRoot, 'router', 'requests', stage))
        .filter((name) => name.endsWith('.json') && !name.endsWith('.result.json')).length;
    } catch { return 0; }
  };
  return { inbox: count('inbox'), processing: count('processing') };
}

function readDispatchRows(dbPath) {
  if (!DatabaseSync) return { rows: [], warning: '当前运行时没有内置 SQLite，派发统计已降级；会话名单仍可使用。' };
  if (!fs.existsSync(dbPath)) return { rows: [], warning: null };
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const columns = new Set(db.prepare('PRAGMA table_info(dispatches)').all().map((r) => String(r.name)));
    const capabilityColumns = ['capability_envelope_id', 'capability_sha256', 'capability_attestation_ok'].filter((c) => columns.has(c));
    const extraSelect = capabilityColumns.length ? ', ' + capabilityColumns.join(', ') : '';
    const stmt = db.prepare(
      "SELECT serial,code,from_code,to_code,state,length(COALESCE(result,'')) AS result_chars,created_at,updated_at" + extraSelect + " FROM dispatches ORDER BY serial DESC LIMIT 1000",
    );
    const rows = stmt.all().map((r) => ({
      serial: Number(r.serial) || 0,
      code: String(r.code || ''),
      from_code: String(r.from_code || ''),
      to_code: String(r.to_code || ''),
      state: String(r.state || ''),
      result_chars: Number(r.result_chars) || 0,
      created_at: Number(r.created_at) || 0,
      updated_at: Number(r.updated_at) || 0,
      capability_envelope_id: r.capability_envelope_id ?? null,
      capability_sha256: r.capability_sha256 ?? null,
      capability_attestation_ok: r.capability_attestation_ok === null || r.capability_attestation_ok === undefined ? null : Number(r.capability_attestation_ok),
    }));
    return { rows, warning: null };
  } catch {
    return { rows: [], warning: 'router.db 暂不可读；派发统计已降级，不影响查看/编辑参与会话。' };
  } finally {
    if (db) { try { db.close(); } catch {} }
  }
}

function readHostDispatchRows(dbPath, receiptDir, nowSeconds, staleSeconds) {
  const summary = { total: 0, done: 0, failed: 0, active: 0, stale: 0, verified: 0, unverified: 0 };
  const empty = { available: false, rows: [], summary, warning: null };
  if (!DatabaseSync) return { ...empty, warning: '当前运行时没有内置 SQLite，Host 原生执行统计已降级。' };
  if (!fs.existsSync(dbPath)) return empty;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const columns = new Set(db.prepare('PRAGMA table_info(host_bound_dispatches)').all().map((r) => String(r.name)));
    const need = ['serial', 'code', 'from_code', 'to_code', 'state', 'result', 'created_at', 'updated_at'];
    if (!need.every((c) => columns.has(c))) return { ...empty, warning: 'Host 原生执行账本结构不完整，统计已降级。' };
    const col = (name, fallback = 'NULL') => (columns.has(name) ? name : `${fallback} AS ${name}`);
    const stmt = db.prepare(
      `SELECT serial,code,from_code,to_code,state,
        length(COALESCE(result,'')) AS result_chars,created_at,updated_at,
        ${col('child_session_id')},${col('attestation_json')},${col('evidence_hash')},
        ${col('error_code')},${col('runtime_kind')}
       FROM host_bound_dispatches ORDER BY serial DESC LIMIT 1000`,
    );
    let receiptNames = new Set();
    try { receiptNames = new Set(fs.readdirSync(receiptDir).filter((n) => n.toLowerCase().endsWith('.md')).map((n) => n.slice(0, -3))); } catch {}
    const rows = stmt.all().map((r) => {
      let att = null;
      if (typeof r.attestation_json === 'string') { try { att = JSON.parse(r.attestation_json); } catch {} }
      const state = String(r.state || 'unknown');
      const verified = state === 'done' && att?.verified === true && att?.kind === 'dsh-host-bound';
      let effective = state;
      if (state === 'done') effective = verified ? 'verified' : 'returned_unverified';
      else if (state === 'pending' || state === 'running') {
        effective = Math.max(0, nowSeconds - (Number(r.created_at) || 0)) > staleSeconds ? 'stale_pending' : state === 'running' ? 'running' : 'pending_or_inflight';
      }
      const visibleTools = Array.isArray(att?.visibleTools) ? att.visibleTools.filter((x) => typeof x === 'string').slice(0, 32) : [];
      const toolCallDetails = Array.isArray(att?.toolCalls) ? att.toolCalls.filter((c) => c && typeof c === 'object' && typeof c.name === 'string').slice(0, 16).map((c) => ({
        name: c.name,
        relative_path: typeof c.relativePath === 'string' ? c.relativePath : null,
        outcome: c.outcome === 'ok' || c.outcome === 'error' ? c.outcome : null,
        error_code: typeof c.errorCode === 'string' ? c.errorCode : null,
        bytes: Number.isSafeInteger(c.bytes) && c.bytes >= 0 ? c.bytes : null,
      })) : [];
      return {
        serial: Number(r.serial) || 0,
        code: String(r.code || ''),
        from_code: String(r.from_code || ''),
        to_code: String(r.to_code || ''),
        runtime_kind: typeof r.runtime_kind === 'string' ? r.runtime_kind : 'dsh-host-bound',
        state,
        effective_state: effective,
        verified,
        result_chars: Number(r.result_chars) || 0,
        has_child_session: typeof r.child_session_id === 'string' && r.child_session_id.length > 0,
        evidence_hash: typeof r.evidence_hash === 'string' ? r.evidence_hash : null,
        error_code: typeof r.error_code === 'string' ? r.error_code : null,
        receipt_md: receiptNames.has(String(r.code || '')),
        provider: typeof att?.provider === 'string' ? att.provider : null,
        model: typeof att?.model === 'string' ? att.model : null,
        preset: typeof att?.preset === 'string' ? att.preset : null,
        permission_preset: typeof att?.permissionPreset === 'string' ? att.permissionPreset : null,
        sandbox_mode: typeof att?.sandboxMode === 'string' ? att.sandboxMode : null,
        approval_policy: typeof att?.approvalPolicy === 'string' ? att.approvalPolicy : null,
        visible_tools: visibleTools,
        tool_calls: Array.isArray(att?.toolCalls) ? att.toolCalls.length : (Number.isFinite(Number(att?.toolCalls)) ? Number(att.toolCalls) : null),
        attestation_schema: Number.isSafeInteger(Number(att?.schema_version)) ? Number(att.schema_version) : null,
        tool_call_details: toolCallDetails,
        total_read_bytes: Number.isSafeInteger(att?.totalReadBytes) ? att.totalReadBytes : null,
        stop_reason: typeof att?.stopReason === 'string' ? att.stopReason : null,
        disposed: att?.disposed === true,
        queued_after_dispose: Number.isFinite(Number(att?.queuedAfterDispose)) ? Number(att.queuedAfterDispose) : null,
        created_at: Number(r.created_at) || 0,
        updated_at: Number(r.updated_at) || 0,
        age_seconds: Math.max(0, Math.round(nowSeconds - (Number(r.created_at) || 0))),
        duration_seconds: Math.max(0, Math.round(((Number(r.updated_at) || Number(r.created_at)) || 0) - (Number(r.created_at) || 0))),
      };
    });
    for (const row of rows) {
      summary.total += 1;
      if (row.state === 'done') summary.done += 1;
      if (row.state === 'failed') summary.failed += 1;
      if (row.verified) summary.verified += 1;
      if (row.effective_state === 'returned_unverified') summary.unverified += 1;
      if (row.state === 'pending' || row.state === 'running') {
        if (row.effective_state === 'stale_pending') summary.stale += 1; else summary.active += 1;
      }
    }
    return { available: true, rows, summary, warning: null };
  } catch {
    return { ...empty, warning: 'host_bound_dispatches.db 暂不可读；Host 原生执行统计已降级。' };
  } finally {
    if (db) { try { db.close(); } catch {} }
  }
}

function readHostRuntimeControl(controlFile, nowMs = Date.now()) {
  // Existence/mtime only. Never read, parse or return pairing/origin/session material.
  try {
    const st = fs.statSync(controlFile);
    if (st.isFile()) return { control_observed: true, control_updated_at: isoNow(st.mtimeMs), control_age_seconds: Math.max(0, Math.round((nowMs - st.mtimeMs) / 1000)), state: 'control-observed', interpretation: 'file-exists-mtime-only-not-heartbeat' };
  } catch {}
  return { control_observed: false, control_updated_at: null, control_age_seconds: null, state: 'not-observed', interpretation: 'control-file-not-observed' };
}

const SELF_REG_SESSION_RE = /^[A-Z0-9][A-Z0-9._-]{1,47}$/;
const SELF_REG_PROJECT_RE = /^[A-Z][A-Z0-9_-]{0,23}$/;
function readSelfRegistrations(registryDir, warnings) {
  // Additive per-session declarations. Never edits roles/registry/board and never grants execution capability.
  const directory = path.join(registryDir, 'session-registrations');
  const registrations = new Map();
  let invalid = 0;
  let entries = [];
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return { registrations, invalid: 0, available: false }; }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !/^[A-Za-z0-9][A-Za-z0-9._-]{1,47}\.json$/.test(entry.name)) continue;
    const full = path.join(directory, entry.name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > 65536) { invalid += 1; continue; }
      const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
      const code = typeof raw?.session_code === 'string' ? raw.session_code.toUpperCase() : '';
      const safeText = (value, min, max) => typeof value === 'string' && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) && value.trim().length >= min && value.length <= max;
      if (raw?.schema_version !== 1 || raw?.registration_kind !== 'self-declared' || !SELF_REG_SESSION_RE.test(code) || path.posix.basename(entry.name, '.json') !== code || !safeText(raw.responsibility, 1, 600) || !Array.isArray(raw.functions) || raw.functions.length < 1 || raw.functions.length > 24 || !raw.functions.every((x) => safeText(x, 1, 100)) || !Array.isArray(raw.projects) || raw.projects.length > 24 || !raw.projects.every((x) => typeof x === 'string' && SELF_REG_PROJECT_RE.test(x)) || (raw.display_name !== undefined && !safeText(raw.display_name, 0, 80)) || typeof raw.updated_at !== 'string' || raw.updated_at.length > 40) { invalid += 1; continue; }
      const record = Object.freeze({ session_code: code, display_name: raw.display_name || '', responsibility: raw.responsibility.trim(), functions: Object.freeze([...new Set(raw.functions.map((x) => x.trim()))]), projects: Object.freeze([...new Set(raw.projects)]), registration_kind: 'self-declared', updated_at: raw.updated_at });
      registrations.set(code, record);
    } catch { invalid += 1; }
  }
  if (invalid) warnings.push(`有 ${invalid} 个会话自登记文件无效，已忽略；不影响存量登记与其他会话。`);
  return { registrations, invalid, available: true };
}

function readOrchestrationSummary(dbPath) {
  const empty = { available: false, total_plans: 0, states: {}, total_attempts: 0, verified_attempts: 0, rejected_attempts: 0, recent_plans: [], warning: null };
  if (!DatabaseSync) return { ...empty, warning: '当前运行时没有内置 SQLite，编排状态统计已降级。' };
  if (!fs.existsSync(dbPath)) return empty;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)));
    if (!['plans', 'nodes', 'attempts'].every((t) => tables.has(t))) return { ...empty, warning: '编排账本结构不完整，状态统计已降级。' };
    const states = {};
    for (const r of db.prepare('SELECT state,COUNT(*) AS n FROM plans GROUP BY state').all()) states[String(r.state)] = Number(r.n) || 0;
    const attempts = db.prepare('SELECT COUNT(*) AS total,SUM(CASE WHEN status=\'verified\' THEN 1 ELSE 0 END) AS verified,SUM(CASE WHEN status=\'rejected\' THEN 1 ELSE 0 END) AS rejected FROM attempts').get() || {};
    const recent = db.prepare(`SELECT p.id AS id,p.state AS state,p.created_at AS created_at,p.finished_at AS finished_at,
      (SELECT COUNT(*) FROM nodes n WHERE n.plan_id=p.id) AS node_count,
      (SELECT COUNT(*) FROM nodes n WHERE n.plan_id=p.id AND n.status='verified') AS verified_nodes,
      (SELECT COUNT(*) FROM attempts a WHERE a.plan_id=p.id) AS attempt_count
      FROM plans p ORDER BY p.created_at DESC LIMIT 10`).all();
    return {
      available: true,
      total_plans: Object.values(states).reduce((a, b) => a + b, 0),
      states,
      total_attempts: Number(attempts.total) || 0,
      verified_attempts: Number(attempts.verified) || 0,
      rejected_attempts: Number(attempts.rejected) || 0,
      recent_plans: recent.map((r) => ({
        id: String(r.id || ''), state: String(r.state || 'unknown'), created_at: Number(r.created_at) || 0, finished_at: r.finished_at === null || r.finished_at === undefined ? null : Number(r.finished_at) || 0,
        node_count: Number(r.node_count) || 0, verified_nodes: Number(r.verified_nodes) || 0, attempt_count: Number(r.attempt_count) || 0,
      })),
      warning: null,
    };
  } catch {
    return { ...empty, warning: 'orchestration.db 暂不可读；编排状态统计已降级。' };
  } finally {
    if (db) { try { db.close(); } catch {} }
  }
}

function readReceipts(receiptDir) {
  const md = new Map();
  const json = new Map();
  let names = [];
  try { names = fs.readdirSync(receiptDir); } catch { return { md, json, invalid: [], orphans: 0 }; }
  for (const name of names) {
    const full = path.join(receiptDir, name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile()) continue;
    if (name.toLowerCase().endsWith('.md')) {
      md.set(name.slice(0, -3), { name, bytes: stat.size, mtime: isoNow(stat.mtimeMs) });
      continue;
    }
    if (!name.toLowerCase().endsWith('.json')) continue;
    const codeFromName = name.slice(0, -5);
    try {
      const value = JSON.parse(fs.readFileSync(full, 'utf8'));
      const required = ['receipt_code', 'from', 'to', 'state', 'exit', 'finished_at'];
      const valid = value && typeof value === 'object'
        && required.every((k) => value[k] !== undefined && value[k] !== null)
        && !Number.isNaN(Number(value.exit))
        && !Number.isNaN(Number(value.finished_at));
      const code = String(value?.receipt_code || codeFromName);
      json.set(code, {
        exists: true,
        valid,
        schema_version: value?.schema_version ?? null,
        state: typeof value?.state === 'string' ? value.state : null,
        derived_state: typeof value?.derived_state === 'string' ? value.derived_state : null,
        exit: value?.exit !== undefined ? Number(value.exit) : null,
        finished_at: value?.finished_at !== undefined ? Number(value.finished_at) : null,
        bytes: stat.size,
        mtime: isoNow(stat.mtimeMs),
      });
    } catch {
      json.set(codeFromName, { exists: true, valid: false, state: null, derived_state: null, exit: null, finished_at: null, bytes: stat.size, mtime: isoNow(stat.mtimeMs) });
    }
  }
  const invalid = [...json.entries()].filter(([, v]) => !v.valid).map(([code]) => code).slice(0, 10);
  let orphans = 0;
  for (const code of json.keys()) if (!md.has(code)) orphans += 1;
  return { md, json, invalid, orphans };
}

function effectiveState(row, md, json, nowSeconds, staleSeconds) {
  if (row.state === 'done') return md ? 'returned_unverified' : 'done_without_receipt';
  if (row.state === 'failed') return 'failed';
  if (row.state === 'pending' || row.state === 'running') {
    const age = Math.max(0, nowSeconds - row.created_at);
    if (age > staleSeconds) return 'stale_pending';
    return row.state === 'running' ? 'running' : 'pending_or_inflight';
  }
  return row.state || 'unknown';
}

// Read-only, mechanical four-element hint for source-facing receipt reminders. This is a
// prompt/observation aid only: it never validates delivery, edits a receipt or closes a task.
const RECEIPT_ELEMENT_TOKENS = [['conclusion', '结论'], ['evidence', '证据'], ['undone', '未办'], ['boundary', '边界']];
function inspectReceiptFourElements(dir, name) {
  try {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) return { checked: false, missing: [] };
    const fd = fs.openSync(full, 'r');
    let text = '';
    try {
      const buffer = Buffer.alloc(Math.min(stat.size, 128 * 1024));
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      text = buffer.subarray(0, read).toString('utf8');
    } finally { fs.closeSync(fd); }
    return { checked: true, missing: RECEIPT_ELEMENT_TOKENS.filter(([, token]) => !text.includes(token)).map(([key]) => key), truncated: stat.size > 128 * 1024 };
  } catch { return { checked: false, missing: [] }; }
}

const REMINDER_PHASE_LABELS = {
  awaiting_receipt: '待受派方回执',
  receipt_returned: '回执已回传 · 待派发方核对闭环',
  receipt_missing: '缺少可核对回执 · 待派发方核对',
};

/**
 * Derive source-facing reminders from existing dispatch rows + observed receipt files.
 * Nothing is persisted, acknowledged automatically, retried or sent to another session.
 * Pending/running rows stay visible regardless of age; terminal receipts are included only
 * when their last observation falls within reminderWindowSeconds.
 */
function deriveReceiptReminders({ rows, hostRows, receiptSet, receiptDir, hostReceiptDir, nowSeconds, staleSeconds, windowSeconds }) {
  const reminders = [];
  const push = (item) => {
    const phaseLabel = REMINDER_PHASE_LABELS[item.phase];
    reminders.push({ ...item, phase_label: phaseLabel, needs_source_ack: item.phase === 'receipt_returned' || item.phase === 'receipt_missing' });
  };
  for (const row of rows) {
    if (!row.from_code) continue;
    const md = receiptSet.md.get(row.code) || null;
    const json = receiptSet.json.get(row.code) || null;
    const eff = effectiveState(row, md, json, nowSeconds, staleSeconds);
    const waiting = row.state === 'pending' || row.state === 'running';
    const observedAt = Math.max(Number(row.updated_at) || 0, Number(row.created_at) || 0);
    if (!waiting && observedAt < nowSeconds - windowSeconds) continue;
    const receiptAvailable = !!md || !!json?.valid;
    let phase; let severity; let message;
    if (waiting) {
      if (eff === 'stale_pending') { phase = 'awaiting_receipt'; severity = 'overdue'; message = '超过阈值仍未见受派方回执；请派发方核对进展（不自动重试）'; }
      else { phase = 'awaiting_receipt'; severity = 'pending'; message = '受派方执行中，尚未回传回执'; }
    } else if (!receiptAvailable) {
      phase = 'receipt_missing'; severity = 'overdue';
      message = row.state === 'failed' ? '任务失败且未见可核对回执；待派发方核对证据与处置' : '任务已结束但缺少可核对回执；待派发方核对或补证';
    } else {
      phase = 'receipt_returned'; severity = 'action_required';
      message = row.state === 'failed' ? '失败/异常回执已回传，待派发方核对处置' : '回执已回传，等待派发方核对闭环';
    }
    const fourElements = md ? inspectReceiptFourElements(receiptDir, md.name) : { checked: false, missing: [] };
    push({
      id: `legacy:${row.code}`, code: row.code, runtime_kind: 'legacy', source_code: row.from_code, target_code: row.to_code,
      state: row.state, effective_state: eff, phase, severity, message,
      receipt_available: receiptAvailable, receipt_verified: false,
      receipt_kind: md && json?.valid ? 'json+md' : md ? 'md_only' : json?.valid ? 'json_only' : 'none',
      receipt_four_elements: fourElements,
      created_at: row.created_at, updated_at: row.updated_at, age_seconds: Math.max(0, Math.round(nowSeconds - observedAt)),
    });
  }
  for (const row of hostRows) {
    if (!row.from_code) continue;
    const waiting = row.state === 'pending' || row.state === 'running';
    const observedAt = Math.max(Number(row.updated_at) || 0, Number(row.created_at) || 0);
    if (!waiting && observedAt < nowSeconds - windowSeconds) continue;
    const receiptAvailable = row.receipt_md === true;
    let phase; let severity; let message; let receiptVerified = false;
    if (waiting) {
      if (row.effective_state === 'stale_pending') { phase = 'awaiting_receipt'; severity = 'overdue'; message = 'Host 原生执行超过阈值仍未见回执；请派发方核对进展（不自动重试）'; }
      else { phase = 'awaiting_receipt'; severity = 'pending'; message = 'Host 原生执行中，尚未回传签名回执'; }
    } else if (!receiptAvailable) {
      phase = 'receipt_missing'; severity = 'overdue';
      message = row.state === 'failed' ? 'Host 执行失败且未见可核对回执；待派发方核对证据与处置' : 'Host 执行已结束但未见回执文件；待派发方核对或补证';
    } else if (row.verified === true) {
      phase = 'receipt_returned'; severity = 'action_required'; receiptVerified = true;
      message = 'Host 回执已回传且验证通过，等待派发方核对闭环';
    } else if (row.state === 'failed') {
      phase = 'receipt_returned'; severity = 'action_required';
      message = 'Host 失败回执已回传，待派发方核对处置';
    } else {
      phase = 'receipt_returned'; severity = 'action_required';
      message = 'Host 回执已回传但未通过验证，待派发方核对或补证';
    }
    const fourElements = receiptAvailable ? inspectReceiptFourElements(hostReceiptDir, `${row.code}.md`) : { checked: false, missing: [] };
    push({
      id: `host:${row.code}`, code: row.code, runtime_kind: 'dsh-host-bound', source_code: row.from_code, target_code: row.to_code,
      state: row.state, effective_state: row.effective_state, phase, severity, message,
      receipt_available: receiptAvailable, receipt_verified: receiptVerified, receipt_kind: receiptAvailable ? 'md' : 'none',
      receipt_four_elements: fourElements,
      created_at: row.created_at, updated_at: row.updated_at, age_seconds: Math.max(0, Math.round(nowSeconds - observedAt)),
    });
  }
  const weight = (r) => r.phase === 'receipt_returned' ? 0 : r.phase === 'receipt_missing' ? 1 : r.severity === 'overdue' ? 2 : 3;
  reminders.sort((a, b) => weight(a) - weight(b) || (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0) || a.code.localeCompare(b.code));
  return reminders;
}

function bump(obj, key, by = 1) {
  obj[key] = (obj[key] || 0) + by;
}

/**
 * Create a dashboard service bound to one local Chain Launch registry.
 */
export function createDashboard(options = {}) {
  const registryDir = path.resolve(String(options.registryDir || ''));
  if (!options.registryDir) throw new Error('registryDir is required');
  const chainRoot = path.resolve(String(options.chainRoot || path.dirname(registryDir)));
  const boardFile = path.resolve(String(options.boardFile || path.join(registryDir, BOARD_FILENAME)));
  const staleSeconds = Math.max(60, Number(options.staleSeconds) || 1800);
  const reminderWindowSeconds = Math.max(60, Number(options.reminderWindowSeconds) || 7 * 24 * 60 * 60);
  const nowMs = typeof options.now === 'function' ? options.now : () => Date.now();
  const routerDb = path.resolve(String(options.routerDb || path.join(registryDir, 'router.db')));
  const receiptDir = path.resolve(String(options.receiptDir || path.join(registryDir, 'receipts')));
  const hostDispatchDb = path.resolve(String(options.hostDispatchDb || path.join(registryDir, 'host_bound_dispatches.db')));
  const hostReceiptDir = path.resolve(String(options.hostReceiptDir || path.join(registryDir, 'host-bound-receipts')));
  const hostControlFile = path.resolve(String(options.hostControlFile || path.join(registryDir, 'host-runtime', 'worker-control.json')));
  const orchestrationDb = path.resolve(String(options.orchestrationDb || path.join(chainRoot, 'orchestrator', 'orchestration.db')));
  const ledgerCandidates = [
    path.join(path.dirname(chainRoot), '链式启动台账.md'),
    path.join(chainRoot, '链式启动台账.md'),
  ];
  const ledgerFile = path.resolve(String(options.ledgerFile || ledgerCandidates.find((p) => fs.existsSync(p)) || ledgerCandidates[0]));
  const ledgerSealRoot = path.resolve(String(options.sealRoot || path.join(chainRoot, 'ledger-seals')));
  const ledgerSealsPage = Math.max(1, Number(options.ledgerSealsPage) || 1);
  const ledgerSealsPageSize = Math.max(1, Math.min(200, Number(options.ledgerSealsPageSize) || 20));
  const dispatchDir = path.resolve(String(options.dispatchDir || path.join(registryDir, 'dispatches')));
  const registryFile = path.join(registryDir, 'registry.json');
  const rolesFile = path.join(registryDir, 'roles.json');

  function registry() {
    const reg = readJson(registryFile, {});
    const rolesRaw = readJson(rolesFile, {});
    const projects = Array.isArray(reg.projects) ? reg.projects.filter((p) => p && typeof p === 'object' && p.code) : [];
    const sessions = Array.isArray(reg.sessions) ? reg.sessions.filter((s) => s && typeof s === 'object' && s.code) : [];
    const roles = rolesRaw && typeof rolesRaw === 'object' && !Array.isArray(rolesRaw) ? rolesRaw : {};
    return { projects, sessions, roles, activeCodes: Array.isArray(reg.active_codes) ? reg.active_codes : [] };
  }

  function getState() {
    const ms = nowMs();
    const nowSeconds = ms / 1000;
    const nowIso = isoNow(ms);
    const warnings = [];
    const { projects, sessions, roles, activeCodes } = registry();
    const selfRegistrationRead = readSelfRegistrations(registryDir, warnings);
    const selfRegistrations = selfRegistrationRead.registrations;
    const boardRead = readBoardFile(boardFile);
    if (!boardRead.ok) warnings.push(boardRead.error);
    const board = boardRead.board;
    const groupById = new Map(board.groups.map((g) => [g.id, g]));
    const projectByCode = new Map(projects.map((p) => [String(p.code), p]));
    const sessionByCode = new Map(sessions.map((s) => [String(s.code), s]));

    const dbResult = readDispatchRows(routerDb);
    if (dbResult.warning) warnings.push(dbResult.warning);
    const hostResult = readHostDispatchRows(hostDispatchDb, hostReceiptDir, nowSeconds, staleSeconds);
    if (hostResult.warning) warnings.push(hostResult.warning);
    const hostRows = hostResult.rows;
    const hostRuntime = readHostRuntimeControl(hostControlFile, ms);
    const orchestration = readOrchestrationSummary(orchestrationDb);
    if (orchestration.warning) warnings.push(orchestration.warning);
    const receiptSet = readReceipts(receiptDir);
    if (receiptSet.invalid.length) warnings.push(`有 ${receiptSet.invalid.length} 个结构化回执无法解析或缺少必填字段。`);
    const rows = dbResult.rows;
    const effectiveCounts = {};
    const rawCounts = {};
    let active = 0;
    let stale = 0;
    let failed = 0;
    let done = 0;
    let mdRows = 0;
    let jsonRows = 0;
    let invalidJsonRows = 0;
    let legacyUnboundRows = 0;
    let boundDispatchRows = 0;
    let attestedDispatchRows = 0;
    for (const row of rows) {
      bump(rawCounts, row.state || 'unknown');
      const md = receiptSet.md.has(row.code);
      const json = receiptSet.json.get(row.code) || null;
      const eff = effectiveState(row, md, json, nowSeconds, staleSeconds);
      bump(effectiveCounts, eff);
      if (row.state === 'done') done += 1;
      if (row.state === 'failed') failed += 1;
      if (!row.capability_envelope_id) legacyUnboundRows += 1;
      else {
        boundDispatchRows += 1;
        if (row.capability_attestation_ok === 1) attestedDispatchRows += 1;
      }
      if (row.state === 'pending' || row.state === 'running') {
        if (eff === 'stale_pending') stale += 1;
        else active += 1;
      }
      if (md) mdRows += 1;
      if (json?.exists) {
        jsonRows += 1;
        if (!json.valid) invalidJsonRows += 1;
      }
    }
    let doneWithoutReceipt = effectiveCounts.done_without_receipt || 0;
    if (doneWithoutReceipt) warnings.push(`有 ${doneWithoutReceipt} 条完成记录缺少兼容的 .md 回执。`);
    if (legacyUnboundRows) warnings.push(`历史派发 ${legacyUnboundRows} 条为 legacy unbound：发生于受派能力绑定整改前，无目标能力指纹/运行证明，仅作旧证据，不计为已继承受派会话能力。`);

    const recentDispatches = rows.slice(0, 15).map((row) => {
      const md = receiptSet.md.get(row.code) || null;
      const json = receiptSet.json.get(row.code) || null;
      const eff = effectiveState(row, md, json, nowSeconds, staleSeconds);
      return {
        serial: row.serial,
        code: row.code,
        from_code: row.from_code,
        to_code: row.to_code,
        state: row.state,
        effective_state: eff,
        created_at: row.created_at,
        updated_at: row.updated_at,
        age_seconds: Math.max(0, Math.round(nowSeconds - row.created_at)),
        duration_seconds: Math.max(0, Math.round((row.updated_at || row.created_at) - row.created_at)),
        result_chars: row.result_chars,
        receipt_md: !!md,
        receipt_json: !!json?.exists,
        receipt_json_valid: !!json?.valid,
        capability_envelope_id: row.capability_envelope_id,
        capability_attestation_ok: row.capability_envelope_id ? row.capability_attestation_ok === 1 : null,
        receipt_json_schema: json?.schema_version ?? null,
      };
    });

    const allReceiptReminders = deriveReceiptReminders({
      rows, hostRows, receiptSet, receiptDir, hostReceiptDir,
      nowSeconds, staleSeconds, windowSeconds: reminderWindowSeconds,
    });
    const receiptReminders = allReceiptReminders.slice(0, 50);
    const receiptReminderSummary = {
      total: allReceiptReminders.length,
      displayed: receiptReminders.length,
      awaiting_receipt: allReceiptReminders.filter((r) => r.phase === 'awaiting_receipt').length,
      awaiting_overdue: allReceiptReminders.filter((r) => r.phase === 'awaiting_receipt' && r.severity === 'overdue').length,
      receipt_returned: allReceiptReminders.filter((r) => r.phase === 'receipt_returned').length,
      receipt_missing: allReceiptReminders.filter((r) => r.phase === 'receipt_missing').length,
      window_seconds: reminderWindowSeconds,
      read_only: true, persisted: false, auto_acknowledged: false,
    };

    const registryTitle = (code, role) => sessionByCode.get(code)?.title || role?.main_task || code;
    const selfRegistrationView = (record) => record ? { display_name: record.display_name, responsibility: record.responsibility, functions: [...record.functions], projects: [...record.projects], updated_at: record.updated_at, registration_kind: 'self-declared' } : null;
    // Single source of truth for project membership projection used by both the registry pool and board participants.
    const projectProjection = (code, role, legacyHint = null) => {
      const legacyProjectCode = legacyHint || role?.project || null;
      const selfRegistration = selfRegistrations.get(String(code).toUpperCase()) || null;
      // Self-registration replaces legacy single-project metadata. An empty declaration means no project membership.
      const projectCodes = selfRegistration ? [...selfRegistration.projects] : (legacyProjectCode ? [legacyProjectCode] : []);
      const projectCode = projectCodes[0] || null;
      const projectNames = Object.fromEntries(projectCodes.map((project) => [project, projectByCode.get(String(project))?.name || project]));
      return {
        project: projectCode,
        project_name: projectCode ? (projectNames[projectCode] || projectCode) : (selfRegistration ? '未归属项目' : '未分组'),
        projects: projectCodes,
        project_names: projectNames,
        legacy_project: legacyProjectCode,
        self_registered: !!selfRegistration,
        self_registration: selfRegistrationView(selfRegistration),
        display_name: selfRegistration?.display_name || '',
        responsibility: selfRegistration?.responsibility || '',
        functions: selfRegistration ? [...selfRegistration.functions] : [],
      };
    };
    const participants = board.participants.map((p) => {
      const group = groupById.get(p.group_id) || board.groups[0];
      const groupDef = COLLAB_MODES[group.mode] || COLLAB_MODES[DEFAULT_COLLAB_MODE];
      const role = roles[p.code] || null;
      const projectView = projectProjection(p.code, role, p.project || null);
      const own = rows.filter((r) => r.code === p.code || r.from_code === p.code || r.to_code === p.code);
      const ownHost = hostRows.filter((r) => r.code === p.code || r.from_code === p.code || r.to_code === p.code);
      const sourceReminders = allReceiptReminders.filter((r) => r.source_code === p.code);
      let lastAt = null;
      let lastState = null;
      let activeCount = 0;
      let staleCount = 0;
      let failedCount = 0;
      let doneCount = 0;
      for (const r of own) {
        const at = Math.max(r.updated_at || 0, r.created_at || 0);
        if (at > (lastAt || 0)) { lastAt = at; lastState = r.state; }
        if (r.state === 'pending' || r.state === 'running') {
          if (effectiveState(r, receiptSet.md.has(r.code), receiptSet.json.get(r.code) || null, nowSeconds, staleSeconds) === 'stale_pending') staleCount += 1;
          else activeCount += 1;
        }
        if (r.state === 'failed') failedCount += 1;
        if (r.state === 'done') doneCount += 1;
      }
      let hostLastAt = null;
      let hostLastState = null;
      let hostVerified = 0;
      let hostFailed = 0;
      let hostActive = 0;
      for (const r of ownHost) {
        const at = Math.max(r.updated_at || 0, r.created_at || 0);
        if (at > (hostLastAt || 0)) { hostLastAt = at; hostLastState = r.effective_state; }
        if (at > (lastAt || 0)) { lastAt = at; lastState = r.effective_state; }
        if (r.effective_state === 'verified') { hostVerified += 1; doneCount += 1; }
        else if (r.state === 'failed') { hostFailed += 1; failedCount += 1; }
        else if (r.state === 'pending' || r.state === 'running') {
          hostActive += 1;
          if (r.effective_state === 'stale_pending') staleCount += 1; else activeCount += 1;
        }
      }
      return {
        ...p,
        registered: !!role && !role.link_only,
        registered_status: role ? (role.link_only ? 'link_only' : (role.status || 'executable')) : 'not_registered',
        title: p.title || (role ? registryTitle(p.code, role) : p.code),
        ...projectView,
        main_task: role?.main_task || '',
        boundary: role?.boundary || '',
        group_name: group.name,
        group_mode: group.mode,
        group_mode_label: groupDef.label,
        is_center: group.center_id === p.id,
        stats: {
          total: own.length + ownHost.length,
          as_source: own.filter((r) => r.from_code === p.code).length + ownHost.filter((r) => r.from_code === p.code).length,
          as_target: own.filter((r) => r.to_code === p.code).length + ownHost.filter((r) => r.to_code === p.code).length,
          as_temp_session: own.filter((r) => r.code === p.code).length,
          active: activeCount,
          stale: staleCount,
          failed: failedCount,
          done: doneCount,
          last_at: lastAt,
          last_state: lastState,
          host_total: ownHost.length,
          host_verified: hostVerified,
          host_failed: hostFailed,
          host_active: hostActive,
          host_last_at: hostLastAt,
          host_last_state: hostLastState,
          awaiting_receipt: sourceReminders.filter((r) => r.phase === 'awaiting_receipt').length,
          receipt_review: sourceReminders.filter((r) => r.phase === 'receipt_returned' || r.phase === 'receipt_missing').length,
        },
      };
    });

    const pool = Object.entries(roles).map(([code, role]) => {
      const status = role?.link_only ? 'link_only' : (role?.status || 'executable');
      const projectView = projectProjection(code, role);
      // Execution capability is bound separately, per target session. A board
      // entry or registered role is visibility only and never implies dispatchability.
      let capabilityBound = false;
      let capabilityEnvelope = null;
      try {
        const envelope = JSON.parse(fs.readFileSync(path.join(registryDir, 'capability-envelopes', `${code}.json`), 'utf8'));
        if (envelope?.schema_version === 1 && envelope?.status === 'bound' && envelope?.target_code === code && envelope?.runtime?.kind === 'dsh-headless-bound') {
          capabilityBound = true;
          capabilityEnvelope = { id: envelope.envelope_id || null, revision: envelope.revision ?? null, model: envelope.model?.model || null, profile: envelope.runtime?.profile || null };
        } else if (envelope?.schema_version === 2 && envelope?.status === 'bound' && envelope?.target_code === code && envelope?.runtime?.kind === 'dsh-host-bound') {
          capabilityBound = true;
          const rawPolicy = envelope.runtime?.read_policy;
          const readPolicy = rawPolicy && typeof rawPolicy === 'object' && !Array.isArray(rawPolicy) ? {
            allowed_extensions: Array.isArray(rawPolicy.allowed_extensions) ? rawPolicy.allowed_extensions.filter((x) => typeof x === 'string').slice(0, 20) : [],
            max_file_bytes: Number.isSafeInteger(rawPolicy.max_file_bytes) ? rawPolicy.max_file_bytes : null,
            max_total_read_bytes: Number.isSafeInteger(rawPolicy.max_total_read_bytes) ? rawPolicy.max_total_read_bytes : null,
            max_tool_calls: Number.isSafeInteger(rawPolicy.max_tool_calls) ? rawPolicy.max_tool_calls : null,
          } : null;
          capabilityEnvelope = {
            id: envelope.envelope_id || null, revision: envelope.revision ?? null,
            model: envelope.model?.model || null, provider: envelope.model?.provider || null,
            profile: envelope.runtime?.agent_preset || null, runtime_kind: 'dsh-host-bound',
            permission_mode: envelope.runtime?.permission_mode || null, approval_policy: envelope.runtime?.approval_policy || null,
            allowed_tools: Array.isArray(envelope.runtime?.allowed_tools) ? envelope.runtime.allowed_tools.filter((x) => typeof x === 'string') : [],
            timeout_seconds: envelope.runtime?.timeout_seconds ?? null,
            read_policy: readPolicy,
          };
        }
      } catch {}
      return {
        code,
        ...projectView,
        title: registryTitle(code, role),
        main_task: role?.main_task || '',
        boundary: role?.boundary || '',
        status,
        active: activeCodes.includes(code),
        selectable: status !== 'archived' && !role?.link_only,
        dispatch_eligible: status !== 'archived' && !role?.link_only,
        observer_addable: !!role?.link_only && status !== 'archived',
        link_only: !!role?.link_only,
        capability_bound: capabilityBound,
        capability_envelope: capabilityEnvelope,
        capability_runtime_kind: capabilityEnvelope ? (capabilityEnvelope.runtime_kind || 'dsh-headless-bound') : null,
      };
    }).sort((a, b) => a.code.localeCompare(b.code));
    const eligiblePool = pool.filter((r) => r.selectable);
    const boundPool = eligiblePool.filter((r) => r.capability_bound);
    const hostBoundPool = boundPool.filter((r) => r.capability_runtime_kind === 'dsh-host-bound');
    if (eligiblePool.length && boundPool.length < eligiblePool.length) {
      warnings.push(`受派会话执行能力绑定 ${boundPool.length}/${eligiblePool.length}：未绑定的受派目标已禁止实际派发（fail-closed，不回退通用 headless）。`);
    }

    const jsonValid = [...receiptSet.json.values()].filter((v) => v.valid).length;
    const jsonTotal = receiptSet.json.size;
    const mdOnly = [...receiptSet.md.keys()].filter((code) => !receiptSet.json.get(code)?.valid).length;
    const ledgerRead = readLedgerWithSeals(ledgerFile, ms, { sealRoot: ledgerSealRoot, page: ledgerSealsPage, pageSize: ledgerSealsPageSize });
    const ledger = ledgerRead.ledger;
    const groups = board.groups.map((group) => {
      const modeDef = COLLAB_MODES[group.mode] || COLLAB_MODES[DEFAULT_COLLAB_MODE];
      const members = participants.filter((p) => p.group_id === group.id);
      const center = group.center_id ? members.find((p) => p.id === group.center_id) || null : null;
      const groupWarnings = [];
      if (!group.center_id && modeDef.requires_center) groupWarnings.push(`协作分组「${group.name}」采用「${modeDef.label}」但尚未指定协同中心。`);
      else if (group.center_id && !center) groupWarnings.push(`协作分组「${group.name}」的原协同中心已不在此分组，请重新指定。`);
      else if (center && !center.enabled) groupWarnings.push(`协作分组「${group.name}」的协同中心 ${center.code} 已暂停关注，请启用或改选。`);
      else if (center && center.kind === 'observer') groupWarnings.push(`协作分组「${group.name}」的协同中心 ${center.code} 是观察员，不能担任中心。`);
      for (const w of groupWarnings) warnings.push(w);
      return {
        id: group.id,
        name: group.name,
        mode: modeDef.id,
        label: modeDef.label,
        tagline: modeDef.tagline,
        description: modeDef.description,
        authority: modeDef.authority,
        direct_peers: modeDef.direct_peers,
        escalation: modeDef.escalation,
        context_policy: modeDef.context_policy,
        context_default: modeDef.context_default,
        context_on_demand: modeDef.context_on_demand,
        context_reference_only: modeDef.context_reference_only,
        requires_center: modeDef.requires_center,
        center_id: group.center_id,
        center_participant_id: center?.id || null,
        center_code: center?.code || null,
        center_title: center?.title || null,
        center_valid: !group.center_id ? !modeDef.requires_center : !!(center && center.enabled && center.kind !== 'observer'),
        members: members.map((p) => ({ id: p.id, code: p.code, title: p.title, kind: p.kind, enabled: p.enabled, is_center: group.center_id === p.id })),
        member_count: members.length,
        enabled_count: members.filter((p) => p.enabled).length,
        created_at: group.created_at || null,
        updated_at: group.updated_at || null,
        warnings: groupWarnings,
      };
    });

    return {
      ok: true,
      generated_at: nowIso,
      stale_seconds: staleSeconds,
      board: {
        file: path.basename(boardFile),
        exists: boardRead.exists,
        updated_at: board.updated_at,
        participants,
      },
      groups,
      collaboration_modes: Object.values(COLLAB_MODES),
      context_levels: CONTEXT_LEVELS,
      context_audit: ledger.context_audit,
      ledger_seals: ledgerRead.ledger_seals,
      registry: {
        projects: projects.map((p) => ({ code: p.code, name: p.name || p.code })),
        pool,
        self_registrations: [...selfRegistrations.values()].map((record) => ({ session_code: record.session_code, display_name: record.display_name, responsibility: record.responsibility, functions: [...record.functions], projects: [...record.projects], registration_kind: record.registration_kind, updated_at: record.updated_at })),
        self_registration_invalid: selfRegistrationRead.invalid,
      },
      summary: {
        dispatch_total: rows.length,
        raw_states: rawCounts,
        effective_states: effectiveCounts,
        done,
        failed,
        active,
        stale,
        done_without_receipt: doneWithoutReceipt,
        rows_with_md_receipt: mdRows,
        rows_with_json_receipt: jsonRows,
        rows_with_invalid_json: invalidJsonRows,
      },
      receipts: {
        md_total: receiptSet.md.size,
        json_total: jsonTotal,
        json_valid: jsonValid,
        md_only: mdOnly,
        invalid_json: receiptSet.invalid,
        orphan_json: receiptSet.orphans,
      },
      ledger,
      queue: readQueue(chainRoot),
      recent_dispatches: recentDispatches,
      receipt_reminders: receiptReminders,
      receipt_reminders_summary: receiptReminderSummary,
      warnings,
      execution_bindings: {
        eligible_targets: eligiblePool.length, bound_targets: boundPool.length, unbound_targets: eligiblePool.length - boundPool.length,
        legacy_unbound_dispatch_rows: legacyUnboundRows, bound_dispatch_rows: boundDispatchRows, attested_dispatch_rows: attestedDispatchRows,
        host_bound_targets: hostBoundPool.length, host_bound_dispatch_rows: hostResult.summary.total,
        host_verified_dispatch_rows: hostResult.summary.verified, host_failed_dispatch_rows: hostResult.summary.failed,
      },
      host_execution: {
        available: hostResult.available,
        runtime_kind: 'dsh-host-bound',
        source_db: 'host_bound_dispatches.db',
        summary: hostResult.summary,
        rows: hostRows.slice(0, 15),
        worker: hostRuntime,
      },
      orchestration: {
        available: orchestration.available, source_db: 'orchestrator/orchestration.db',
        total_plans: orchestration.total_plans, states: orchestration.states,
        total_attempts: orchestration.total_attempts, verified_attempts: orchestration.verified_attempts, rejected_attempts: orchestration.rejected_attempts,
        recent_plans: orchestration.recent_plans, read_only: true,
      },
      staleSeconds,
    };
  }

  function applyAction(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DashboardError('invalid_action', '请求格式不正确。');
    const action = cleanText(input.action, 40);
    const ms = nowMs();
    const nowIso = isoNow(ms);
    const read = readBoardFile(boardFile);
    if (!read.ok) throw new DashboardError('board_corrupt', read.error, 409);
    const board = read.board;
    const participants = board.participants;
    const groups = board.groups;
    let changed = null;
    const groupForNewParticipant = (requested) => {
      const id = requested === undefined || requested === null || requested === '' ? groups[0].id : String(requested);
      if (!validGroupId(id) || !groups.some((g) => g.id === id)) throw new DashboardError('group_not_found', '指定的协作分组不存在。', 404);
      return id;
    };
    const assertUniqueGroupName = (name, exceptId = null) => {
      if (!name) throw new DashboardError('invalid_group_name', '协作分组名称不能为空。');
      if (groups.some((g) => g.id !== exceptId && g.name.toLowerCase() === name.toLowerCase())) throw new DashboardError('group_name_exists', '已有同名协作分组，请换一个名称。', 409);
    };

    if (action === 'add_registry') {
      const code = cleanText(input.code, 40);
      const { roles } = registry();
      const role = roles[code];
      if (!role) throw new DashboardError('role_not_found', '没有找到这个登记角色。', 404);
      if (role.status === 'archived') throw new DashboardError('role_not_selectable', '已归档角色不能加入看板。', 409);
      if (role.link_only && input.kind !== undefined && input.kind !== 'observer') throw new DashboardError('role_link_only_observer_only', '仅链接角色只能作为观察员加入，不可派发或作为执行参与方。', 409);
      if (participants.some((p) => p.code.toLowerCase() === code.toLowerCase())) throw new DashboardError('participant_exists', '这个会话已经在看板中。', 409);
      if (participants.length >= MAX_PARTICIPANTS) throw new DashboardError('board_full', `看板最多保存 ${MAX_PARTICIPANTS} 个参与会话。`, 409);
      changed = {
        id: `p_${randomUUID()}`,
        code,
        source: 'registry',
        kind: role.link_only ? 'observer' : (KINDS.has(input.kind) ? input.kind : 'both'),
        enabled: true,
        title: '',
        project: '',
        tags: normalizeTags(input.tags),
        note: cleanText(input.note, 500, true),
        added_at: nowIso,
        updated_at: nowIso,
        group_id: groupForNewParticipant(input.group_id),
      };
      participants.push(changed);
    } else if (action === 'add_manual') {
      const code = cleanText(input.code, 40);
      if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{1,39}$/u.test(code)) throw new DashboardError('invalid_code', '会话代号需为 2–40 个字母、数字、点、短横线或下划线，不能含空格。');
      if (participants.some((p) => p.code.toLowerCase() === code.toLowerCase())) throw new DashboardError('participant_exists', '这个会话已经在看板中。', 409);
      if (participants.length >= MAX_PARTICIPANTS) throw new DashboardError('board_full', `看板最多保存 ${MAX_PARTICIPANTS} 个参与会话。`, 409);
      changed = {
        id: `p_${randomUUID()}`,
        code,
        source: 'manual',
        kind: KINDS.has(input.kind) ? input.kind : 'target',
        enabled: input.enabled !== false,
        title: cleanText(input.title, 80) || code,
        project: cleanText(input.project, 32),
        tags: normalizeTags(input.tags),
        note: cleanText(input.note, 500, true),
        added_at: nowIso,
        updated_at: nowIso,
        group_id: groupForNewParticipant(input.group_id),
      };
      participants.push(changed);
    } else if (action === 'update') {
      const id = String(input.id || '');
      const index = participants.findIndex((p) => p.id === id);
      if (index < 0) throw new DashboardError('participant_not_found', '没有找到这个看板条目。', 404);
      const current = participants[index];
      if (input.kind !== undefined && !KINDS.has(input.kind)) throw new DashboardError('invalid_kind', '参与方式不在允许范围内。');
      let nextGroupId = current.group_id;
      if (input.group_id !== undefined) {
        nextGroupId = String(input.group_id);
        if (!validGroupId(nextGroupId) || !groups.some((g) => g.id === nextGroupId)) throw new DashboardError('group_not_found', '指定的协作分组不存在。', 404);
      }
      const next = {
        ...current,
        kind: input.kind !== undefined ? input.kind : current.kind,
        enabled: input.enabled !== undefined ? input.enabled === true : current.enabled,
        tags: input.tags !== undefined ? normalizeTags(input.tags) : current.tags,
        note: input.note !== undefined ? cleanText(input.note, 500, true) : current.note,
        group_id: nextGroupId,
        updated_at: nowIso,
      };
      if (nextGroupId !== current.group_id) {
        const oldGroup = groups.find((g) => g.id === current.group_id);
        if (oldGroup && oldGroup.center_id === current.id) { oldGroup.center_id = null; oldGroup.updated_at = nowIso; }
      }
      participants[index] = next;
      changed = next;
    } else if (action === 'remove') {
      const id = String(input.id || '');
      const index = participants.findIndex((p) => p.id === id);
      if (index < 0) throw new DashboardError('participant_not_found', '没有找到这个看板条目。', 404);
      changed = participants.splice(index, 1)[0];
      const oldGroup = groups.find((g) => g.id === changed.group_id);
      if (oldGroup && oldGroup.center_id === changed.id) { oldGroup.center_id = null; oldGroup.updated_at = nowIso; }
    } else if (action === 'add_group') {
      if (groups.length >= MAX_GROUPS) throw new DashboardError('group_limit', `看板最多保存 ${MAX_GROUPS} 个协作分组。`, 409);
      const name = cleanText(input.name, 40);
      assertUniqueGroupName(name);
      const mode = input.mode === undefined ? 'decentralized' : cleanText(input.mode, 40);
      const def = COLLAB_MODES[mode];
      if (!def) throw new DashboardError('invalid_mode', '不支持的协同模式。');
      if (def.requires_center) throw new DashboardError('center_required', `新建分组时还没有成员，不能直接采用需要中心的「${def.label}」；请先以联邦自治/去中心协同创建，邀请成员入组后再切换模式并指定中心。`, 409);
      const group = { id: `g_${randomUUID()}`, name, mode, center_id: null, created_at: nowIso, updated_at: nowIso };
      groups.push(group);
      changed = group;
    } else if (action === 'update_group') {
      const group = groups.find((g) => g.id === String(input.id || ''));
      if (!group) throw new DashboardError('group_not_found', '没有找到这个协作分组。', 404);
      const def = COLLAB_MODES[group.mode] || COLLAB_MODES[DEFAULT_COLLAB_MODE];
      const touchesCollaboration = input.mode !== undefined || input.center_id !== undefined;
      let nextName = group.name;
      if (input.name !== undefined) {
        nextName = cleanText(input.name, 40);
        assertUniqueGroupName(nextName, group.id);
      }
      let nextMode = group.mode;
      let nextDef = def;
      if (input.mode !== undefined) {
        nextMode = cleanText(input.mode, 40);
        if (!COLLAB_MODES[nextMode]) throw new DashboardError('invalid_mode', '不支持的协同模式。');
        nextDef = COLLAB_MODES[nextMode];
      }
      let nextCenterId = input.center_id === undefined ? group.center_id : input.center_id;
      if (nextCenterId === '' || nextCenterId === undefined) nextCenterId = null;
      if (nextCenterId !== null && touchesCollaboration) {
        if (!validId(nextCenterId)) throw new DashboardError('center_not_found', '指定的协同中心不存在于此分组中。', 404);
        const center = participants.find((p) => p.id === nextCenterId && p.group_id === group.id);
        if (!center) throw new DashboardError('center_not_in_group', '协同中心必须是该协作分组内的会话。', 404);
        if (!center.enabled) throw new DashboardError('center_disabled', '协同中心必须处于启用关注状态。', 409);
        if (center.kind === 'observer') throw new DashboardError('center_is_observer', '观察员不能担任协同中心，请选择发起/承接/综合参与会话。', 409);
      }
      if (touchesCollaboration && nextDef.requires_center && !nextCenterId) throw new DashboardError('center_required', `协同模式「${nextDef.label}」需要在分组「${group.name}」内指定一个启用的协同中心。`, 409);
      group.name = nextName;
      group.mode = nextMode;
      if (touchesCollaboration) group.center_id = nextCenterId;
      group.updated_at = nowIso;
      changed = group;
    } else if (action === 'remove_group') {
      const index = groups.findIndex((g) => g.id === String(input.id || ''));
      if (index < 0) throw new DashboardError('group_not_found', '没有找到这个协作分组。', 404);
      if (groups.length <= 1) throw new DashboardError('last_group', '至少保留一个协作分组。', 409);
      const members = participants.filter((p) => p.group_id === groups[index].id);
      if (members.length > 0) throw new DashboardError('group_not_empty', `分组「${groups[index].name}」还有 ${members.length} 个会话；请先把它们改到其他分组。`, 409);
      changed = groups.splice(index, 1)[0];
    } else {
      throw new DashboardError('unknown_action', '不支持的看板操作。');
    }

    const nextBoard = { schema_version: BOARD_SCHEMA_VERSION, updated_at: nowIso, groups, participants };
    saveBoardFile(boardFile, nextBoard);
    return { ok: true, changed_id: changed?.id || null, state: getState() };
  }

  return { registryDir, boardFile, getState, applyAction, maxBodyBytes: MAX_BODY_BYTES };
}

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(text);
}

async function readJsonBody(req, limit) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new DashboardError('body_too_large', '请求内容过大。', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > limit) throw new DashboardError('body_too_large', '请求内容过大。', 413);
    chunks.push(buf);
  }
  const type = String(req.headers?.['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (type !== 'application/json') throw new DashboardError('unsupported_media_type', '请求格式需为 application/json。', 415);
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch {
    throw new DashboardError('invalid_json', '请求内容不是合法 JSON。');
  }
}

export const DASHBOARD_API_PREFIX = '/chain-launch-dashboard/api';

/**
 * Register two named Host routes. Both keep the WebServer's default
 * authenticated-owner admission; nothing here is an anonymous route.
 */
export function registerDashboardRoutes(webServer, dashboard, prefix = DASHBOARD_API_PREFIX) {
  const stateHandler = (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: '仅支持 GET。' } }, { allow: 'GET, HEAD' });
    try {
      const state = dashboard.getState();
      if (req.method === 'HEAD') { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); return res.end(); }
      return sendJson(res, 200, state);
    } catch {
      return sendJson(res, 500, { ok: false, error: { code: 'state_failed', message: '看板状态读取失败。' } });
    }
  };
  const actionHandler = async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: '仅支持 POST。' } }, { allow: 'POST' });
    try {
      const body = await readJsonBody(req, dashboard.maxBodyBytes);
      return sendJson(res, 200, dashboard.applyAction(body));
    } catch (error) {
      if (error instanceof DashboardError) return sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
      return sendJson(res, 500, { ok: false, error: { code: 'action_failed', message: '看板操作失败，原文件保持不变。' } });
    }
  };
  const disposers = [
    webServer.register({ kind: 'exact', path: `${prefix}/state`, handler: stateHandler }),
    webServer.register({ kind: 'exact', path: `${prefix}/action`, handler: actionHandler }),
  ];
  return () => {
    for (const dispose of disposers.reverse()) {
      try { if (typeof dispose === 'function') dispose(); } catch {}
    }
  };
}
