import argparse
import json
import os
import sqlite3
import subprocess
import sys
import time
import hashlib
import re

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.path.dirname(HERE)  # _chain_launch
DB = os.path.join(HERE, 'scheduler.db')
LEDGER = os.path.join(os.path.dirname(BASE), '链式启动台账.md')
ADAPTER = os.path.join(BASE, 'tools', 'dsh-chain-adapter.ps1')
HISTORY_CLI = os.environ.get('CHAIN_LAUNCH_CTX_HISTORY', '')
WS = os.path.join(os.environ.get('USERPROFILE', os.path.expanduser('~')), '.dsh', 'storages', 'workspace.json')
TOOLS = os.path.join(BASE, 'tools')
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)
from ledger_io import append_ledger_row


def connect():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA busy_timeout=10000')
    return con


def schema(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, name TEXT, path TEXT UNIQUE, priority INTEGER DEFAULT 100,
      enabled INTEGER DEFAULT 1, created_at REAL
    );
    CREATE TABLE IF NOT EXISTS project_deps(
      project_id TEXT, depends_on TEXT, PRIMARY KEY(project_id, depends_on)
    );
    CREATE TABLE IF NOT EXISTS jobs(
      id TEXT PRIMARY KEY, project_id TEXT, level INTEGER DEFAULT 2,
      task TEXT, chain_task TEXT, depends_on TEXT, session_id TEXT,
      status TEXT DEFAULT 'pending', result TEXT, log_path TEXT,
      created_at REAL, updated_at REAL
    );
    ''')


def now():
    return time.time()


def load_projects_from_workspace(con):
    if not os.path.exists(WS):
        return 0
    ws = json.load(open(WS, encoding='utf-8'))
    n = 0
    for wid, w in (ws.get('tables', {}).get('workspaces') or {}).items():
        path = w.get('path')
        if not path:
            continue
        con.execute('''INSERT INTO projects(id,name,path,priority,enabled,created_at)
                       VALUES(?,?,?,?,1,?)
                       ON CONFLICT(id) DO UPDATE SET name=excluded.name,path=excluded.path''',
                    (wid, w.get('title') or os.path.basename(path), path, 100, now()))
        n += 1
    con.commit()
    return n


def resolve_project(con, ref):
    if not ref:
        return None
    ref = ref.strip()
    r = con.execute('SELECT * FROM projects WHERE id=? OR name=? OR path=?', (ref, ref, ref)).fetchone()
    if r:
        return r
    # path suffix match
    r = con.execute('SELECT * FROM projects WHERE path LIKE ? OR name LIKE ?', ('%' + ref + '%', '%' + ref + '%')).fetchone()
    return r


def topo_projects(con):
    rows = {r['id']: r for r in con.execute('SELECT * FROM projects WHERE enabled=1')}
    deps = {pid: set() for pid in rows}
    for r in con.execute('SELECT * FROM project_deps'):
        if r['project_id'] in deps and r['depends_on'] in deps:
            deps[r['project_id']].add(r['depends_on'])
    order, done = [], set()
    while len(order) < len(rows):
        progressed = False
        for pid in sorted(rows, key=lambda x: (rows[x]['priority'], rows[x]['name'] or '')):
            if pid in done:
                continue
            if deps[pid] <= done:
                order.append(rows[pid]); done.add(pid); progressed = True
        if not progressed:
            raise SystemExit('level-1 dependency cycle or missing dependency')
    return order


def topo_jobs(con, project_id):
    rows = [r for r in con.execute("SELECT * FROM jobs WHERE project_id=? AND level=2", (project_id,))]
    by = {r['id']: r for r in rows}
    deps = {}
    for r in rows:
        ds = {x.strip() for x in (r['depends_on'] or '').split(',') if x.strip()}
        deps[r['id']] = {d for d in ds if d in by}
    order, done = [], set()
    while len(order) < len(by):
        progressed = False
        for jid in sorted(by):
            if jid in done:
                continue
            if deps[jid] <= done:
                order.append(by[jid]); done.add(jid); progressed = True
        if not progressed:
            raise SystemExit(f'level-2 dependency cycle in project {project_id}')
    return order


def history_chain(task, cwd, limit=4, budget=1500):
    if not os.path.exists(HISTORY_CLI):
        return ''
    try:
        p = subprocess.run(['cmd', '/c', HISTORY_CLI, 'chain', '--task', task, '--cwd', cwd,
                            '--limit', str(limit), '--budget', str(budget), '--json'],
                           capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=90)
        if p.returncode != 0:
            return ''
        j = json.loads(p.stdout.strip())
        return j.get('launch_prompt') or ''
    except Exception:
        return ''


def build_prompt(con, job, project):
    parts = [job['task']]
    prev = con.execute("SELECT * FROM jobs WHERE project_id=? AND status='done' AND id!=? ORDER BY updated_at DESC LIMIT 1",
                       (project['id'], job['id'])).fetchone()
    if prev and prev['result']:
        parts.append(f"\n[二级会话链上下文] 上一跳 {prev['id']} 的结果：\n{prev['result'][:1200]}")
    # cross-project level-1 context: results from projects this project depends on
    for dep in con.execute('SELECT * FROM project_deps WHERE project_id=?', (project['id'],)):
        d = con.execute('SELECT * FROM jobs WHERE project_id=? AND status=\'done\' ORDER BY updated_at DESC LIMIT 1', (dep['depends_on'],)).fetchone()
        if d and d['result']:
            parts.append(f"\n[一级项目依赖上下文] {dep['depends_on']} 最近结果：\n{d['result'][:800]}")
    if job['chain_task']:
        ch = history_chain(job['chain_task'], project['path'])
        if ch:
            parts.append('\n[历史任务链]\n' + ch[:2000])
    return '\n'.join(parts)[:6000]


def dispatch(prompt, project, mode='read-only', timeout=600):
    cmd = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ADAPTER,
           'run', '--dir', project['path'], '--permission-mode', mode,
           '--max-steps', '40', '-p', '--output-format', 'json']
    t0 = time.time()
    p = subprocess.run(cmd, input=prompt, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=timeout)
    sec = round(time.time() - t0, 2)
    result, subtype = '', None
    lines = [l for l in (p.stdout or '').splitlines() if l.strip()]
    for line in reversed(lines):
        if line.strip().startswith('{'):
            try:
                j = json.loads(line)
                result = str(j.get('result') or '')
                subtype = j.get('subtype')
                break
            except Exception:
                pass
    return {'exit': p.returncode, 'seconds': sec, 'result': result, 'subtype': subtype,
            'stdout': (p.stdout or '')[-2000:], 'stderr': (p.stderr or '')[-2000:]}


def ledger_row(chain, jump, doc, owner, state, note, checkpoint, driver='scheduler'):
    append_ledger_row(LEDGER, [chain, jump, doc, owner, state, note, checkpoint, driver])


def cmd_init(args):
    con = connect(); schema(con)
    n = load_projects_from_workspace(con)
    print(json.dumps({'db': DB, 'projects': n}, ensure_ascii=False))


def cmd_projects(args):
    con = connect(); schema(con)
    if args.discover:
        load_projects_from_workspace(con)
    rows = [dict(r) for r in con.execute('SELECT * FROM projects ORDER BY priority,name')]
    for r in rows:
        deps = [d['depends_on'] for d in con.execute('SELECT depends_on FROM project_deps WHERE project_id=?', (r['id'],))]
        r['depends_on'] = deps
    print(json.dumps(rows, ensure_ascii=False, indent=2))


def cmd_add_dep(args):
    con = connect(); schema(con)
    a = resolve_project(con, args.project); b = resolve_project(con, args.depends_on)
    if not a or not b:
        raise SystemExit('project not found')
    con.execute('INSERT OR IGNORE INTO project_deps(project_id,depends_on) VALUES(?,?)', (a['id'], b['id']))
    con.commit(); print(json.dumps({'project': a['name'], 'depends_on': b['name']}, ensure_ascii=False))


def cmd_add_job(args):
    con = connect(); schema(con)
    p = resolve_project(con, args.project)
    if not p:
        raise SystemExit('project not found')
    jid = args.id or ('J-' + hashlib.sha1(f"{p['id']}|{args.task}|{time.time()}".encode()).hexdigest()[:8])
    con.execute('''INSERT INTO jobs(id,project_id,level,task,chain_task,depends_on,status,created_at,updated_at)
                   VALUES(?,?,?,?,?,?, 'pending', ?, ?)''',
                (jid, p['id'], args.level, args.task, args.chain_task or '', args.depends_on or '', now(), now()))
    con.commit(); print(json.dumps({'job': jid, 'project': p['name'], 'task': args.task}, ensure_ascii=False))


def cmd_plan(args):
    con = connect(); schema(con)
    plan = []
    for p in topo_projects(con):
        jobs = topo_jobs(con, p['id'])
        plan.append({'project': p['name'], 'path': p['path'], 'jobs': [{'id': j['id'], 'status': j['status'], 'task': j['task']} for j in jobs]})
    print(json.dumps(plan, ensure_ascii=False, indent=2))


def cmd_run(args):
    con = connect(); schema(con)
    executed = []
    for p in topo_projects(con):
        jobs = topo_jobs(con, p['id'])
        for j in jobs:
            if j['status'] == 'done' and not args.force:
                continue
            if args.max_jobs and len(executed) >= args.max_jobs:
                break
            prompt = build_prompt(con, j, p)
            rec = {'job': j['id'], 'project': p['name'], 'path': p['path'], 'prompt_chars': len(prompt)}
            con.execute("UPDATE jobs SET status='running',updated_at=? WHERE id=?", (now(), j['id']))
            con.commit()
            if args.dry_run:
                rec['dry_run'] = True
                executed.append(rec)
                con.execute("UPDATE jobs SET status='pending',updated_at=? WHERE id=?", (now(), j['id']))
                con.commit()
                continue
            try:
                r = dispatch(prompt, p, args.permission_mode, args.timeout)
                rec.update({'exit': r['exit'], 'seconds': r['seconds'], 'result': r['result'][:500]})
                ok = r['exit'] == 0
                con.execute('''UPDATE jobs SET status=?,result=?,log_path=?,updated_at=? WHERE id=?''',
                            ('done' if ok else 'failed', r['result'], f"exit={r['exit']} sec={r['seconds']}", now(), j['id']))
                con.commit()
                ledger_row('C-SCH', j['id'], j['task'][:60], p['name'],
                           '已闭环' if ok else '已升级',
                           f"exit={r['exit']}; sec={r['seconds']}; {r['result'][:80]}", 'scheduler')
                executed.append(rec)
                if not ok and args.stop_on_error:
                    break
            except Exception as e:
                con.execute("UPDATE jobs SET status='failed',result=?,updated_at=? WHERE id=?", (str(e)[:500], now(), j['id']))
                con.commit()
                rec['error'] = str(e)[:300]
                executed.append(rec)
                if args.stop_on_error:
                    break
        if args.max_jobs and len(executed) >= args.max_jobs:
            break
    print(json.dumps({'executed': executed}, ensure_ascii=False, indent=2))


def cmd_status(args):
    con = connect(); schema(con)
    jobs = [dict(r) for r in con.execute('SELECT * FROM jobs ORDER BY project_id,created_at')]
    stats = {}
    for j in jobs:
        stats[j['status']] = stats.get(j['status'], 0) + 1
    print(json.dumps({'db': DB, 'jobs': jobs, 'by_status': stats}, ensure_ascii=False, indent=2))


def cmd_reset(args):
    con = connect(); schema(con)
    n = con.execute('DELETE FROM jobs').rowcount
    if args.deps:
        con.execute('DELETE FROM project_deps')
    con.commit()
    print(json.dumps({'jobs_removed': n, 'deps_cleared': bool(args.deps)}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser(description='DSH 跨项目/跨会话二级调度器')
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('init'); s.set_defaults(func=cmd_init)
    s = sub.add_parser('projects'); s.add_argument('--discover', action='store_true'); s.set_defaults(func=cmd_projects)
    s = sub.add_parser('add-dep'); s.add_argument('--project', required=True); s.add_argument('--depends-on', required=True); s.set_defaults(func=cmd_add_dep)
    s = sub.add_parser('add-job'); s.add_argument('--project', required=True); s.add_argument('--task', required=True); s.add_argument('--id'); s.add_argument('--level', type=int, default=2); s.add_argument('--chain-task'); s.add_argument('--depends-on'); s.set_defaults(func=cmd_add_job)
    s = sub.add_parser('plan'); s.set_defaults(func=cmd_plan)
    s = sub.add_parser('run'); s.add_argument('--dry-run', action='store_true'); s.add_argument('--max-jobs', type=int, default=0); s.add_argument('--permission-mode', default='read-only'); s.add_argument('--timeout', type=int, default=600); s.add_argument('--force', action='store_true'); s.add_argument('--stop-on-error', action='store_true'); s.set_defaults(func=cmd_run)
    s = sub.add_parser('status'); s.set_defaults(func=cmd_status)
    s = sub.add_parser('reset'); s.add_argument('--deps', action='store_true'); s.set_defaults(func=cmd_reset)
    args = ap.parse_args(); args.func(args)


if __name__ == '__main__':
    main()
