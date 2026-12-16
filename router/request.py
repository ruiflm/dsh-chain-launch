import argparse
import json
import os
import sys
import time
import uuid

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

BASE = os.path.dirname(os.path.abspath(__file__))
REG = os.path.join(os.path.dirname(BASE), 'registry')
ROLES = os.path.join(REG, 'roles.json')
REQ_ROOT = os.path.join(BASE, 'requests')
for d in ('inbox', 'processing', 'done', 'failed'):
    os.makedirs(os.path.join(REQ_ROOT, d), exist_ok=True)


def roles():
    return json.load(open(ROLES, encoding='utf-8'))


def submit(args):
    r = roles()
    role = r.get(args.source)
    if not role:
        raise SystemExit('source code not found: ' + args.source)
    if role.get('status') == 'archived' or role.get('link_only'):
        raise SystemExit('source code is not executable: ' + args.source)
    target = args.target or None
    rid = 'REQ-' + time.strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:6]
    data = {
        'id': rid,
        'from': args.source,
        'target': target,
        'task': args.task,
        'criteria': args.criteria,
        'permission_mode': args.permission_mode,
        'created_at': time.time(),
        'status': 'pending',
    }
    path = os.path.join(REQ_ROOT, 'inbox', rid + '.json')
    json.dump(data, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(json.dumps({'id': rid, 'path': path, 'from': args.source, 'target': target}, ensure_ascii=False))


def cmd_list(args):
    out = []
    for sub in ('inbox', 'processing', 'done', 'failed'):
        d = os.path.join(REQ_ROOT, sub)
        for n in sorted(os.listdir(d)):
            if not n.endswith('.json') or '.result.' in n:
                continue
            try:
                j = json.load(open(os.path.join(d, n), encoding='utf-8'))
            except Exception:
                continue
            out.append({'id': j.get('id', n), 'stage': sub, 'from': j.get('from'),
                        'target': j.get('target'), 'task': j.get('task'), 'status': j.get('status')})
    print(json.dumps(out, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser(description='跨会话专项需求提交')
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('submit')
    s.add_argument('--from', dest='source', required=True)
    s.add_argument('--task', required=True)
    s.add_argument('--target')
    s.add_argument('--criteria', default='按 RECEIPT 四要素回执，结论与任务匹配')
    s.add_argument('--permission-mode', default='read-only')
    s.set_defaults(func=submit)
    s = sub.add_parser('list'); s.set_defaults(func=cmd_list)
    args = ap.parse_args(); args.func(args)


if __name__ == '__main__':
    main()
