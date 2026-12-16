"""CLI for the Chain Launch group orchestrator."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

try:
    from .engine import Orchestrator, OrchestrationError
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from engine import Orchestrator, OrchestrationError


def _emit(value) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


def _load(path: str):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="链式启动 · 受派组任务编排（只通过 router 能力准入执行）")
    p.add_argument("--registry-dir", default=None)
    p.add_argument("--db", default=None)
    sub = p.add_subparsers(dest="command", required=True)
    g = sub.add_parser("groups", help="只读查看组内可执行成员及能力绑定状态")
    g.add_argument("--group")
    s = sub.add_parser("submit", help="提交任务请求 JSON：{source_code,group_id,task,criteria?,risk?,budget?}")
    s.add_argument("--file", required=True)
    pl = sub.add_parser("plan", help="提交/校验不可变计划 JSON；不自动执行")
    pl.add_argument("--request", required=True); pl.add_argument("--spec", required=True); pl.add_argument("--planner", default="manual")
    ap = sub.add_parser("approve", help="重新核对目标能力后由具名批准人批准固定计划")
    ap.add_argument("plan_id"); ap.add_argument("--by", required=True)
    r = sub.add_parser("run", help="运行已批准计划直至完成/升级/取消")
    r.add_argument("plan_id"); r.add_argument("--max-waves", type=int, default=100)
    st = sub.add_parser("status", help="查看计划、节点、尝试、事件与汇总")
    st.add_argument("plan_id"); st.add_argument("--include-results", action="store_true")
    c = sub.add_parser("cancel", help="取消尚未完成计划，不再派发新节点")
    c.add_argument("plan_id"); c.add_argument("--reason", default="")
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        orch = Orchestrator(args.registry_dir, args.db)
        if args.command == "groups":
            if args.group:
                _emit(orch.describe_group(args.group))
            else:
                board = orch._board()
                _emit({"ok": True, "groups": [orch.describe_group(g["id"]) for g in board.get("groups", [])]})
        elif args.command == "submit":
            _emit(orch.submit_request(**_load(args.file)))
        elif args.command == "plan":
            _emit(orch.propose_plan(args.request, _load(args.spec), planner=args.planner))
        elif args.command == "approve":
            _emit(orch.approve_plan(args.plan_id, args.by))
        elif args.command == "run":
            result = orch.run_plan(args.plan_id, max_waves=args.max_waves)
            _emit(_without_results(result))
        elif args.command == "status":
            result = orch.aggregate(args.plan_id)
            _emit(result if args.include_results else _without_results(result))
        elif args.command == "cancel":
            _emit(orch.cancel_plan(args.plan_id, args.reason))
        return 0
    except OrchestrationError as exc:
        _emit(exc.as_dict())
        return 8


def _without_results(report):
    copy = dict(report)
    copy["nodes"] = [{k: v for k, v in n.items() if k != "result"} for n in report.get("nodes", [])]
    return copy


if __name__ == "__main__":
    raise SystemExit(main())
