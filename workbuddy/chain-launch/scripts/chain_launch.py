#!/usr/bin/env python3
"""Chain Launch portable CLI (WorkBuddy skill). Python 3 standard library only."""
import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def emit(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False, indent=2))
    sys.exit(code)


def root_of(args):
    root = args.root or os.environ.get("CHAIN_LAUNCH_HOME") or ""
    if not root.strip():
        raise SystemExit("[ERR] 需要 --root <部署目录> 或环境变量 CHAIN_LAUNCH_HOME")
    return os.path.abspath(root)


def reg_paths(root):
    return os.path.join(root, "registry", "registry.json"), os.path.join(root, "registry", "roles.json")


def read_json(p, fallback):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def load_registry(root):
    rp, lp = reg_paths(root)
    reg = read_json(rp, {"projects": [], "sessions": [], "active_codes": []})
    roles = read_json(lp, {})
    return reg, roles


def ensure_dirs(root):
    for d in ("registry", "receipts", "dispatches", "notices",
              "router/requests/inbox", "router/requests/processing",
              "router/requests/done", "router/requests/failed"):
        os.makedirs(os.path.join(root, d), exist_ok=True)


def connect_db(root):
    con = sqlite3.connect(os.path.join(root, "router.db"), timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA busy_timeout=10000")
    con.execute("""CREATE TABLE IF NOT EXISTS dispatches(
      serial INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, from_code TEXT, to_code TEXT,
      task TEXT, state TEXT, result TEXT, log TEXT, created_at REAL, updated_at REAL)""")
    con.commit()
    return con


def score(task, role, projects):
    t = str(task or "").lower()
    s = 0
    for kw in (role.get("keywords") or []):
        if str(kw).lower() in t:
            s += 2
    proj = next((p for p in projects if p.get("code") == role.get("project")), None)
    if proj:
        if proj.get("name") and str(proj["name"]).lower() in t:
            s += 1
        if proj.get("path") and str(proj["path"]).lower() in t:
            s += 1
    if role.get("main_task") and str(role["main_task"]).lower() in t:
        s += 3
    return s


def choose(reg, roles, task, source, to=None, force=False):
    if to:
        if to not in roles:
            raise SystemExit("[ERR] 未知目标代号: " + to)
        role = roles[to]
        proj = next((p for p in reg.get("projects", []) if p.get("code") == role.get("project")), {})
        return {"code": to, "project": role.get("project"), "main_task": role.get("main_task", ""),
                "path": proj.get("path", ""), "score": score(task, role, reg.get("projects", []))}, []
    candidates = []
    for code, role in roles.items():
        if code == source or role.get("status") == "archived" or role.get("link_only"):
            continue
        candidates.append({"code": code, "score": score(task, role, reg.get("projects", [])),
                           "project": role.get("project"), "main_task": role.get("main_task", "")})
    candidates.sort(key=lambda c: (-c["score"], c["code"]))
    top = candidates[0] if candidates else None
    ties = [c for c in candidates if top and c["score"] == top["score"]]
    if not top or top["score"] <= 0:
        raise SystemExit("[ERR] 无匹配目标：请在 roles.json 增加关键词或使用 --to 指定目标")
    if len(ties) > 1 and not force:
        raise SystemExit("[ERR] 路由并列，请使用 --to 指定目标或 --force")
    role = roles[top["code"]]
    proj = next((p for p in reg.get("projects", []) if p.get("code") == role.get("project")), {})
    return {"code": top["code"], "project": role.get("project"), "main_task": role.get("main_task", ""),
            "path": proj.get("path", ""), "score": top["score"]}, candidates[:10]


def derive_requests(root, limit=10, stale_seconds=1800):
    out = []
    base = os.path.join(root, "router", "requests")
    for stage in ("processing", "inbox", "done", "failed"):
        d = os.path.join(base, stage)
        if not os.path.isdir(d):
            continue
        for name in os.listdir(d):
            if not name.endswith(".json"):
                continue
            is_result = name.endswith(".result.json")
            if stage in ("done", "failed") and not is_result:
                continue
            if stage in ("inbox", "processing") and is_result:
                continue
            p = os.path.join(d, name)
            try:
                st = os.stat(p)
            except OSError:
                continue
            j = read_json(p, {})
            age = max(0, int(time.time() - st.st_mtime))
            pending = stage in ("inbox", "processing")
            stale = pending and age > stale_seconds
            temp_code = j.get("temp_code")
            receipt_present = bool(temp_code and os.path.exists(os.path.join(root, "receipts", str(temp_code) + ".md")))
            if stage == "failed":
                eff = "failed"
            elif pending:
                eff = "stale_pending" if stale else "pending_or_inflight"
            elif receipt_present:
                eff = "returned_unverified"
            elif j.get("state") == "done":
                eff = "done_without_receipt"
            else:
                eff = str(j.get("state") or stage)
            out.append({"stage": stage, "id": j.get("id") or name.replace(".json", ""),
                        "from": j.get("from"), "target": j.get("target") or j.get("to"),
                        "state": j.get("state") or j.get("status") or stage,
                        "task": str(j.get("task") or "")[:120], "temp_code": temp_code,
                        "receipt_present": receipt_present, "effective_state": eff,
                        "age_seconds": age, "stale": stale, "file": os.path.relpath(p, root)})
    out.sort(key=lambda r: r["file"])
    return out[:limit]


def append_ledger(root, cells):
    path = os.path.join(root, "ledger.md")
    row = "| " + " | ".join(str(c).replace("|", "/").replace("\r", " ").replace("\n", " ").strip() for c in cells) + " |"
    header = ["# 链式启动台账", "", "> 追加式、零删除。", "",
              "| 链 | 跳 | 派发件 | 承接方 | 状态 | 判据／证据 | 复检点 | 驱动方式 |",
              "|---|---|---|---|---|---|---|---|"]
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(header) + "\n")
    try:
        with open(path, encoding="utf-8") as f:
            if any(line.rstrip("\r\n") == row for line in f):
                return "skipped-duplicate"
    except OSError:
        pass
    data = (row + "\n").encode("utf-8")
    for attempt in range(6):
        try:
            with open(path, "ab") as f:
                f.seek(0, os.SEEK_END)
                if f.tell() > 0:
                    with open(path, "rb") as r:
                        r.seek(-1, os.SEEK_END)
                        needs_nl = r.read(1) != b"\n"
                    if needs_nl:
                        f.write(b"\n")
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            return "appended"
        except OSError:
            if attempt == 5:
                raise
            time.sleep(0.1 * (attempt + 1))


def cmd_init(args):
    root = root_of(args)
    ensure_dirs(root)
    rp, lp = reg_paths(root)
    tpl = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "templates")
    created = []
    for src_name, dst in (("registry.example.json", rp), ("roles.example.json", lp)):
        if not os.path.exists(dst):
            src = os.path.join(tpl, src_name)
            if os.path.exists(src):
                with open(src, encoding="utf-8") as f:
                    content = f.read()
                with open(dst, "w", encoding="utf-8", newline="\n") as f:
                    f.write(content)
                created.append(dst)
    emit({"ok": True, "root": root, "created": created, "note": "请编辑 registry.json / roles.json 为你的项目路径与会话代号"})


def cmd_route(args):
    root = root_of(args)
    reg, roles = load_registry(root)
    top, cands = choose(reg, roles, args.task, args.from_code, args.to, args.force)
    emit({"selected": top, "candidates": cands, "read_only": True, "note": "只读预览，不写入、不派发"})


def cmd_request(args):
    root = root_of(args)
    ensure_dirs(root)
    reg, roles = load_registry(root)
    top, _ = choose(reg, roles, args.task, args.from_code, args.to, args.force)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    rid = "REQ-%s-%s" % (stamp, os.urandom(3).hex())
    obj = {"id": rid, "from": args.from_code, "target": top["code"], "task": args.task,
           "criteria": args.criteria, "state": "queued", "created_at": time.time()}
    path = os.path.join(root, "router", "requests", "inbox", rid + ".json")
    tmp = path + ".tmp-" + str(os.getpid())
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.flush(); os.fsync(f.fileno())
    os.replace(tmp, path)
    emit({"ok": True, "id": rid, "target": top["code"], "request_file": path})


def cmd_status(args):
    root = root_of(args)
    reg, roles = load_registry(root)
    recent = derive_requests(root, 10, args.stale_seconds)
    summary = {}
    for r in recent:
        summary[r["effective_state"]] = summary.get(r["effective_state"], 0) + 1
    receipts = []
    rd = os.path.join(root, "receipts")
    if os.path.isdir(rd):
        for n in os.listdir(rd):
            if n.endswith(".md"):
                p = os.path.join(rd, n)
                receipts.append({"name": n, "bytes": os.path.getsize(p), "at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(os.path.getmtime(p)))})
    receipts.sort(key=lambda x: x["at"], reverse=True)
    emit({"root": root, "projects": len(reg.get("projects", [])), "sessions": len(reg.get("sessions", [])),
          "roles": len(roles), "recentRequests": recent, "requestSummary": summary,
          "staleCount": sum(1 for r in recent if r["stale"]), "staleSeconds": args.stale_seconds,
          "recentReceipts": receipts[:6],
          "stateNote": "returned_unverified=已收回报未核验执行；stale_pending=仅告警不改状态；回执≠已执行/已授权/已验收"})


def cmd_dispatch(args):
    root = root_of(args)
    ensure_dirs(root)
    reg, roles = load_registry(root)
    top, cands = choose(reg, roles, args.task, args.from_code, args.to, args.force)
    path = top.get("path") or ""
    worker_cmd = args.worker_cmd or os.environ.get("CHAIN_LAUNCH_WORKER_CMD") or ""
    if not worker_cmd:
        cfg = read_json(os.path.join(root, "chain-launch.config.json"), {})
        worker_cmd = cfg.get("workerCmd", "")
    if args.dry_run:
        emit({"dry_run": True, "selected": top, "candidates": cands, "note": "只读预览：不写入数据库/台账/回执，不调用 worker"})
    if not worker_cmd:
        raise SystemExit("[ERR] 未配置 worker 命令：请用 --worker-cmd、CHAIN_LAUNCH_WORKER_CMD 或 chain-launch.config.json 的 workerCmd")
    if not path or not os.path.isdir(path):
        raise SystemExit("[ERR] 目标项目目录不存在: " + str(path))
    con = connect_db(root)
    now = time.time()
    active = []
    for r in con.execute("SELECT code,from_code,to_code,state,created_at FROM dispatches WHERE state IN ('pending','running') AND created_at>?", (now - 86400,)).fetchall():
        item = dict(r); item["age_seconds"] = round(now - (item.get("created_at") or now), 1); active.append(item)
    stale = [r for r in active if r["age_seconds"] > args.stale_seconds]
    fresh = [r for r in active if r["age_seconds"] <= args.stale_seconds]
    concurrent = [r for r in fresh if r.get("to_code") == top["code"]]
    own = [r for r in fresh if r.get("from_code") == args.from_code]
    if stale:
        print("WARN stale pending/running dispatch(es): " + ", ".join(str(r["code"]) for r in stale), file=sys.stderr)
    if concurrent:
        print("WARN concurrent dispatch(es) to %s: %s" % (top["code"], ", ".join(str(r["code"]) for r in concurrent)), file=sys.stderr)
    if args.max_inflight_total > 0 and len(fresh) >= args.max_inflight_total:
        emit({"blocked": True, "reason": "inflight_quota", "quota": "total=%d/%d" % (len(fresh), args.max_inflight_total), "selected": top, "executed": False}, 2)
    if args.max_inflight_per_source > 0 and len(own) >= args.max_inflight_per_source:
        emit({"blocked": True, "reason": "inflight_quota", "quota": "per_source=%d/%d" % (len(own), args.max_inflight_per_source), "selected": top, "executed": False}, 2)
    if concurrent and args.concurrent_policy == "block_same_target":
        notice = os.path.join(root, "notices", "CONCURRENCY-%s-%s.md" % (time.strftime("%Y%m%d-%H%M%S"), top["code"]))
        with open(notice, "w", encoding="utf-8", newline="\n") as f:
            f.write("# 并发派发阻断\n\n- 发起方：%s\n- 目标：%s\n- 活跃：%s\n\n仅告警工件，不自动重试或取消。\n" % (args.from_code, top["code"], ", ".join(str(r["code"]) for r in concurrent)))
        emit({"blocked": True, "reason": "concurrent_dispatch", "policy": args.concurrent_policy, "selected": top, "concurrent_warnings": concurrent, "stale_warnings": stale, "notice": notice, "executed": False}, 2)
    cur = con.execute("INSERT INTO dispatches(from_code,to_code,task,state,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                      (args.from_code, top["code"], args.task, "pending", now, now))
    serial = cur.lastrowid
    code = "%s-%03d-%s" % (args.from_code, serial, top["code"])
    con.execute("UPDATE dispatches SET code=? WHERE serial=?", (code, serial)); con.commit()
    disp_path = os.path.join(root, "dispatches", code + ".md")
    with open(disp_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("# 派发任务 %s\n\n- 派发方：%s\n- 受派方：%s（%s）\n- 任务：%s\n- 判据：%s\n" % (code, args.from_code, top["code"], top.get("main_task", ""), args.task, args.criteria))
    append_ledger(root, ["C-AUTO", str(serial), "TRIGGER " + code, top["code"], "待回流", args.task[:100], code + ".md", "chain_launch"])
    prompt = "你是临时派发会话 %s。\n派发方：%s；受派方：%s。\n任务：%s\n判据：%s\n完成后输出 JSON：{\"exit\":0,\"result\":\"RECEIPT 结论/证据/未办/边界\"}。\n" % (code, args.from_code, top["code"], args.task, args.criteria)
    prompt_file = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".md", delete=False, newline="\n") as pf:
            pf.write(prompt); prompt_file = pf.name
        cmd = worker_cmd.replace("{prompt_file}", prompt_file).replace("{cwd}", path).replace("{code}", code).replace("{target}", top["code"]).replace("{from}", args.from_code)
        started = time.time()
        try:
            child_env = os.environ.copy()
            child_env.setdefault("PYTHONIOENCODING", "utf-8")
            child_env.setdefault("PYTHONUTF8", "1")
            proc = subprocess.run(cmd, shell=True, cwd=path, input=prompt, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=args.timeout, env=child_env)
            rc, stdout, stderr = proc.returncode, proc.stdout or "", proc.stderr or ""
        except subprocess.TimeoutExpired:
            rc, stdout, stderr = 124, "", "worker timed out after %ss" % args.timeout
        result, worker_exit = stdout.strip(), rc
        for line in reversed(stdout.splitlines()):
            if line.strip().startswith("{"):
                try:
                    j = json.loads(line)
                    result = str(j.get("result") or result)
                    worker_exit = int(j.get("exit", rc))
                    break
                except Exception:
                    pass
        state = "done" if rc == 0 and worker_exit == 0 else "failed"
        finished = time.time()
        receipt_md = os.path.join(root, "receipts", code + ".md")
        with open(receipt_md, "w", encoding="utf-8", newline="\n") as f:
            f.write("# RECEIPT · %s\n\n%s\n" % (code, result))
        payload = {"schema_version": "1", "receipt_code": code, "from": args.from_code, "to": top["code"], "state": state,
                   "derived_state": "failed" if state == "failed" else "returned_unverified", "exit": worker_exit,
                   "started_at": started, "finished_at": finished, "result_chars": len(result), "result_summary": result[:1200],
                   "dispatch_file": disp_path, "receipt_file": receipt_md, "detail_path": receipt_md}
        json_ok = True
        try:
            json_path = os.path.splitext(receipt_md)[0] + ".json"
            tmp = json_path + ".tmp-" + str(os.getpid())
            with open(tmp, "w", encoding="utf-8", newline="\n") as jf:
                json.dump(payload, jf, ensure_ascii=False, indent=2); jf.flush(); os.fsync(jf.fileno())
            os.replace(tmp, json_path)
        except Exception as e:
            json_ok = False; print("WARN structured receipt write failed: " + str(e), file=sys.stderr)
        con.execute("UPDATE dispatches SET state=?,result=?,log=?,updated_at=? WHERE serial=?", (state, result[:3000], stderr[-1000:], time.time(), serial)); con.commit()
        append_ledger(root, ["C-AUTO", str(serial), "RECEIPT " + code, top["code"], "已回流" if state == "done" else "已升级", "exit=%s; %s" % (worker_exit, result[:100]), code + ".md", "chain_launch"])
        emit({"code": code, "selected": top, "state": state, "exit": worker_exit, "result_summary": result[:1200],
              "receipt_file": receipt_md, "json_receipt": json_ok, "dispatch_file": disp_path,
              "concurrent_warnings": concurrent, "stale_warnings": stale, "derived_state": payload["derived_state"]})
    finally:
        if prompt_file:
            try: os.unlink(prompt_file)
            except OSError: pass


def cmd_append_ledger(args):
    root = root_of(args)
    ensure_dirs(root)
    allowed = ["待回流", "已回流", "已通报", "已升级", "已闭环", "不纳入", "冻结"]
    if args.state not in allowed:
        raise SystemExit("[ERR] state 必须是: " + "|".join(allowed))
    if not args.doc.strip() or not args.owner.strip():
        raise SystemExit("[ERR] --doc 与 --owner 必填")
    status = append_ledger(root, [args.chain, args.jump, args.doc, args.owner, args.state, args.note, args.checkpoint, "cli"])
    emit({"ok": True, "ledger": os.path.join(root, "ledger.md"), "status": status})


def main():
    ap = argparse.ArgumentParser(prog="chain_launch", description="Chain Launch portable CLI (WorkBuddy skill)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("init", "status", "route", "request", "dispatch", "append-ledger"):
        s = sub.add_parser(name); s.add_argument("--root", default=None)
        if name in ("route", "request", "dispatch"):
            s.add_argument("--task", required=True); s.add_argument("--from", dest="from_code", required=True); s.add_argument("--to")
            s.add_argument("--force", action="store_true")
        if name in ("route", "request", "dispatch"):
            s.set_defaults(func=cmd_route if name == "route" else cmd_request if name == "request" else cmd_dispatch)
        if name == "init": s.set_defaults(func=cmd_init)
        if name == "status":
            s.add_argument("--stale-seconds", type=int, default=1800); s.set_defaults(func=cmd_status)
        if name == "request":
            s.add_argument("--criteria", default="按 RECEIPT 四要素回执：结论/证据/未办/边界")
        if name == "dispatch":
            s.add_argument("--criteria", default="按 RECEIPT 四要素回执：结论/证据/未办/边界")
            s.add_argument("--worker-cmd", default=""); s.add_argument("--timeout", type=int, default=600)
            s.add_argument("--dry-run", action="store_true")
            s.add_argument("--concurrent-policy", choices=["warn", "block_same_target"], default="warn")
            s.add_argument("--stale-seconds", type=int, default=1800)
            s.add_argument("--max-inflight-total", type=int, default=0)
            s.add_argument("--max-inflight-per-source", type=int, default=0)
        if name == "append-ledger":
            s.add_argument("--chain", required=True); s.add_argument("--jump", default="1"); s.add_argument("--doc", required=True)
            s.add_argument("--owner", required=True); s.add_argument("--state", required=True); s.add_argument("--note", default=""); s.add_argument("--checkpoint", default="")
    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
