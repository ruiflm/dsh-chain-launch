#!/usr/bin/env python3
"""Minimal worker demo for Chain Launch. It only echoes a deterministic test receipt; replace with your own worker."""
import argparse
import json
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task-file", default="")
    args = ap.parse_args()
    prompt = sys.stdin.read()
    if args.task_file:
        try:
            with open(args.task_file, encoding="utf-8") as f:
                prompt = f.read()
        except OSError:
            pass
    task = prompt.strip().splitlines()[0] if prompt.strip() else "(empty task)"
    print(json.dumps({"exit": 0, "result": "RECEIPT\n结论：worker demo 已收到任务（未执行真实工作）\n证据：task=" + task[:160] + "\n未办：真实执行需替换 worker\n边界：demo only"}, ensure_ascii=False))


if __name__ == "__main__":
    main()
