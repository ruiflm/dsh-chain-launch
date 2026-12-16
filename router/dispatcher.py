import argparse
import json
import os
import shutil
import subprocess
import sys
import time

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
ROUTER = os.path.join(HERE, 'router.py')
ROLES = os.path.join(os.path.dirname(HERE), 'registry', 'roles.json')
REQ_ROOT = os.path.join(HERE, 'requests')
for d in ('inbox', 'processing', 'done', 'failed'):
    os.makedirs(os.path.join(REQ_ROOT, d), exist_ok=True)
LOG = os.path.join(REQ_ROOT, 'dispatcher.jsonl')


def roles():
    return json.load(open(ROLES, encoding='utf-8'))


def move(src, dst_dir, name=None):
    dst = os.path.join(REQ_ROOT, dst_dir, name or os.path.basename(src))
    shutil.move(src, dst)
    return dst


def log(obj):
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(json.dumps(obj, ensure_ascii=False) + '\n')


def process(path, opts=None):
    opts = opts or {}
    data = json.load(open(path, encoding='utf-8'))
    rid = data.get('id') or os.path.basename(path)[:-5]
    src = data.get('from')
    role = roles().get(src)
    proc = move(path, 'processing')
    base = {'id': rid, 'from': src, 'task': data.get('task')}
    if not role or role.get('status') == 'archived' or role.get('link_only'):
        res = {**base, 'state': 'failed', 'reason': 'source not executable'}
        json.dump(res, open(os.path.join(REQ_ROOT, 'failed', rid + '.result.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
        shutil.move(proc, os.path.join(REQ_ROOT, 'failed', os.path.basename(proc)))
        log(res)
        return res
    cmd = [sys.executable, ROUTER, 'dispatch', '--task', data['task'], '--from', src,
           '--criteria', data.get('criteria') or '按 RECEIPT 四要素回执，结论与任务匹配']
    # Permission defaults come from the target session's bound capability envelope.
    # A request may only explicitly ask for equal or narrower permission.
    if data.get('permission_mode'):
        cmd += ['--permission-mode', data['permission_mode']]
    if data.get('target'):
        cmd += ['--to', data['target']]
    cmd += ['--concurrent-policy', str(opts.get('concurrent_policy', 'warn')),
            '--stale-seconds', str(opts.get('stale_seconds', 1800)),
            '--max-inflight-total', str(opts.get('max_inflight_total', 0)),
            '--max-inflight-per-source', str(opts.get('max_inflight_per_source', 0))]
    p = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=900,
                       env={**os.environ, 'PYTHONIOENCODING': 'utf-8', 'PYTHONUTF8': '1'})
    try:
        j = json.loads((p.stdout or '').strip())
    except Exception:
        j = {'stderr': (p.stderr or '')[-1000:], 'stdout': (p.stdout or '')[-1000:]}
    ok = p.returncode == 0 and j.get('state') == 'done'
    res = {**base, 'state': 'done' if ok else 'failed', 'exit': p.returncode,
           'temp_code': j.get('code'), 'result': j.get('result', ''),
           'capability': j.get('capability'), 'failure_code': j.get('code'),
           'stderr': (p.stderr or '')[-1000:], 'at': time.time()}
    dst = 'done' if ok else 'failed'
    json.dump(res, open(os.path.join(REQ_ROOT, dst, rid + '.result.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    shutil.move(proc, os.path.join(REQ_ROOT, dst, os.path.basename(proc)))
    log(res)
    return res


def scan(opts=None):
    out = []
    inbox = os.path.join(REQ_ROOT, 'inbox')
    for n in sorted(os.listdir(inbox)):
        if n.endswith('.json'):
            out.append(process(os.path.join(inbox, n), opts))
    return out


def main():
    ap = argparse.ArgumentParser(description='半自动专项需求分发器')
    s = ap.add_mutually_exclusive_group()
    s.add_argument('--once', action='store_true')
    s.add_argument('--watch', action='store_true')
    ap.add_argument('--interval', type=int, default=30)
    ap.add_argument('--concurrent-policy', choices=['warn', 'block_same_target'], default='warn')
    ap.add_argument('--stale-seconds', type=int, default=1800)
    ap.add_argument('--max-inflight-total', type=int, default=0)
    ap.add_argument('--max-inflight-per-source', type=int, default=0)
    args = ap.parse_args()
    opts = {'concurrent_policy': args.concurrent_policy, 'stale_seconds': args.stale_seconds,
            'max_inflight_total': args.max_inflight_total, 'max_inflight_per_source': args.max_inflight_per_source}
    if args.watch:
        print(json.dumps({'watch': True, 'interval': args.interval}, ensure_ascii=False), flush=True)
        while True:
            for r in scan(opts):
                print(json.dumps(r, ensure_ascii=False), flush=True)
            time.sleep(max(5, args.interval))
    else:
        print(json.dumps({'processed': scan(opts)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
