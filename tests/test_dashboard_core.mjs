import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../plugin/dashboard-core.js');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function makeFixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-dashboard-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const reg = path.join(tmp, 'registry');
  fs.mkdirSync(path.join(reg, 'receipts'), { recursive: true });
  fs.mkdirSync(path.join(reg, 'dispatches'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'router', 'requests', 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'router', 'requests', 'processing'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'router', 'requests', 'inbox', 'REQ-1.json'), '{}');
  fs.writeFileSync(path.join(tmp, 'router', 'requests', 'inbox', 'REQ-2.json'), '{}');
  fs.writeFileSync(path.join(tmp, 'router', 'requests', 'inbox', 'REQ-3.result.json'), '{}');
  fs.writeFileSync(path.join(tmp, 'router', 'requests', 'processing', 'REQ-4.json'), '{}');
  fs.writeFileSync(path.join(reg, 'registry.json'), JSON.stringify({
    projects: [{ code: 'P01', name: 'Alpha', path: 'D:/PRIVATE/PATH' }, { code: 'P02', name: 'Beta', path: 'D:/PRIVATE/PATH2' }],
    sessions: [
      { code: 'P01-S04', project_code: 'P01', id: 'session-example-fixture-0001', title: 'Maintenance', link_only: false },
      { code: 'P02-S02', project_code: 'P02', id: 'session-example-fixture-0002', title: 'Beta worker', link_only: false },
    ],
    active_codes: ['P01-S04'],
  }));
  const roles = {
    'P01-S04': { project: 'P01', status: 'executable', main_task: '维护', keywords: ['SECRET_KEYWORD'], boundary: '不改别的项目' },
    'P02-S02': { project: 'P02', status: 'executable', main_task: '承接任务', keywords: [], boundary: '只读优先' },
    'P03-S03': { project: 'P01', status: 'archived', main_task: '旧角色', keywords: [], boundary: '' },
  };
  fs.writeFileSync(path.join(reg, 'roles.json'), JSON.stringify(roles));
  const nowSec = 1797425000;
  const db = new DatabaseSync(path.join(reg, 'router.db'));
  db.exec(`CREATE TABLE dispatches(serial INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, from_code TEXT, to_code TEXT, task TEXT, state TEXT, result TEXT, log TEXT, created_at REAL, updated_at REAL)`);
  const insert = db.prepare('INSERT INTO dispatches(code,from_code,to_code,task,state,result,log,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)');
  const rows = [
    ['P01-S04-001-P02-S02', 'P01-S04', 'P02-S02', 'done', 500, 60],
    ['P01-S04-002-P02-S02', 'P01-S04', 'P02-S02', 'done', 480, 55],
    ['P02-S02-003-P01-S04', 'P02-S02', 'P01-S04', 'done', 470, 50],
    ['P02-S02-004-P01-S04', 'P02-S02', 'P01-S04', 'failed', 460, 45],
    ['P02-S02-005-P01-S04', 'P02-S02', 'P01-S04', 'pending', 20, 20],
    ['P01-S04-006-P02-S02', 'P01-S04', 'P02-S02', 'running', 3600, 3500],
    ['P01-S04-007-P02-S02', 'P01-S04', 'P02-S02', 'dryrun', 1000, 990],
    ['P02-S02-008-P01-S04', 'P02-S02', 'P01-S04', 'running', 30, 10],
  ];
  for (const [code, from, to, state, ageCreated, ageUpdated] of rows) {
    insert.run(code, from, to, 'SECRET_TASK_TEXT ' + code, state, 'SECRET_RESULT_TEXT ' + code, 'SECRET_LOG_TEXT', nowSec - ageCreated, nowSec - ageUpdated);
  }
  db.close();
  const receiptJson = (code, state, derived, exit) => JSON.stringify({
    schema_version: '1', receipt_code: code, from: 'P01-S04', to: 'P02-S02', state, derived_state: derived,
    exit, started_at: nowSec - 500, finished_at: nowSec - 60, result_chars: 10, result_summary: 'SECRET_RESULT_SUMMARY',
    dispatch_file: 'D:/PRIVATE/dispatch.md', receipt_file: 'D:/PRIVATE/receipt.md', detail_path: 'D:/PRIVATE/receipt.md',
  });
  const md = (name) => fs.writeFileSync(path.join(reg, 'receipts', name + '.md'), '# RECEIPT\nSECRET_RECEIPT_BODY\n');
  md('P01-S04-001-P02-S02');
  fs.writeFileSync(path.join(reg, 'receipts', 'P01-S04-001-P02-S02.json'), receiptJson('P01-S04-001-P02-S02', 'done', 'returned_unverified', 0));
  md('P01-S04-002-P02-S02');
  md('P02-S02-004-P01-S04');
  fs.writeFileSync(path.join(reg, 'receipts', 'P02-S02-004-P01-S04.json'), '{not-json');
  const ledger = [
    '# 链式启动台账', '',
    '| 链 | 跳 | 派发件 | 承接方 | 状态 | 判据／证据 | 复检点 | 驱动方式 |',
    '|---|---|---|---|---|---|---|---|',
    '| C-AUTO | 1 | TRIGGER P01-S04-001-P02-S02 | P02-S02 | 待回流 | SECRET_LEDGER_TASK | cp | router |',
    '| C-AUTO | 1 | RECEIPT P01-S04-001-P02-S02 | P01-S04-001-P02-S02 | 已回流 | note | cp | router |',
    '| C-AUTO | 2 | RECEIPT B | P02-S02 | 已升级 | note | cp | router |',
    '| C-AUTO | 3 | RECEIPT C | P02-S02 | 已闭环（原：待回流） | note | cp | router |',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(tmp, '链式启动台账.md'), ledger);
  return { tmp, reg, nowMs: nowSec * 1000, rolesHash: sha256(path.join(reg, 'roles.json')), dbHash: sha256(path.join(reg, 'router.db')), ledgerHash: sha256(path.join(tmp, '链式启动台账.md')) };
}

test('dashboard aggregates read-only state without leaking task/result/log or internal IDs', async (t) => {
  const f = makeFixture(t);
  const { createDashboard } = await import(pathToFileURL(CORE).href);
  const d = createDashboard({ registryDir: f.reg, staleSeconds: 1800, now: () => f.nowMs });
  const s = d.getState();
  assert.equal(s.ok, true);
  assert.equal(s.board.participants.length, 0);
  assert.equal(s.registry.pool.length, 3);
  assert.equal(s.registry.pool.find((r) => r.code === 'P03-S03').selectable, false);
  assert.equal(s.summary.dispatch_total, 8);
  assert.equal(s.summary.done, 3);
  assert.equal(s.summary.failed, 1);
  assert.equal(s.summary.active, 2);
  assert.equal(s.summary.stale, 1);
  assert.equal(s.summary.done_without_receipt, 1);
  assert.deepEqual(s.summary.effective_states, {
    returned_unverified: 2, failed: 1, pending_or_inflight: 1, stale_pending: 1, dryrun: 1, done_without_receipt: 1, running: 1,
  });
  assert.equal(s.receipts.md_total, 3);
  assert.equal(s.receipts.json_total, 2);
  assert.equal(s.receipts.json_valid, 1);
  assert.equal(s.receipts.md_only, 2);
  assert.deepEqual(s.receipts.invalid_json, ['P02-S02-004-P01-S04']);
  assert.equal(s.ledger.total_rows, 4);
  assert.equal(s.ledger.trigger_rows, 1);
  assert.equal(s.ledger.receipt_rows, 3);
  assert.equal(s.ledger.by_category.waiting, 1);
  assert.equal(s.ledger.by_category.escalated, 1);
  assert.equal(s.ledger.by_category.closed, 1);
  assert.equal(s.ledger.by_category.returned, 1);
  assert.deepEqual(s.queue, { inbox: 2, processing: 1 });
  assert.equal(s.groups.length, 1);
  assert.equal(s.groups[0].name, '默认协作组');
  assert.equal(s.groups[0].mode, 'coordinated');
  assert.equal(s.groups[0].center_id, null);
  assert.equal(s.groups[0].center_valid, false);
  assert.ok(s.groups[0].warnings.some((w) => w.includes('尚未指定协同中心')));
  assert.deepEqual(s.context_levels.map((x) => x.id), ['L0', 'L1', 'L2', 'L3']);
  assert.equal(s.context_audit.available, true);
  assert.equal(s.context_audit.data_rows, 4);
  assert.equal(s.context_audit.levels.L2.rows, 4);
  assert.equal(s.context_audit.levels.L1.rows, 0);
  assert.equal(s.context_audit.levels.L3.rows, 0);
  assert.equal(s.context_audit.nonessential_rows, 4);
  assert.equal(s.context_audit.assessment.level, 'notice');
  assert.equal(s.context_audit.driver_counts.router, 4);
  assert.ok(s.context_audit.note_share_percent > 0);
  assert.ok(s.warnings.some((w) => w.includes('1 个结构化回执')));
  assert.ok(s.warnings.some((w) => w.includes('缺少兼容的 .md 回执')));
  assert.equal(s.recent_dispatches.length, 8);
  const serialized = JSON.stringify(s);
  for (const forbidden of ['SECRET_TASK_TEXT', 'SECRET_RESULT_TEXT', 'SECRET_LOG_TEXT', 'SECRET_RECEIPT_BODY', 'SECRET_RESULT_SUMMARY', 'session-example-fixture-0001', 'SECRET_KEYWORD', 'SECRET_LEDGER_TASK', 'D:/PRIVATE']) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
});

test('roster adds registry and manual participants, updates, removes, and never edits sources', async (t) => {
  const f = makeFixture(t);
  const { createDashboard, DashboardError } = await import(pathToFileURL(CORE).href);
  const d = createDashboard({ registryDir: f.reg, staleSeconds: 1800, now: () => f.nowMs });
  const added = d.applyAction({ action: 'add_registry', code: 'P02-S02', kind: 'both', tags: '#核心， 值守, core, CORE', note: '主承接会话' });
  assert.equal(added.changed_id, d.getState().board.participants[0].id);
  let p = d.getState().board.participants[0];
  assert.equal(p.code, 'P02-S02');
  assert.equal(p.source, 'registry');
  assert.equal(p.registered, true);
  assert.equal(p.title, 'Beta worker');
  assert.deepEqual(p.tags, ['核心', '值守', 'core']);
  assert.equal(p.stats.total, 8);
  assert.equal(p.stats.as_source, 4);
  assert.equal(p.stats.as_target, 4);
  assert.equal(p.stats.done, 3);
  assert.equal(p.stats.failed, 1);
  assert.equal(p.stats.active, 2);
  assert.equal(p.stats.stale, 1);
  assert.equal(p.stats.last_state, 'running');
  assert.equal(p.group_name, '默认协作组');
  assert.equal(p.group_mode, 'coordinated');
  assert.equal(p.is_center, false);
  const boardPath = d.boardFile;
  assert.ok(fs.existsSync(boardPath));
  const saved = JSON.parse(fs.readFileSync(boardPath, 'utf8'));
  assert.equal(saved.schema_version, 2);
  assert.equal(saved.groups.length, 1);
  assert.equal(saved.participants[0].group_id, saved.groups[0].id);
  assert.equal(saved.participants.length, 1);
  assert.equal(saved.participants[0].source, 'registry');
  assert.ok(!('stats' in saved.participants[0]));

  await assert.rejects(async () => d.applyAction({ action: 'add_registry', code: 'P02-S02' }), (e) => e instanceof DashboardError && e.code === 'participant_exists' && e.status === 409);
  await assert.rejects(async () => d.applyAction({ action: 'add_registry', code: 'P03-S03' }), (e) => e instanceof DashboardError && e.code === 'role_not_selectable' && e.status === 409);
  await assert.rejects(async () => d.applyAction({ action: 'add_manual', code: 'bad code with spaces' }), (e) => e instanceof DashboardError && e.code === 'invalid_code');

  assert.equal(d.applyAction({ action: 'add_manual', code: 'TMP-001', title: '临时分析员', project: 'P02', kind: 'target', tags: '临时,自动化', note: '由看板手动加入' }).state.board.participants.length, 2);
  assert.throws(() => d.applyAction({ action: 'add_manual', code: 'TMP-001' }), (e) => e instanceof DashboardError && e.code === 'participant_exists');
  let all = d.getState().board.participants;
  const manual = all.find((x) => x.code === 'TMP-001');
  assert.equal(manual.source, 'manual');
  assert.equal(manual.registered, false);
  assert.equal(manual.kind, 'target');
  assert.equal(manual.stats.total, 0);
  assert.equal(manual.group_id, saved.groups[0].id);

  const updated = d.applyAction({ action: 'update', id: p.id, enabled: false, kind: 'observer', tags: ['审计', '只读', '审计'], note: '仅旁听' }).state.board.participants.find((x) => x.id === p.id);
  assert.equal(updated.enabled, false);
  assert.equal(updated.kind, 'observer');
  assert.deepEqual(updated.tags, ['审计', '只读']);
  assert.equal(updated.note, '仅旁听');
  await assert.rejects(async () => d.applyAction({ action: 'update', id: p.id, kind: 'hacker' }), (e) => e instanceof DashboardError && e.code === 'invalid_kind');
  await assert.rejects(async () => d.applyAction({ action: 'remove', id: 'p_00000000-0000-0000-0000-000000000000' }), (e) => e instanceof DashboardError && e.code === 'participant_not_found' && e.status === 404);

  const removed = d.applyAction({ action: 'remove', id: manual.id });
  assert.equal(removed.state.board.participants.length, 1);
  assert.equal(removed.state.board.participants[0].code, 'P02-S02');
  assert.equal(sha256(path.join(f.reg, 'roles.json')), f.rolesHash);
  assert.equal(sha256(path.join(f.reg, 'router.db')), f.dbHash);
  assert.equal(sha256(path.join(f.tmp, '链式启动台账.md')), f.ledgerHash);
  assert.deepEqual(fs.readdirSync(f.reg).filter((n) => n.includes('.tmp-')), []);
});

test('each session belongs to its own collaboration group with independent mode and center', async (t) => {
  const f = makeFixture(t);
  const { createDashboard, DashboardError, COLLAB_MODES, DEFAULT_GROUP_NAME } = await import(pathToFileURL(CORE).href);
  assert.deepEqual(Object.keys(COLLAB_MODES), ['centralized', 'coordinated', 'federated', 'decentralized']);
  const d = createDashboard({ registryDir: f.reg, staleSeconds: 1800, now: () => f.nowMs });
  d.applyAction({ action: 'add_registry', code: 'P02-S02' });
  d.applyAction({ action: 'add_manual', code: 'TMP-CENTER', title: '临时中心', kind: 'target' });
  const defaultGroupId = d.getState().groups[0].id;
  let ps = d.getState().board.participants;
  const p02 = ps.find((p) => p.code === 'P02-S02');
  const tmp = ps.find((p) => p.code === 'TMP-CENTER');
  assert.equal(p02.group_id, defaultGroupId);
  assert.equal(tmp.group_id, defaultGroupId);

  await assert.rejects(async () => d.applyAction({ action: 'add_group', name: DEFAULT_GROUP_NAME }), (e) => e instanceof DashboardError && e.code === 'group_name_exists');
  await assert.rejects(async () => d.applyAction({ action: 'add_group', name: '空组不能集权', mode: 'centralized' }), (e) => e instanceof DashboardError && e.code === 'center_required');
  await assert.rejects(async () => d.applyAction({ action: 'add_group', name: '' }), (e) => e instanceof DashboardError && e.code === 'invalid_group_name');
  let res = d.applyAction({ action: 'add_group', name: '临时执行组' });
  const opsGroupId = res.changed_id;
  assert.match(opsGroupId, /^g_[0-9a-f-]{36}$/);
  let ops = res.state.groups.find((g) => g.id === opsGroupId);
  assert.equal(ops.mode, 'decentralized');
  assert.equal(ops.requires_center, false);
  assert.equal(ops.member_count, 0);
  assert.deepEqual(ops.warnings, []);

  // This session-only move leaves the original group's mode and members intact.
  res = d.applyAction({ action: 'update', id: tmp.id, group_id: opsGroupId });
  let def = res.state.groups.find((g) => g.id === defaultGroupId);
  ops = res.state.groups.find((g) => g.id === opsGroupId);
  assert.deepEqual(res.state.groups.map((g) => g.name), ['默认协作组', '临时执行组']);
  assert.deepEqual(def.members.map((m) => m.code), ['P02-S02']);
  assert.deepEqual(ops.members.map((m) => m.code), ['TMP-CENTER']);
  assert.equal(res.state.board.participants.find((p) => p.id === tmp.id).group_name, '临时执行组');
  assert.equal(res.state.board.participants.find((p) => p.id === tmp.id).group_mode_label, '去中心协同');
  await assert.rejects(async () => d.applyAction({ action: 'update', id: tmp.id, group_id: 'g_00000000-0000-0000-0000-000000000000' }), (e) => e instanceof DashboardError && e.code === 'group_not_found');

  // Default group: centralized, center P02. Ops group remains decentralized without a center.
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: defaultGroupId, mode: 'centralized' }), (e) => e instanceof DashboardError && e.code === 'center_required');
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: defaultGroupId, mode: 'centralized', center_id: tmp.id }), (e) => e instanceof DashboardError && e.code === 'center_not_in_group');
  res = d.applyAction({ action: 'update_group', id: defaultGroupId, mode: 'centralized', center_id: p02.id });
  def = res.state.groups.find((g) => g.id === defaultGroupId);
  ops = res.state.groups.find((g) => g.id === opsGroupId);
  assert.equal(def.mode, 'centralized');
  assert.equal(def.label, '中心集权协同');
  assert.equal(def.center_code, 'P02-S02');
  assert.equal(def.center_valid, true);
  assert.equal(def.members.find((m) => m.code === 'P02-S02').is_center, true);
  assert.equal(ops.mode, 'decentralized');
  assert.equal(ops.center_id, null);
  assert.equal(ops.center_valid, true);
  assert.equal(res.state.board.participants.find((p) => p.id === p02.id).is_center, true);
  assert.equal(res.state.board.participants.find((p) => p.id === tmp.id).is_center, false);
  assert.ok(def.context_policy.startsWith('成员只向中心提交'));
  assert.ok(!res.state.warnings.some((w) => w.includes('默认协作组') && w.includes('中心')));

  // Rename is independent of collaboration validation.
  res = d.applyAction({ action: 'update_group', id: opsGroupId, name: 'Ops · 临时执行组' });
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).name, 'Ops · 临时执行组');
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: opsGroupId, name: DEFAULT_GROUP_NAME }), (e) => e instanceof DashboardError && e.code === 'group_name_exists');
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: 'g_00000000-0000-0000-0000-000000000000', name: 'x' }), (e) => e instanceof DashboardError && e.code === 'group_not_found');

  // Center lifecycle: pause/observer warnings do not mutate the other group.
  res = d.applyAction({ action: 'update', id: p02.id, enabled: false });
  assert.equal(res.state.groups.find((g) => g.id === defaultGroupId).center_valid, false);
  assert.ok(res.state.groups.find((g) => g.id === defaultGroupId).warnings.some((w) => w.includes('暂停关注')));
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).center_valid, true);
  res = d.applyAction({ action: 'update', id: p02.id, enabled: true });
  assert.equal(res.state.groups.find((g) => g.id === defaultGroupId).center_valid, true);
  d.applyAction({ action: 'update', id: p02.id, kind: 'observer' });
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: defaultGroupId, mode: 'coordinated', center_id: p02.id }), (e) => e instanceof DashboardError && e.code === 'center_is_observer');
  d.applyAction({ action: 'update', id: p02.id, kind: 'both' });

  // Ops group can pick a completely different center and mode.
  res = d.applyAction({ action: 'update_group', id: opsGroupId, mode: 'coordinated', center_id: tmp.id });
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).mode, 'coordinated');
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).center_code, 'TMP-CENTER');
  assert.equal(res.state.groups.find((g) => g.id === defaultGroupId).center_code, 'P02-S02');
  assert.equal(res.state.board.participants.find((p) => p.id === tmp.id).is_center, true);
  res = d.applyAction({ action: 'update_group', id: opsGroupId, mode: 'federated', center_id: null });
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).mode, 'federated');
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).center_id, null);
  assert.equal(res.state.groups.find((g) => g.id === defaultGroupId).mode, 'centralized');

  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: opsGroupId, mode: 'anarchy' }), (e) => e instanceof DashboardError && e.code === 'invalid_mode');
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: opsGroupId, mode: 'coordinated', center_id: p02.id }), (e) => e instanceof DashboardError && e.code === 'center_not_in_group');
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: opsGroupId, mode: 'federated', center_id: 'p_00000000-0000-0000-0000-000000000000' }), (e) => e instanceof DashboardError && e.code === 'center_not_in_group');
  await assert.rejects(async () => d.applyAction({ action: 'update_group', id: opsGroupId, mode: 'federated', center_id: 'not-a-participant-id' }), (e) => e instanceof DashboardError && e.code === 'center_not_found');
  await assert.rejects(async () => d.applyAction({ action: 'remove_group', id: opsGroupId }), (e) => e instanceof DashboardError && e.code === 'group_not_empty' && e.status === 409);
  await assert.rejects(async () => d.applyAction({ action: 'set_collaboration', mode: 'centralized' }), (e) => e instanceof DashboardError && e.code === 'unknown_action');

  res = d.applyAction({ action: 'remove', id: tmp.id });
  assert.equal(res.state.groups.find((g) => g.id === opsGroupId).member_count, 0);
  res = d.applyAction({ action: 'remove', id: p02.id });
  def = res.state.groups.find((g) => g.id === defaultGroupId);
  assert.equal(def.center_id, null);
  assert.equal(def.member_count, 0);
  assert.equal(def.mode, 'centralized');
  assert.equal(def.center_valid, false);
  let saved = JSON.parse(fs.readFileSync(d.boardFile, 'utf8'));
  assert.equal(saved.schema_version, 2);
  assert.equal(saved.groups.length, 2);
  assert.ok(!('collaboration' in saved));
  res = d.applyAction({ action: 'remove_group', id: defaultGroupId });
  assert.deepEqual(res.state.groups.map((g) => g.id), [opsGroupId]);
  await assert.rejects(async () => d.applyAction({ action: 'remove_group', id: opsGroupId }), (e) => e instanceof DashboardError && e.code === 'last_group' && e.status === 409);
  saved = JSON.parse(fs.readFileSync(d.boardFile, 'utf8'));
  assert.equal(saved.groups.length, 1);
});

test('legacy v1 board-wide collaboration migrates in memory to one default group and persists v2 only on next edit', async (t) => {
  const f = makeFixture(t);
  const { createDashboard, LEGACY_GROUP_ID, DEFAULT_GROUP_NAME } = await import(pathToFileURL(CORE).href);
  const id1 = 'p_00000000-0000-4000-8000-000000000011';
  const id2 = 'p_00000000-0000-4000-8000-000000000022';
  const legacyBoard = {
    schema_version: 1, updated_at: '2026-12-16T12:00:00.000Z',
    collaboration: { mode: 'centralized', center_id: id1, updated_at: '2026-12-16T12:39:35.103Z' },
    participants: [
      { id: id1, code: 'P01-S04', source: 'registry', kind: 'both', enabled: true, tags: ['核心'], note: '旧全局配置', added_at: '2026-12-16T12:00:00.000Z', updated_at: '2026-12-16T12:00:00.000Z' },
      { id: id2, code: 'TMP-OLD', source: 'manual', title: '旧临时会话', kind: 'target', enabled: true, tags: [], note: '', added_at: '2026-12-16T12:00:00.000Z', updated_at: '2026-12-16T12:00:00.000Z' },
    ],
  };
  const rawBefore = JSON.stringify(legacyBoard);
  fs.writeFileSync(path.join(f.reg, 'chain-launch-board.json'), rawBefore);
  const d = createDashboard({ registryDir: f.reg, now: () => f.nowMs });
  const s = d.getState();
  assert.equal(s.groups.length, 1);
  const g = s.groups[0];
  assert.equal(g.id, LEGACY_GROUP_ID);
  assert.equal(g.name, DEFAULT_GROUP_NAME);
  assert.equal(g.mode, 'centralized');
  assert.equal(g.center_id, id1);
  assert.equal(g.center_code, 'P01-S04');
  assert.equal(g.center_valid, true);
  assert.deepEqual(g.members.map((m) => [m.code, m.is_center]), [['P01-S04', true], ['TMP-OLD', false]]);
  assert.ok(s.board.participants.every((p) => p.group_id === LEGACY_GROUP_ID));
  assert.equal(s.board.participants.find((p) => p.id === id2).is_center, false);
  assert.equal(fs.readFileSync(d.boardFile, 'utf8'), rawBefore, 'reading must not rewrite the legacy file');
  // Renaming is the first explicit edit and upgrades the file.
  const res = d.applyAction({ action: 'update_group', id: g.id, name: '核心协作组' });
  assert.equal(res.state.groups[0].name, '核心协作组');
  assert.equal(res.state.groups[0].mode, 'centralized');
  assert.equal(res.state.groups[0].center_code, 'P01-S04');
  const saved = JSON.parse(fs.readFileSync(d.boardFile, 'utf8'));
  assert.equal(saved.schema_version, 2);
  assert.equal(saved.groups[0].name, '核心协作组');
  assert.equal(saved.collaboration, undefined);
  assert.ok(saved.participants.every((p) => p.group_id === LEGACY_GROUP_ID));
  assert.deepEqual(s.registry.projects, [{ code: 'P01', name: 'Alpha' }, { code: 'P02', name: 'Beta' }]);
});

test('context grading flags oversized notes and never echoes note text or raw drivers', async (t) => {
  const f = makeFixture(t);
  const { createDashboard, CONTEXT_LEVELS } = await import(pathToFileURL(CORE).href);
  const long = '长证据'.repeat(90) + '_DO_NOT_ECHO_LONG_NOTE_';
  fs.appendFileSync(path.join(f.tmp, '链式启动台账.md'), [
    `| C-AUTO | 9 | RECEIPT LONG-L3 | P02-S02 | 已回流 | ${long} | cp | router |`,
    '| C-OLD | 10 | TRIGGER LEGACY | P03-S03 | 待回流 | SECRET_RAW_DRIVER_NOTE | cp | DSH 原会话（session-example-driver-123） |',
    '| C-BAD | 11 | malformed | only | five |',
    '',
  ].join('\n'));
  const d = createDashboard({ registryDir: f.reg, staleSeconds: 1800, now: () => f.nowMs });
  const s = d.getState();
  assert.deepEqual(CONTEXT_LEVELS.map((x) => x.default_policy), ['always', 'bounded', 'on_demand', 'reference_only']);
  assert.equal(s.context_audit.available, true);
  assert.equal(s.context_audit.data_rows, 7);
  assert.equal(s.context_audit.levels.L3.rows, 1);
  assert.ok(s.context_audit.levels.L3.bytes > 500);
  assert.equal(s.context_audit.levels.L2.rows, 4);
  assert.equal(s.context_audit.levels.L1.rows, 1);
  assert.equal(s.context_audit.max_note_chars, long.length);
  assert.equal(s.context_audit.duplicate_note_rows, 2);
  assert.equal(s.context_audit.driver_counts.other, 1);
  assert.equal(s.context_audit.assessment.level, 'warning');
  assert.ok(s.context_audit.assessment.details.some((x) => x.includes('非 8 列')));
  const serialized = JSON.stringify(s);
  for (const forbidden of ['_DO_NOT_ECHO_LONG_NOTE_', 'SECRET_RAW_DRIVER_NOTE', 'session-example-driver-123', '原会话']) {
    assert.ok(!serialized.includes(forbidden), `audit leaked ${forbidden}`);
  }
});

test('corrupt board is never overwritten and an unavailable DB degrades explicitly', async (t) => {
  const f = makeFixture(t);
  const { createDashboard, DashboardError } = await import(pathToFileURL(CORE).href);
  const boardFile = path.join(f.reg, 'chain-launch-board.json');
  fs.writeFileSync(boardFile, '{broken board', 'utf8');
  const d = createDashboard({ registryDir: f.reg, now: () => f.nowMs });
  const state = d.getState();
  assert.equal(state.ok, true);
  assert.ok(state.warnings.some((w) => w.includes('看板数据文件损坏')));
  assert.throws(() => d.applyAction({ action: 'add_registry', code: 'P02-S02' }), (e) => e instanceof DashboardError && e.code === 'board_corrupt' && e.status === 409);
  assert.equal(fs.readFileSync(boardFile, 'utf8'), '{broken board');

  const emptyDir = path.join(f.tmp, 'no-db-reg');
  fs.mkdirSync(emptyDir);
  fs.copyFileSync(path.join(f.reg, 'registry.json'), path.join(emptyDir, 'registry.json'));
  fs.copyFileSync(path.join(f.reg, 'roles.json'), path.join(emptyDir, 'roles.json'));
  const d2 = createDashboard({ registryDir: emptyDir, now: () => f.nowMs });
  const s2 = d2.getState();
  assert.equal(s2.summary.dispatch_total, 0);
  assert.equal(s2.registry.pool.length, 3);
  assert.ok(!fs.existsSync(path.join(emptyDir, 'router.db')), 'dashboard must never create router.db');
  assert.equal(s2.receipts.md_total, 0);
});

test('HTTP handler uses authenticated-owner routes, JSON errors, and disposal', async (t) => {
  const f = makeFixture(t);
  const { createDashboard, registerDashboardRoutes, DASHBOARD_API_PREFIX } = await import(pathToFileURL(CORE).href);
  const d = createDashboard({ registryDir: f.reg, now: () => f.nowMs });
  const registered = [];
  const disposed = [];
  const webServer = { register(route) { registered.push(route); return () => disposed.push(route.path); } };
  const dispose = registerDashboardRoutes(webServer, d);
  assert.deepEqual(registered.map((r) => r.path), [`${DASHBOARD_API_PREFIX}/state`, `${DASHBOARD_API_PREFIX}/action`]);
  assert.ok(registered.every((r) => r.kind === 'exact'));
  assert.ok(registered.every((r) => r.auth === undefined), 'routes must inherit default required admission, never anonymous');
  assert.equal(typeof registered[0].handler, 'function');
  assert.equal(typeof registered[1].handler, 'function');
  const makeRes = () => ({ status: 0, headers: null, text: '', writeHead(status, headers) { this.status = status; this.headers = headers; }, end(text = '') { this.text += text; } });
  let res = makeRes();
  registered[0].handler({ method: 'GET', headers: {} }, res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.text).summary.dispatch_total, 8);
  res = makeRes();
  registered[0].handler({ method: 'POST', headers: {} }, res);
  assert.equal(res.status, 405);
  const post = async (payload, type = 'application/json') => {
    const req = Readable.from([Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload))]);
    req.method = 'POST'; req.headers = { 'content-type': type };
    const response = makeRes();
    await registered[1].handler(req, response);
    return response;
  };
  res = await post({ action: 'add_registry', code: 'P01-S04', tags: '核心' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.text).state.board.participants.length, 1);
  assert.equal(res.headers['cache-control'], 'no-store');
  res = await post({ action: 'add_registry', code: 'P01-S04' });
  assert.equal(res.status, 409);
  assert.equal(JSON.parse(res.text).error.code, 'participant_exists');
  res = await post('{bad', 'application/json');
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.text).error.code, 'invalid_json');
  res = await post({ action: 'add_manual', code: 'X-1' }, 'text/plain');
  assert.equal(res.status, 415);
  res = await post('x'.repeat(70000), 'application/json');
  assert.equal(res.status, 413);
  dispose();
  assert.equal(disposed.length, 2);
});
