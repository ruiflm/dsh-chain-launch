import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sourceFile = process.env.CHAIN_LAUNCH_PLUGIN_INDEX
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../plugin/index.js');

async function loadTool() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-plugin-test-'));
  const source = fs.readFileSync(sourceFile, 'utf8')
    .replace("from '@deepseek-ai/dsh-tools'", "from './stub-tools.mjs'");
  fs.writeFileSync(path.join(work, 'stub-tools.mjs'), 'export function defineTool(x) { return x; }\n');
  fs.writeFileSync(path.join(work, 'plugin-under-test.mjs'), source);
  fs.copyFileSync(path.join(path.dirname(sourceFile), 'dashboard-core.js'), path.join(work, 'dashboard-core.js'));
  fs.copyFileSync(path.join(path.dirname(sourceFile), 'ledger-seal-reader.js'), path.join(work, 'ledger-seal-reader.js'));
  const mod = await import(pathToFileURL(path.join(work, 'plugin-under-test.mjs')).href);
  let tool;
  const ctx = {
    tools: { register(t) { tool = t; } },
    effect(fn) { const it = fn(); it.next(); },
    inject() {},
  };
  mod.apply(ctx, {});
  return { work, tool };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), 'utf8');
}

test('overview hides private text by default, scopes to project, and keeps counts accurate', async (t) => {
  const { work, tool } = await loadTool();
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const root = path.join(work, 'chain');
  const reg = path.join(root, 'registry');
  const req = path.join(root, 'router', 'requests');
  const rec = path.join(reg, 'receipts');
  fs.mkdirSync(rec, { recursive: true });
  fs.mkdirSync(path.join(req, 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(req, 'done'), { recursive: true });
  fs.mkdirSync(path.join(req, 'processing'), { recursive: true });
  fs.mkdirSync(path.join(req, 'failed'), { recursive: true });
  writeJson(path.join(reg, 'registry.json'), {
    projects: [{ code: 'P01', name: 'one', path: 'C:/example/one' }, { code: 'P05', name: 'five', path: 'C:/example/five' }],
    sessions: [], active_codes: [],
  });
  writeJson(path.join(reg, 'roles.json'), {
    'P01-S04': { project: 'P01', main_task: 'maintain', keywords: ['one'] },
    'P03-S03': { project: 'P03', main_task: 'three', keywords: ['three'] },
    'P05-S01': { project: 'P05', main_task: 'five', keywords: ['five'] },
  });
  const now = Date.now() / 1000;
  const done = (name, data) => writeJson(path.join(req, 'done', name), { ...data, state: 'done', at: now });
  done('REQ-P05-1.result.json', {
    id: 'REQ-P05-1', from: 'P05-S01', target: 'P04-S07', temp_code: 'P05-S01-001-P04-S07',
    task: 'P05ONLY_TASK_SHOULD_NOT_LEAK', result: 'P05ONLY_RESULT_SHOULD_NOT_LEAK',
  });
  done('REQ-CROSS.result.json', {
    id: 'REQ-CROSS', from: 'P05-S02', target: 'P01-S04', temp_code: 'P05-S02-002-P01-S04',
    task: 'CROSS_TO_P01_TASK', result: 'CROSS_TO_P01_RESULT',
  });
  done('REQ-P01-1.result.json', {
    id: 'REQ-P01-1', from: 'P01-S04', target: 'P03-S03', temp_code: 'P01-S04-003-P03-S03',
    task: 'P01_TASK_SHOULD_SHOW', result: 'P01_RESULT_SHOULD_SHOW',
  });
  const pending = path.join(req, 'inbox', 'REQ-PENDING.json');
  writeJson(pending, {
    id: 'REQ-PENDING', from: 'P01-S04', target: 'P03-S03', temp_code: 'P01-S04-004-P03-S03',
    status: 'pending', task: 'P01_PENDING_SECRET', result: 'P01_PENDING_RESULT_SECRET',
  });
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(pending, old, old);
  for (const name of ['P05-S01-001-P04-S07.md', 'P05-S02-002-P01-S04.md', 'P01-S04-003-P03-S03.md']) {
    fs.writeFileSync(path.join(rec, name), '# receipt\n', 'utf8');
  }
  const config = { registryDir: reg };
  const mod = await import(pathToFileURL(path.join(work, 'plugin-under-test.mjs')).href);
  let tool2;
  mod.apply({ tools: { register(t) { tool2 = t; } }, effect(fn) { const it = fn(); it.next(); }, inject() {} }, { ...config, staleSeconds: 60 });

  const p01 = await tool2.execute({ op: 'overview', project: 'P01' });
  const p01Text = JSON.stringify(p01);
  assert.equal(p01.detailsIncluded, false);
  assert.deepEqual(p01.recentRequests.map((r) => r.id).sort(), ['REQ-CROSS', 'REQ-P01-1', 'REQ-PENDING']);
  assert.deepEqual(p01.recentReceipts.map((r) => r.name).sort(), ['P01-S04-003-P03-S03.md', 'P05-S02-002-P01-S04.md']);
  assert.equal(p01.staleCount, 1);
  assert.deepEqual(p01.requestSummary, { returned_unverified: 2, stale_pending: 1 });
  assert.ok(!p01Text.includes('SHOULD_NOT_LEAK'));
  assert.ok(!p01Text.includes('P01_TASK_SHOULD_SHOW'));
  assert.ok(!p01Text.includes('P01_PENDING_SECRET'));
  assert.ok(p01.recentRequests.every((r) => !('task' in r) && !('result' in r) && r.details_omitted === true));

  const p05 = await tool2.execute({ op: 'overview', project: 'P05' });
  assert.deepEqual(p05.recentRequests.map((r) => r.id).sort(), ['REQ-CROSS', 'REQ-P05-1']);
  assert.equal(p05.staleCount, 0);
  assert.ok(!JSON.stringify(p05).includes('P01_TASK_SHOULD_SHOW'));
  assert.ok(!JSON.stringify(p05).includes('P05ONLY_TASK_SHOULD_NOT_LEAK'));

  const detailed = await tool2.execute({ op: 'overview', project: 'P01', includeDetails: true });
  const detailedText = JSON.stringify(detailed);
  assert.equal(detailed.detailsIncluded, true);
  assert.ok(detailedText.includes('P01_TASK_SHOULD_SHOW'));
  assert.ok(detailedText.includes('CROSS_TO_P01_TASK'));
  assert.ok(!detailedText.includes('P05ONLY_TASK_SHOULD_NOT_LEAK'));

  const all = await tool2.execute({ op: 'overview' });
  assert.equal(all.recentRequests.length, 4);
  assert.ok(!JSON.stringify(all).includes('P05ONLY_TASK_SHOULD_NOT_LEAK'));
});
