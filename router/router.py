import argparse
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

BASE = os.path.dirname(os.path.abspath(__file__))
CHAIN = os.path.dirname(BASE)
REG = os.path.join(CHAIN, 'registry')
DB = os.path.join(REG, 'router.db')
ADAPTER = os.path.join(CHAIN, 'tools', 'dsh-chain-adapter.ps1')
LEDGER = os.path.join(os.path.dirname(CHAIN), '链式启动台账.md')
REGISTRY = os.path.join(REG, 'registry.json')
ROLES = os.path.join(REG, 'roles.json')
TOOLS = os.path.join(CHAIN, 'tools')
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)
from ledger_io import append_ledger_row


def load():
    reg = json.load(open(REGISTRY, encoding='utf-8'))
    roles = json.load(open(ROLES, encoding='utf-8'))
    return reg, roles


def connect(readonly=False):
    if readonly:
        if not os.path.exists(DB):
            return None
        con = sqlite3.connect(Path(DB).resolve().as_uri() + '?mode=ro', uri=True)
        con.row_factory = sqlite3.Row
        con.execute('PRAGMA query_only=ON')
        return con
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA busy_timeout=10000')
    con.execute('''CREATE TABLE IF NOT EXISTS dispatches(
      serial INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE, from_code TEXT, to_code TEXT, task TEXT,
      state TEXT, result TEXT, log TEXT, created_at REAL, updated_at REAL)''')
    return con


def score(task, code, role, reg):
    t = task.lower()
    s = 0
    for kw in role.get('keywords', []):
        if kw.lower() in t:
            s += 2
    proj = next((p for p in reg['projects'] if p['code'] == role['project']), None)
    if proj and (proj['name'].lower() in t or proj['path'].lower() in t):
        s += 1
    if role.get('main_task', '').lower() in t:
        s += 3
    return s


def candidates(task, from_code):
    reg, roles = load()
    out = []
    for code, role in roles.items():
        if code == from_code:
            continue
        if role.get('status') == 'archived' or role.get('link_only'):
            continue
        out.append({'code': code, 'score': score(task, code, role, reg),
                    'main_task': role['main_task'], 'project': role['project']})
    out.sort(key=lambda x: (-x['score'], x['code']))
    return out


def choose(task, from_code, to_code=None, force=False):
    cands = candidates(task, from_code)
    if to_code:
        match = [c for c in cands if c['code'] == to_code]
        if not match:
            raise SystemExit(f'target {to_code} not active or equals source')
        return match[0], cands
    if not cands:
        raise SystemExit('no active target')
    top = cands[0]
    if top['score'] == 0:
        raise SystemExit('no specialized match; provide --to explicitly. candidates=' + json.dumps(cands, ensure_ascii=False))
    ties = [c for c in cands if c['score'] == top['score']]
    if len(ties) > 1 and not force:
        raise SystemExit('ambiguous match; provide --to. candidates=' + json.dumps(ties, ensure_ascii=False))
    return top, cands


def project_path(code):
    reg, _ = load()
    p = next((x for x in reg['projects'] if x['code'] == code.split('-')[0]), None)
    if not p:
        raise SystemExit('project not found for ' + code)
    return p['path']


def append_ledger(chain, jump, doc, owner, state, note, checkpoint):
    append_ledger_row(LEDGER, [chain, jump, doc, owner, state, note, checkpoint, 'router'])


def cmd_roles(args):
    reg, roles = load()
    rows = []
    for code, role in roles.items():
        status = role.get('status') or ('link_only' if role.get('link_only') else 'executable')
        rows.append({'code': code, 'project': role['project'], 'status': status,
                     'main_task': role['main_task'], 'keywords': role.get('keywords', []),
                     'boundary': role.get('boundary', '')})
    if args.write:
        lines = ['# 各会话主任务', '', '| 代号 | 项目 | 状态 | 主任务 | 关键词 | 边界 |', '|---|---|---|---|---|---|']
        for r in rows:
            lines.append(f"| {r['code']} | {r['project']} | {r['status']} | {r['main_task']} | {'、'.join(r['keywords'])} | {r['boundary']} |")
        open(os.path.join(REG, '主任务表.md'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print(json.dumps(rows, ensure_ascii=False, indent=2))


def cmd_route(args):
    top, cands = choose(args.task, args.source, args.to, args.force)
    print(json.dumps({'selected': top, 'candidates': cands}, ensure_ascii=False, indent=2))


def write_concurrency_notice(source, target, policy, concurrent, task):
    notice_dir = os.path.join(REG, 'notices')
    os.makedirs(notice_dir, exist_ok=True)
    base = 'CONCURRENCY-' + time.strftime('%Y%m%d-%H%M%S') + '-' + str(target)
    task_hash = hashlib.sha256(task.encode('utf-8')).hexdigest()[:16]
    content = f'''# 并发派发阻断通报

- 时间：{time.strftime('%Y-%m-%d %H:%M:%S')}
- 发起方：{source}
- 目标：{target}
- 策略：{policy}
- 运行中/待回流记录：{', '.join(str(c.get('code')) for c in concurrent)}
- 被阻断任务：{len(task)} 字符，SHA-256 前缀 {task_hash}（不保存任务原文）

请先确认相关会话/临时任务状态；如确需并行，使用 --concurrent-policy warn 或显式人工确认后重新派发。
'''
    for attempt in range(100):
        suffix = '' if attempt == 0 else '-%02d' % (attempt + 1)
        notice_path = os.path.join(notice_dir, base + suffix + '.md')
        try:
            with open(notice_path, 'x', encoding='utf-8', newline='\n') as nf:
                nf.write(content)
                nf.flush()
                os.fsync(nf.fileno())
            return notice_path
        except FileExistsError:
            continue
        except Exception as e:
            print('WARN could not write concurrency notice: ' + str(e), file=sys.stderr)
            return ''
    print('WARN could not allocate a unique concurrency notice path', file=sys.stderr)
    return ''


def write_receipt_md(receipt_dir, code, result):
    """Create a receipt .md without ever overwriting an existing file."""
    os.makedirs(receipt_dir, exist_ok=True)
    base = os.path.join(receipt_dir, code)
    for attempt in range(100):
        suffix = '' if attempt == 0 else '.conflict-%s-%d-%d' % (time.strftime('%Y%m%d-%H%M%S'), os.getpid(), attempt + 1)
        md_path = base + suffix + '.md'
        if os.path.exists(md_path) or os.path.exists(base + suffix + '.json'):
            continue
        try:
            with open(md_path, 'x', encoding='utf-8', newline='\n') as mf:
                mf.write(f'# RECEIPT · {code}\n\n{result}\n')
                mf.flush()
                os.fsync(mf.fileno())
            return md_path
        except FileExistsError:
            continue
    raise RuntimeError('could not allocate a unique receipt path')


def write_structured_receipt(json_receipt, payload):
    """Atomically create a new JSON receipt; hard-link refuses to overwrite."""
    tmp = json_receipt + '.tmp-' + str(os.getpid()) + '-' + str(time.time_ns())
    try:
        with open(tmp, 'x', encoding='utf-8', newline='\n') as jf:
            json.dump(payload, jf, ensure_ascii=False, indent=2)
            jf.flush()
            os.fsync(jf.fileno())
        os.link(tmp, json_receipt)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


def cmd_dispatch(args):
    top, cands = choose(args.task, args.source, args.to, args.force)
    if args.dry_run:
        con = connect(readonly=True)
        serial = 1
        if con is not None:
            serial = con.execute('SELECT COALESCE(MAX(serial),0)+1 FROM dispatches').fetchone()[0]
            con.close()
        code = f"{args.source}-{serial:03d}-{top['code']}"
        print(json.dumps({'code': code, 'selected': top, 'candidates': cands, 'dry_run': True,
                          'note': 'dry-run 不占用正式序列、不写台账'}, ensure_ascii=False, indent=2))
        return
    con = connect()
    now = time.time()
    stale_seconds = max(60, int(getattr(args, 'stale_seconds', 1800)))
    policy = getattr(args, 'concurrent_policy', 'warn')
    serial = None
    block = None
    try:
        # Serialize the check+insert critical section across router processes.
        con.execute('BEGIN IMMEDIATE')
        active = []
        for r in con.execute(
                "SELECT code,from_code,to_code,state,created_at FROM dispatches WHERE state IN ('pending','running') ORDER BY serial DESC").fetchall():
            item = dict(r)
            item['age_seconds'] = round(now - (item.get('created_at') or now), 1)
            active.append(item)
        fresh = [r for r in active if r['age_seconds'] <= stale_seconds]
        stale = [r for r in active if r['age_seconds'] > stale_seconds]
        concurrent = [r for r in fresh if r.get('to_code') == top['code']]
        if stale:
            print('WARN stale pending/running dispatch(es) (>%ds, not blocking): %s' % (
                stale_seconds, ', '.join(str(c.get('code')) for c in stale)), file=sys.stderr)
        if concurrent:
            print('WARN concurrent dispatch(es) to ' + top['code'] + ': ' + ', '.join(str(c.get('code')) for c in concurrent), file=sys.stderr)
        max_total = int(getattr(args, 'max_inflight_total', 0) or 0)
        max_per_source = int(getattr(args, 'max_inflight_per_source', 0) or 0)
        own_fresh = [r for r in fresh if r.get('from_code') == args.source]
        quota_reason = None
        if max_total > 0 and len(fresh) >= max_total:
            quota_reason = 'inflight_total=%d/%d' % (len(fresh), max_total)
        elif max_per_source > 0 and len(own_fresh) >= max_per_source:
            quota_reason = 'inflight_per_source=%d/%d' % (len(own_fresh), max_per_source)
        if quota_reason:
            block = ('quota', {'blocked': True, 'reason': 'inflight_quota', 'quota': quota_reason,
                               'selected': top, 'stale_warnings': stale, 'executed': False})
        elif concurrent and policy == 'block_same_target':
            block = ('concurrent', {'blocked': True, 'reason': 'concurrent_dispatch', 'policy': policy,
                                    'selected': top, 'concurrent_warnings': concurrent,
                                    'stale_warnings': stale, 'executed': False})
        else:
            cur = con.execute('INSERT INTO dispatches(from_code,to_code,task,state,created_at,updated_at) VALUES(?,?,?,?,?,?)',
                              (args.source, top['code'], args.task, 'pending', now, time.time()))
            serial = cur.lastrowid
            code = f"{args.source}-{serial:03d}-{top['code']}"
            con.execute('UPDATE dispatches SET code=? WHERE serial=?', (code, serial))
            con.commit()
    except Exception:
        con.rollback()
        con.close()
        raise
    if block is not None:
        con.rollback()
        con.close()
        payload = block[1]
        if block[0] == 'concurrent':
            payload['notice'] = write_concurrency_notice(args.source, top['code'], policy, payload['concurrent_warnings'], args.task)
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        sys.exit(2)
    disp_path = os.path.join(REG, 'dispatches', code + '.md')
    os.makedirs(os.path.dirname(disp_path), exist_ok=True)
    disp = f'''# 派发任务 {code}

- 派发方：{args.source}
- 受派方：{top['code']}（主任务：{top['main_task']}）
- 临时会话编号：{code}
- 任务：{args.task}
- 判据：{args.criteria}
- 边界：{args.criteria and '按主任务边界；只读/不越界；不改其他项目' or '按主任务边界'}
- 驱动：DSH headless（独立 DSH_HOME）
'''
    with open(disp_path, 'x', encoding='utf-8', newline='\n') as df:
        df.write(disp)
        df.flush()
        os.fsync(df.fileno())
    append_ledger('C-AUTO', str(serial), f'TRIGGER {code}', top['code'], '待回流',
                  args.task[:100].replace('|', '/'), code + '.md')
    prompt = f'''你是临时派发会话 {code}。
派发方：{args.source}；受派方：{top['code']}（主任务：{top['main_task']}）。
任务：{args.task}
判据：{args.criteria}
你是临时执行会话，不是 {top['code']} 原会话；回执署名必须是 {code}，不得冒充 {top['code']}。
完成后只回 RECEIPT 四要素（结论/证据/未办/边界）；只读，不改文件。'''
    path = project_path(top['code'])
    cmd = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ADAPTER,
           'run', '--dir', path, '--permission-mode', args.permission_mode,
           '--max-steps', '40', '-p', '--output-format', 'json']
    stdout, stderr = '', ''
    timed_out = False
    spawn_error = False
    try:
        p = subprocess.run(cmd, input=prompt, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=args.timeout)
        raw_rc, stdout, stderr = p.returncode, p.stdout or '', p.stderr or ''
    except subprocess.TimeoutExpired as e:
        timed_out = True
        raw_rc = 124
        stdout = e.stdout.decode('utf-8', 'replace') if isinstance(e.stdout, bytes) else (e.stdout or '')
        stderr = e.stderr.decode('utf-8', 'replace') if isinstance(e.stderr, bytes) else (e.stderr or '')
        stderr = (stderr + '\n' if stderr else '') + f'adapter timed out after {args.timeout}s'
    except Exception as e:
        spawn_error = True
        raw_rc = 1
        stderr = f'adapter spawn failed: {type(e).__name__}: {e}'
    result, adapter_exit, adapter_is_error, parsed_result = '', None, True, False
    for line in reversed(stdout.splitlines()):
        if line.strip().startswith('{'):
            try:
                j = json.loads(line)
                if not isinstance(j, dict):
                    continue
                result = str(j.get('result') or '')
                adapter_exit = int(j.get('exit')) if j.get('exit') is not None else None
                adapter_is_error = bool(j.get('is_error'))
                parsed_result = True
                break
            except Exception:
                pass
    if timed_out and not result:
        result = f'ADAPTER_TIMEOUT after {args.timeout}s'
    elif spawn_error and not result:
        result = stderr
    state = 'done' if (raw_rc == 0 and parsed_result and adapter_exit == 0 and not adapter_is_error and not timed_out) else 'failed'
    receipt_dir = os.path.join(REG, 'receipts')
    receipt_path, json_path = '', ''
    try:
        receipt_path = write_receipt_md(receipt_dir, code, result)
        json_path = os.path.splitext(receipt_path)[0] + '.json'
    except Exception as e:
        print('WARN receipt markdown write failed: ' + str(e), file=sys.stderr)
    # Additive structured receipt (UTF-8, atomic, never overwrites). Failure is fail-open.
    if receipt_path:
        try:
            payload = {'schema_version': '1', 'receipt_code': code, 'from': args.source, 'to': top['code'], 'state': state,
                       'derived_state': 'failed' if state == 'failed' else 'returned_unverified',
                       'exit': raw_rc, 'started_at': now, 'finished_at': time.time(),
                       'result_chars': len(result), 'result_summary': result[:1200],
                       'dispatch_file': disp_path, 'receipt_file': receipt_path, 'detail_path': receipt_path}
            write_structured_receipt(json_path, payload)
        except Exception as e:
            json_path = ''
            print('WARN structured receipt write failed: ' + str(e), file=sys.stderr)
    con.execute('UPDATE dispatches SET state=?,result=?,log=?,updated_at=? WHERE serial=?',
                (state, result[:3000], stderr[-1000:], time.time(), serial))
    con.commit()
    con.close()
    append_ledger('C-AUTO', str(serial), f'RECEIPT {code}', code, '已回流' if state == 'done' else '已升级',
                  f'exit={raw_rc}; {result[:100].replace("|", "/")}', os.path.basename(receipt_path) if receipt_path else '')
    print(json.dumps({'code': code, 'selected': top, 'candidates': cands,
                      'exit': raw_rc, 'state': state,
                      'derived_state': 'failed' if state == 'failed' else 'returned_unverified',
                      'result': result,
                      'dispatch_file': disp_path, 'receipt_file': receipt_path,
                      'json_receipt': json_path,
                      'concurrent_warnings': concurrent, 'stale_warnings': stale,
                      'detail_path': receipt_path}, ensure_ascii=False, indent=2))


def cmd_list(args):
    con = connect(readonly=True)
    if con is None:
        rows = []
    else:
        rows = [dict(r) for r in con.execute('SELECT * FROM dispatches ORDER BY serial DESC LIMIT ?', (args.limit,))]
        con.close()
    print(json.dumps(rows, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser(description='专项专做自动派发路由')
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('roles'); s.add_argument('--write', action='store_true'); s.set_defaults(func=cmd_roles)
    s = sub.add_parser('route'); s.add_argument('--task', required=True); s.add_argument('--from', dest='source', required=True)
    s.add_argument('--to'); s.add_argument('--force', action='store_true'); s.set_defaults(func=cmd_route)
    s = sub.add_parser('dispatch'); s.add_argument('--task', required=True); s.add_argument('--from', dest='source', required=True)
    s.add_argument('--to'); s.add_argument('--criteria', default='按 RECEIPT 四要素回执，结论与任务匹配')
    s.add_argument('--permission-mode', default='read-only'); s.add_argument('--timeout', type=int, default=600)
    s.add_argument('--concurrent-policy', choices=['warn', 'block_same_target'], default='warn')
    s.add_argument('--stale-seconds', type=int, default=1800)
    s.add_argument('--max-inflight-total', type=int, default=0)
    s.add_argument('--max-inflight-per-source', type=int, default=0)
    s.add_argument('--dry-run', action='store_true'); s.add_argument('--force', action='store_true'); s.set_defaults(func=cmd_dispatch)
    s = sub.add_parser('list'); s.add_argument('--limit', type=int, default=10); s.set_defaults(func=cmd_list)
    args = ap.parse_args(); args.func(args)


if __name__ == '__main__':
    main()
