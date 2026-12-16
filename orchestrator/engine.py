"""Durable, group-scoped orchestration MVP for Chain Launch.

Design boundaries:
* The router remains the only execution primitive. This module never spawns a
  model on its own; RouterExecutor calls router.py dispatch and therefore the
  same target-session capability envelope gate applies to every node attempt.
* Plans are immutable. Approval pins one validated revision; execution writes
  append-only attempt/event records.
* A node is `verified` only when its independent rule verifier accepts an
  attested, nonempty execution result meeting its declared output contract.
* At-least-once execution is forbidden: a dispatching attempt whose lease is
  lost is escalated for reconciliation, never silently replayed.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
CHAIN = HERE.parent
TOOLS = CHAIN / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
from capability_contract import CapabilityError, build_dispatch_binding, public_binding_summary  # noqa: E402

DEFAULT_BUDGET = {
    "max_nodes": 6, "max_depth": 3, "max_concurrency": 2,
    "max_attempts_per_node": 2, "max_total_attempts": 12, "lease_seconds": 900,
}
RISK_RANK = {"read_only": 0, "write": 1, "external": 2}
NODE_KEY_RE = re.compile(r"^[a-z][a-z0-9_-]{0,39}$")
PLAN_PROPOSABLE = ("draft", "blocked_capability")


class OrchestrationError(Exception):
    def __init__(self, code: str, message: str, details: Any = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details

    def as_dict(self) -> dict[str, Any]:
        out = {"ok": False, "code": self.code, "message": self.message}
        if self.details is not None:
            out["details"] = self.details
        return out


class _ClosingConnection(sqlite3.Connection):
    """Commit/rollback on context exit and always release the Windows file handle."""
    def __exit__(self, exc_type, exc, tb):
        try:
            return super().__exit__(exc_type, exc, tb)
        finally:
            self.close()


def _now_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _require(cond: bool, code: str, message: str, details: Any = None) -> None:
    if not cond:
        raise OrchestrationError(code, message, details)


def _str_list(value: Any, field: str, allow_empty: bool = True) -> list[str]:
    _require(isinstance(value, list), "PLAN_INVALID", f"{field} 必须是字符串数组。")
    out = []
    for x in value:
        _require(isinstance(x, str) and x.strip() != "", "PLAN_INVALID", f"{field} 不能含空值/非字符串。")
        out.append(x.strip())
    if not allow_empty:
        _require(len(out) > 0, "PLAN_INVALID", f"{field} 不能为空。")
    return out


class RuleVerifier:
    """Independent deterministic verifier; the executing worker never calls it."""

    def verify(self, node: dict[str, Any], execution: dict[str, Any]) -> dict[str, Any]:
        if not execution.get("ok"):
            code = str(execution.get("error_code") or "EXECUTION_FAILED")
            return {"ok": False, "code": code, "retryable": bool(execution.get("retryable")), "checks": ["execution_not_ok"]}
        if execution.get("attestation_verified") is not True:
            return {"ok": False, "code": "ATTESTATION_NOT_VERIFIED", "retryable": False, "checks": ["target_runtime_attestation_required"]}
        result = execution.get("result")
        if not isinstance(result, str) or not result.strip():
            return {"ok": False, "code": "EMPTY_RESULT", "retryable": True, "checks": ["nonempty_result_required"]}
        text = result.strip()
        contract = node["output_contract"]
        checks: list[str] = ["attestation_verified", "nonempty_result"]
        fmt = contract.get("format")
        if fmt == "json":
            try:
                parsed = json.loads(text)
            except Exception:
                return {"ok": False, "code": "OUTPUT_NOT_JSON", "retryable": True, "checks": checks + ["json_parse_failed"]}
            if contract.get("required_keys"):
                if not isinstance(parsed, dict):
                    return {"ok": False, "code": "OUTPUT_SHAPE_MISMATCH", "retryable": True, "checks": checks + ["json_object_required"]}
                missing = [k for k in contract["required_keys"] if k not in parsed]
                if missing:
                    return {"ok": False, "code": "OUTPUT_REQUIRED_KEYS_MISSING", "retryable": True, "checks": checks + [f"missing:{','.join(missing)}"]}
            checks.append("json_contract")
        elif fmt == "text":
            missing = [s for s in contract.get("required_substrings", []) if s not in text]
            if missing:
                return {"ok": False, "code": "OUTPUT_REQUIRED_TEXT_MISSING", "retryable": True, "checks": checks + ["required_substrings_failed"]}
            checks.append("text_contract")
        else:
            return {"ok": False, "code": "OUTPUT_CONTRACT_UNSUPPORTED", "retryable": False, "checks": ["contract_invalid"]}
        return {"ok": True, "code": "VERIFIED_BY_RULES", "retryable": False, "checks": checks, "verified_at": time.time()}


class RouterExecutor:
    """Execute one node through router.py; target capability gate remains authoritative."""

    NONRETRYABLE = {
        "TARGET_CAPABILITY_UNBOUND", "ENVELOPE_INVALID", "ENVELOPE_TARGET_MISMATCH", "ENVELOPE_HASH_MISMATCH",
        "TARGET_WORKSPACE_MISMATCH", "TARGET_PROFILE_UNAVAILABLE", "TARGET_PROFILE_MISMATCH", "TARGET_RUNTIME_UNAVAILABLE",
        "CAPABILITY_ESCALATION", "TEMP_CODE_TARGET_MISMATCH", "RUNTIME_UNSUPPORTED", "RUNTIME_UNSUPPORTED",
    }

    def __init__(self, router_path: str | os.PathLike[str] | None = None, python_exe: str | None = None):
        self.router_path = str(router_path or CHAIN / "router" / "router.py")
        self.python_exe = python_exe or sys.executable

    def execute(self, context: dict[str, Any]) -> dict[str, Any]:
        node = context["node"]
        cmd = [
            self.python_exe, self.router_path, "dispatch", "--from", context["source_code"], "--to", node["target_code"],
            "--task", context["prompt"], "--criteria", "; ".join(node["acceptance"]),
            "--concurrent-policy", "warn", "--stale-seconds", "1800",
            "--max-inflight-total", str(context["budget"]["max_concurrency"]),
        ]
        # Risk 收敛：只读节点显式申请 read-only，router 只允许等于或低于目标信封权限。
        # 即使目标会话本身具备写权限，编排计划的 read_only 风险也不会被放大执行。
        if node.get("risk") == "read_only":
            cmd += ["--permission-mode", "read-only"]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=context.get("timeout_seconds", 900))
        except subprocess.TimeoutExpired:
            return {"ok": False, "error_code": "ROUTER_TIMEOUT", "retryable": True}
        except Exception as exc:
            return {"ok": False, "error_code": "ROUTER_SPAWN_FAILED", "retryable": False, "error": type(exc).__name__}
        parsed = None
        raw_stdout = (proc.stdout or "").strip()
        # router.py emits pretty-printed multi-line JSON; parse the whole
        # document first, then accept single-line JSON only as a fallback.
        try:
            candidate = json.loads(raw_stdout)
            if isinstance(candidate, dict):
                parsed = candidate
        except Exception:
            pass
        if parsed is None:
            for line in reversed(raw_stdout.splitlines()):
                try:
                    candidate = json.loads(line.strip())
                    if isinstance(candidate, dict):
                        parsed = candidate
                        break
                except Exception:
                    continue
        if not isinstance(parsed, dict):
            return {"ok": False, "error_code": "ROUTER_NO_JSON", "retryable": False, "exit_code": proc.returncode}
        if proc.returncode != 0 or parsed.get("ok") is False:
            code = str(parsed.get("code") or "ROUTER_FAILED")
            return {"ok": False, "error_code": code, "retryable": code not in self.NONRETRYABLE and proc.returncode == 0, "exit_code": proc.returncode}
        if parsed.get("state") != "done":
            return {"ok": False, "error_code": "ROUTER_DISPATCH_FAILED", "retryable": parsed.get("exit") == 124,
                    "exit_code": parsed.get("exit"), "temp_code": parsed.get("code"),
                    "response_state": parsed.get("state"), "error_detail_location": parsed.get("json_receipt") or parsed.get("receipt_file")}
        hb_att = parsed.get("attestation") if isinstance(parsed.get("attestation"), dict) else None
        if hb_att is not None and hb_att.get("kind") == "dsh-host-bound":
            hb_verified = bool(parsed.get("ok") is True and hb_att.get("verified") is True and hb_att.get("stopReason") == "completed" and hb_att.get("toolCalls") == 0)
            return {
                "ok": hb_verified, "error_code": None if hb_verified else "HOST_BOUND_ATTESTATION_INVALID",
                "retryable": False, "exit_code": proc.returncode, "temp_code": parsed.get("code"),
                "result": str(parsed.get("result") or ""), "attestation_verified": hb_verified,
                "capability": {"target_code": hb_att.get("targetCode"), "envelope_sha256": hb_att.get("envelopeSha256"),
                               "expected_model": f"{hb_att.get('provider')}/{hb_att.get('model')}",
                               "effective_permission_mode": hb_att.get("permissionPreset"), "runtime_attestation": hb_att},
                "receipt_file": parsed.get("receipt_file"),
            }
        cap = parsed.get("capability") if isinstance(parsed.get("capability"), dict) else {}
        verified = bool(parsed.get("state") == "done" and cap.get("attestation_verified") is True)
        return {
            "ok": verified, "error_code": None if verified else "DISPATCH_FAILED_OR_UNATTESTED",
            "retryable": not verified and parsed.get("exit") == 124, "exit_code": parsed.get("exit"),
            "temp_code": parsed.get("code"), "result": str(parsed.get("result") or ""),
            "attestation_verified": cap.get("attestation_verified") is True,
            "capability": {
                "target_code": cap.get("target_code"), "envelope_id": cap.get("envelope_id"),
                "revision": cap.get("revision"), "envelope_sha256": cap.get("envelope_sha256"),
                "profile_digest_sha256": cap.get("profile_digest_sha256"), "expected_model": cap.get("expected_model"),
                "effective_permission_mode": cap.get("effective_permission_mode"),
                "runtime_attestation": cap.get("runtime_attestation"),
            },
            "dispatch_file": parsed.get("dispatch_file"), "receipt_file": parsed.get("receipt_file"), "json_receipt": parsed.get("json_receipt"),
        }


class Orchestrator:
    def __init__(self, registry_dir: str | os.PathLike[str] | None = None, db_path: str | os.PathLike[str] | None = None,
                 executor: Any = None, verifier: Any = None, clock: Callable[[], float] = time.time):
        self.registry_dir = Path(registry_dir or os.environ.get("CHAIN_LAUNCH_REGISTRY") or CHAIN / "registry")
        self.chain_root = self.registry_dir.parent
        self.db_path = Path(db_path or os.environ.get("CHAIN_LAUNCH_ORCH_DB") or HERE / "orchestration.db")
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.executor = executor or RouterExecutor()
        self.verifier = verifier or RuleVerifier()
        self.clock = clock
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(str(self.db_path), timeout=15, factory=_ClosingConnection)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys=ON")
        con.execute("PRAGMA busy_timeout=15000")
        return con

    def _init_db(self) -> None:
        with self._connect() as con:
            con.executescript("""
            CREATE TABLE IF NOT EXISTS requests(
              id TEXT PRIMARY KEY, created_at REAL NOT NULL, source_code TEXT NOT NULL, group_id TEXT NOT NULL,
              task TEXT NOT NULL, criteria TEXT NOT NULL, risk TEXT NOT NULL, budget_json TEXT NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS plans(
              id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id), revision INTEGER NOT NULL,
              planner TEXT NOT NULL, spec_json TEXT NOT NULL, spec_hash TEXT NOT NULL, state TEXT NOT NULL,
              blockers_json TEXT NOT NULL DEFAULT '[]', created_at REAL NOT NULL, approved_at REAL, approved_by TEXT,
              started_at REAL, finished_at REAL, summary_json TEXT, UNIQUE(request_id,revision)
            );
            CREATE TABLE IF NOT EXISTS nodes(
              plan_id TEXT NOT NULL REFERENCES plans(id), node_key TEXT NOT NULL, position INTEGER NOT NULL,
              title TEXT NOT NULL, objective TEXT NOT NULL, acceptance_json TEXT NOT NULL, required_cells_json TEXT NOT NULL,
              risk TEXT NOT NULL, target_code TEXT NOT NULL, output_contract_json TEXT NOT NULL, max_attempts INTEGER NOT NULL,
              depends_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempt_count INTEGER NOT NULL DEFAULT 0,
              output_json TEXT, last_error TEXT, updated_at REAL NOT NULL, PRIMARY KEY(plan_id,node_key)
            );
            CREATE TABLE IF NOT EXISTS attempts(
              id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id TEXT NOT NULL, node_key TEXT NOT NULL, attempt_no INTEGER NOT NULL,
              idempotency_key TEXT NOT NULL UNIQUE, lease_token TEXT NOT NULL, lease_until REAL NOT NULL,
              status TEXT NOT NULL, temp_code TEXT, execution_json TEXT, verification_json TEXT, error_code TEXT,
              created_at REAL NOT NULL, finished_at REAL, FOREIGN KEY(plan_id,node_key) REFERENCES nodes(plan_id,node_key)
            );
            CREATE TABLE IF NOT EXISTS events(
              id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id TEXT NOT NULL, node_key TEXT, kind TEXT NOT NULL,
              data_json TEXT NOT NULL, created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_attempts_plan_node ON attempts(plan_id,node_key);
            CREATE INDEX IF NOT EXISTS idx_events_plan ON events(plan_id,id);
            """)
            con.commit()

    @contextmanager
    def _tx(self):
        con = self._connect()
        try:
            con.execute("BEGIN IMMEDIATE")
            yield con
            con.commit()
        except Exception:
            con.rollback()
            raise
        finally:
            con.close()

    def _event(self, con: sqlite3.Connection, plan_id: str, kind: str, data: Any, node_key: str | None = None) -> None:
        con.execute("INSERT INTO events(plan_id,node_key,kind,data_json,created_at) VALUES(?,?,?,?,?)",
                    (plan_id, node_key, kind, json.dumps(data, ensure_ascii=False, sort_keys=True), self.clock()))

    def _roles(self) -> dict[str, Any]:
        return json.loads((self.registry_dir / "roles.json").read_text(encoding="utf-8"))

    def _projects(self) -> dict[str, Any]:
        data = json.loads((self.registry_dir / "registry.json").read_text(encoding="utf-8"))
        return {str(p["code"]): p for p in data.get("projects", [])}

    def _board(self) -> dict[str, Any]:
        path = self.registry_dir / "chain-launch-board.json"
        if not path.is_file():
            return {"schema_version": 0, "groups": [], "participants": []}
        return json.loads(path.read_text(encoding="utf-8"))

    def resolve_group(self, group_ref: str) -> dict[str, Any]:
        board = self._board()
        _require(board.get("schema_version") == 2 and isinstance(board.get("groups"), list), "GROUP_BOARD_REQUIRED", "受派能力编排需要 v2 协作分组看板；不会把旧全局模式猜成组。")
        hits = [g for g in board["groups"] if g.get("id") == group_ref or g.get("name") == group_ref]
        _require(len(hits) == 1, "GROUP_NOT_FOUND" if not hits else "GROUP_AMBIGUOUS", "找不到唯一目标协作分组；请使用 group_id 或唯一名称。")
        return hits[0]

    def group_members(self, group_ref: str) -> list[dict[str, Any]]:
        board = self._board()
        group = self.resolve_group(group_ref)
        roles = self._roles()
        out = []
        for p in board.get("participants", []):
            if p.get("group_id") != group["id"] or not p.get("enabled") or p.get("kind") not in ("target", "both"):
                continue
            code = str(p.get("code") or "")
            role = roles.get(code)
            if not isinstance(role, dict) or role.get("status") == "archived" or role.get("link_only") or p.get("source") != "registry":
                continue
            out.append({"code": code, "title": p.get("title") or code, "kind": p.get("kind"), "main_task": role.get("main_task", ""),
                        "boundary": role.get("boundary", ""), "project": role.get("project")})
        return sorted(out, key=lambda x: x["code"])

    def describe_group(self, group_ref: str) -> dict[str, Any]:
        group = self.resolve_group(group_ref)
        members = self.group_members(group_ref)
        for m in members:
            try:
                env, sha, _ = self._load_binding(m["code"])
                m.update({"capability_bound": True, "envelope_id": env["envelope_id"], "revision": env["revision"],
                          "model": env["model"], "permission_mode": env["runtime"]["permission_mode"],
                          "capabilities": {k: len(env["capabilities"][k]) for k in ("tools", "skills", "plugins")}})
            except (CapabilityError, OrchestrationError) as exc:
                m.update({"capability_bound": False, "blocker": getattr(exc, "code", "TARGET_CAPABILITY_UNBOUND")})
        return {"ok": True, "group": {"id": group["id"], "name": group["name"], "mode": group["mode"], "center_id": group.get("center_id")},
                "members": members, "dispatchable_members": [m["code"] for m in members if m["capability_bound"]]}

    def _load_binding(self, target_code: str) -> tuple[dict[str, Any], str, Path]:
        # Imported lazily so the one authority remains capability_contract.
        from capability_contract import load_target_envelope
        return load_target_envelope(self.registry_dir, target_code)

    def _readiness(self, target_code: str, source_code: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        try:
            env, _, _ = self._load_binding(target_code)
            project = self._projects().get(str(env["workspace"]) and target_code.split("-")[0]) or self._projects().get(target_code.split("-")[0])
            _require(project is not None, "TARGET_PROJECT_MISSING", "找不到受派项目。")
            binding = build_dispatch_binding(self.registry_dir, target_code, source_code, project["path"], None, True)
            return public_binding_summary(binding), None
        except (CapabilityError, OrchestrationError) as exc:
            return None, {"node_key": None, "target_code": target_code, "code": getattr(exc, "code", "TARGET_CAPABILITY_UNBOUND"), "message": getattr(exc, "message", str(exc))}

    @staticmethod
    def _budget(requested: Any) -> dict[str, int]:
        budget = dict(DEFAULT_BUDGET)
        if requested is not None:
            _require(isinstance(requested, dict), "REQUEST_INVALID", "budget 必须为对象。")
            for key, value in requested.items():
                _require(key in DEFAULT_BUDGET, "REQUEST_INVALID", f"未知预算项 {key}。")
                _require(isinstance(value, int) and not isinstance(value, bool), "REQUEST_INVALID", f"预算项 {key} 必须为整数。")
                _require(1 <= value <= (86400 if key == "lease_seconds" else 100), "REQUEST_INVALID", f"预算项 {key} 超出允许范围。")
                budget[key] = value
        _require(budget["max_concurrency"] <= budget["max_nodes"] <= budget["max_total_attempts"] or budget["max_total_attempts"] >= 1, "REQUEST_INVALID", "预算不合理。")
        return budget

    def submit_request(self, *, source_code: str, group_id: str, task: str, criteria: str = "", risk: str = "read_only", budget: Any = None) -> dict[str, Any]:
        source_code = str(source_code or "").strip(); task = str(task or "").strip(); criteria = str(criteria or "").strip()
        _require(source_code and task, "REQUEST_INVALID", "source_code 与 task 必填。")
        _require(risk in RISK_RANK, "REQUEST_INVALID", "risk 必须是 read_only/write/external。")
        group = self.resolve_group(str(group_id or ""))
        role = self._roles().get(source_code)
        _require(isinstance(role, dict) and role.get("status") != "archived" and not role.get("link_only"), "SOURCE_NOT_EXECUTABLE", "请求来源不是可执行登记角色。")
        parsed_budget = self._budget(budget)
        rid = _now_id("ORQ")
        now = self.clock()
        with self._tx() as con:
            con.execute("INSERT INTO requests(id,created_at,source_code,group_id,task,criteria,risk,budget_json,status) VALUES(?,?,?,?,?,?,?,?,?)",
                        (rid, now, source_code, group["id"], task, criteria, risk, json.dumps(parsed_budget, sort_keys=True), "open"))
            self._event(con, "-", "request_submitted", {"request_id": rid, "group_id": group["id"], "source_code": source_code}, None)
        # Plans reference request id; event plan_id uses sentinel "-" only for the request intake event.
        return {"ok": True, "request_id": rid, "group": {"id": group["id"], "name": group["name"], "mode": group["mode"]}, "budget": parsed_budget}

    def _choose_target(self, node: dict[str, Any], members: list[dict[str, Any]], candidates: list[str], source_code: str) -> str:
        proposed = node.get("proposed_target")
        codes = [m["code"] for m in members]
        if proposed is not None:
            _require(isinstance(proposed, str) and proposed in codes, "PLAN_TARGET_NOT_IN_GROUP", f"节点 {node.get('key')} 的提议受派方 {proposed!r} 不是当前组启用的可执行成员。")
            _require(proposed != source_code, "PLAN_TARGET_EQUALS_SOURCE", "受派目标不能等于合成派发来源；请换一个受派角色。")
            return proposed
        required = set(node.get("required_capabilities") or [])
        scored = []
        for code in candidates:
            try:
                env, _, _ = self._load_binding(code)
            except CapabilityError:
                continue
            available = set(env["capabilities"]["tools"]) | set(env["capabilities"]["skills"]) | set(env["capabilities"]["plugins"])
            if not required.issubset(available):
                continue
            hay = " ".join([code, env["model"]["model"], members[codes.index(code)].get("main_task", ""), env["envelope_id"]]).lower()
            scored.append((sum(1 for term in required if term.lower() in hay or term in available), code))
        _require(bool(scored), "NO_BOUND_CAPABLE_TARGET", f"节点 {node.get('key')} 没有已绑定的组内目标可覆盖所需能力 {sorted(required)}；不能用通用模型替代。")
        best = max(s for s, _ in scored)
        top = [c for s, c in scored if s == best]
        _require(len(top) == 1, "TARGET_ASSIGNMENT_AMBIGUOUS", f"节点 {node.get('key')} 自动分配并列 {top}；请在计划中明确 proposed_target。")
        _require(top[0] != source_code, "PLAN_TARGET_EQUALS_SOURCE", "受派目标不能等于合成派发来源。")
        return top[0]

    def propose_plan(self, request_id: str, spec: dict[str, Any], *, planner: str = "manual", plan_id: str | None = None) -> dict[str, Any]:
        _require(isinstance(spec, dict), "PLAN_INVALID", "计划必须是 JSON 对象。")
        with self._connect() as con:
            req = con.execute("SELECT * FROM requests WHERE id=?", (request_id,)).fetchone()
        _require(req is not None, "REQUEST_NOT_FOUND", "找不到任务请求。")
        budget = json.loads(req["budget_json"])
        members = self.group_members(req["group_id"])
        roles = self._roles(); projects = self._projects()
        raw_nodes = spec.get("nodes")
        _require(isinstance(raw_nodes, list) and len(raw_nodes) > 0, "PLAN_INVALID", "计划必须至少包含一个节点。")
        _require(len(raw_nodes) <= budget["max_nodes"], "PLAN_BUDGET_EXCEEDED", f"计划节点数 {len(raw_nodes)} 超过上限 {budget['max_nodes']}。")
        summary = str(spec.get("summary") or "").strip()
        _require(summary != "", "PLAN_INVALID", "计划必须包含 summary。")
        join = spec.get("join", {"policy": "all"})
        _require(isinstance(join, dict) and join.get("policy") in ("all", "quorum", "any"), "PLAN_INVALID", "join.policy 只支持 all/quorum/any。")
        if join.get("policy") == "quorum":
            _require(isinstance(join.get("quorum"), int) and 1 <= join["quorum"] <= len(raw_nodes), "PLAN_INVALID", "quorum 必须在 1..节点数 之间。")
        nodes: list[dict[str, Any]] = []; edges: list[tuple[str, str]] = []; seen: set[str] = set(); deps_map: dict[str, list[str]] = {}
        for idx, raw in enumerate(raw_nodes):
            _require(isinstance(raw, dict), "PLAN_INVALID", f"节点 #{idx + 1} 必须是对象。")
            key = raw.get("key")
            _require(isinstance(key, str) and NODE_KEY_RE.match(key) is not None, "PLAN_INVALID", "node.key 必须是小写字母开头的 1–40 位 a-z/0-9/_/-。")
            _require(key not in seen, "PLAN_DUPLICATE_NODE", f"节点 key 重复：{key}。")
            seen.add(key)
            title = str(raw.get("title") or "").strip(); objective = str(raw.get("objective") or "").strip()
            _require(title and objective, "PLAN_INVALID", f"节点 {key} 必须有 title 与 objective。")
            acceptance = _str_list(raw.get("acceptance"), f"{key}.acceptance", allow_empty=False)
            output_contract = raw.get("output_contract")
            _require(isinstance(output_contract, dict), "PLAN_INVALID", f"节点 {key} 必须声明机器可检的 output_contract。")
            fmt = output_contract.get("format")
            if fmt == "json":
                keys = _str_list(output_contract.get("required_keys", []), f"{key}.output_contract.required_keys")
                _require(len(keys) > 0, "PLAN_INVALID", f"节点 {key} 的 JSON 契约必须声明 required_keys，不能无依据验收。")
                clean_contract = {"format": "json", "required_keys": keys}
            elif fmt == "text":
                subs = _str_list(output_contract.get("required_substrings", []), f"{key}.output_contract.required_substrings")
                _require(len(subs) > 0, "PLAN_INVALID", f"节点 {key} 的文本契约必须声明 required_substrings。")
                clean_contract = {"format": "text", "required_substrings": subs}
            else:
                raise OrchestrationError("PLAN_INVALID", f"节点 {key} 的 output_contract.format 只支持 text/json。")
            risk = raw.get("risk", "read_only")
            _require(risk in RISK_RANK and RISK_RANK[risk] <= RISK_RANK[req["risk"]], "PLAN_RISK_EXCEEDS_REQUEST", f"节点 {key} 风险级别超出请求授权。")
            depends = _str_list(raw.get("depends_on", []), f"{key}.depends_on")
            _require(all(d != key for d in depends), "PLAN_CYCLE", f"节点 {key} 不能依赖自身。")
            required_caps = _str_list(raw.get("required_capabilities", []), f"{key}.required_capabilities")
            target = self._choose_target(raw, members, [m["code"] for m in members], req["source_code"])
            role = roles.get(target, {}); project = projects.get(str(role.get("project")))
            nodes.append({"position": idx, "key": key, "title": title, "objective": objective, "acceptance": acceptance, "risk": risk,
                          "required_capabilities": required_caps, "target_code": target, "output_contract": clean_contract,
                          "max_attempts": min(3, budget["max_attempts_per_node"]), "depends_on": depends,
                          "target_main_task": role.get("main_task", ""), "target_boundary": role.get("boundary", "")})
            deps_map[key] = depends
        # Dependencies must reference nodes; build DAG and reject cycles with deterministic Kahn pass.
        for key, deps in deps_map.items():
            for dep in deps:
                _require(dep in seen, "PLAN_UNKNOWN_DEPENDENCY", f"节点 {key} 依赖不存在的节点 {dep}。")
                edges.append((dep, key))
        indeg = {k: len(set(v)) for k, v in deps_map.items()}; depth = {k: 1 for k in deps_map}; queue = [k for k in deps_map if indeg[k] == 0]; visited = 0
        while queue:
            cur = queue.pop(0); visited += 1
            for a, b in edges:
                if a == cur:
                    indeg[b] -= 1; depth[b] = max(depth[b], depth[cur] + 1)
                    if indeg[b] == 0:
                        queue.append(b)
        _require(visited == len(seen), "PLAN_CYCLE", "子任务依赖存在环；计划拒绝执行。")
        max_depth = max(depth.values())
        _require(max_depth <= budget["max_depth"], "PLAN_DEPTH_EXCEEDED", f"计划深度 {max_depth} 超过上限 {budget['max_depth']}。")
        clean_spec = {"summary": summary, "nodes": [{k: v for k, v in n.items() if k not in ("position", "target_main_task", "target_boundary")} for n in nodes],
                      "join": join, "planner": str(planner)}
        blockers = self._compute_blockers(nodes, req["source_code"])
        for n in nodes:
            for b in blockers:
                if b["node_key"] is None and b["target_code"] == n["target_code"]:
                    b["node_key"] = n["key"]
        pid = plan_id or _now_id("ORP")
        spec_hash = hashlib.sha256(_canonical(clean_spec).encode("utf-8")).hexdigest()
        now = self.clock(); state = "blocked_capability" if blockers else "draft"
        with self._tx() as con:
            reqrow = con.execute("SELECT status FROM requests WHERE id=?", (request_id,)).fetchone()
            _require(reqrow is not None and reqrow["status"] == "open", "REQUEST_CLOSED", "请求已有关联计划或已关闭。")
            revision = con.execute("SELECT COALESCE(MAX(revision),0)+1 FROM plans WHERE request_id=?", (request_id,)).fetchone()[0]
            con.execute("INSERT INTO plans(id,request_id,revision,planner,spec_json,spec_hash,state,blockers_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                        (pid, request_id, revision, str(planner), json.dumps(clean_spec, ensure_ascii=False, sort_keys=True), spec_hash, state, json.dumps(blockers, ensure_ascii=False), now))
            for n in nodes:
                con.execute("INSERT INTO nodes(plan_id,node_key,position,title,objective,acceptance_json,required_cells_json,risk,target_code,output_contract_json,max_attempts,depends_json,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (pid, n["key"], n["position"], n["title"], n["objective"], json.dumps(n["acceptance"], ensure_ascii=False),
                             json.dumps(n["required_capabilities"], ensure_ascii=False), n["risk"], n["target_code"],
                             json.dumps(n["output_contract"], ensure_ascii=False), n["max_attempts"], json.dumps(n["depends_on"], ensure_ascii=False), "pending", now))
            con.execute("UPDATE requests SET status='planned' WHERE id=?", (request_id,))
            self._event(con, pid, "plan_proposed", {"revision": revision, "planner": planner, "state": state, "blockers": blockers, "spec_hash": spec_hash})
        return {"ok": True, "plan_id": pid, "state": state, "revision": revision, "spec_hash": spec_hash, "blockers": blockers, "node_count": len(nodes), "max_depth": max_depth}

    def _compute_blockers(self, nodes: list[dict[str, Any]], source_code: str) -> list[dict[str, Any]]:
        blockers = []
        for n in nodes:
            _, blocker = self._readiness(n["target_code"], source_code)
            if blocker:
                blockers.append({**blocker, "node_key": n.get("key") or n["node_key"]})
        return blockers

    def approve_plan(self, plan_id: str, approved_by: str) -> dict[str, Any]:
        _require(isinstance(approved_by, str) and approved_by.strip() != "", "APPROVER_REQUIRED", "批准计划必须记录批准人/角色。")
        with self._connect() as con:
            plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
        _require(plan is not None, "PLAN_NOT_FOUND", "找不到计划。")
        if plan["state"] == "approved":
            return {"ok": True, "plan_id": plan_id, "state": "approved", "already_approved": True}
        _require(plan["state"] in PLAN_PROPOSABLE, "PLAN_NOT_APPROVABLE", f"计划状态 {plan['state']} 不可批准。")
        with self._connect() as con:
            req = con.execute("SELECT * FROM requests WHERE id=?", (plan["request_id"],)).fetchone()
            nodes = [dict(r) for r in con.execute("SELECT * FROM nodes WHERE plan_id=? ORDER BY position", (plan_id,)).fetchall()]
        for n in nodes:
            n["required_capabilities"] = json.loads(n["required_cells_json"]); n["output_contract"] = json.loads(n["output_contract_json"])
            n["depends_on"] = json.loads(n["depends_json"])
        blockers = self._compute_blockers(nodes, req["source_code"])
        now = self.clock()
        with self._tx() as con:
            plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
            _require(plan["state"] in PLAN_PROPOSABLE, "PLAN_STATE_RACED", "计划状态已变化。")
            if blockers:
                con.execute("UPDATE plans SET state='blocked_capability',blockers_json=? WHERE id=?", (json.dumps(blockers, ensure_ascii=False), plan_id))
                self._event(con, plan_id, "approval_blocked", {"blockers": blockers})
                raise OrchestrationError("ORCHESTRATION_BLOCKED_CAPABILITY", "计划含未绑定/漂移的受派目标；批准失败且零执行。", blockers)
            con.execute("UPDATE plans SET state='approved',approved_at=?,approved_by=?,blockers_json='[]',spec_hash=? WHERE id=?", (now, approved_by, plan["spec_hash"], plan_id))
            self._event(con, plan_id, "plan_approved", {"approved_by": approved_by, "spec_hash": plan["spec_hash"]})
        return {"ok": True, "plan_id": plan_id, "state": "approved", "approved_by": approved_by, "approved_at": now}

    def _recover_orphans(self, plan_id: str) -> list[dict[str, Any]]:
        now = self.clock(); orphaned = []
        with self._tx() as con:
            rows = con.execute("SELECT * FROM attempts WHERE plan_id=? AND status='running'", (plan_id,)).fetchall()
            for a in rows:
                if a["lease_until"] <= now:
                    con.execute("UPDATE attempts SET status='orphaned',error_code='ORPHANED_AFTER_WORKER_LOST',finished_at=? WHERE id=?", (now, a["id"]))
                    con.execute("UPDATE nodes SET status='escalated',last_error='ORPHANED_AFTER_WORKER_LOST',updated_at=? WHERE plan_id=? AND node_key=? AND status='running'", (now, plan_id, a["node_key"]))
                    self._event(con, plan_id, "attempt_orphaned", {"attempt_id": a["id"], "node_key": a["node_key"], "safe_to_retry": False}, a["node_key"])
                    orphaned.append({"node_key": a["node_key"], "attempt_id": a["id"], "code": "ORPHANED_AFTER_WORKER_LOST"})
                else:
                    raise OrchestrationError("PLAN_HAS_ACTIVE_LEASE", "计划仍有活跃执行租约，拒绝并发启动第二个 worker 以防重复派发。")
        return orphaned

    def _build_context(self, con: sqlite3.Connection, plan_id: str, node: dict[str, Any], request: sqlite3.Row, budget: dict[str, Any]) -> dict[str, Any]:
        upstream = []
        for dep_key in json.loads(node["depends_json"]):
            dep = con.execute("SELECT * FROM nodes WHERE plan_id=? AND node_key=?", (plan_id, dep_key)).fetchone()
            if dep and dep["output_json"]:
                try:
                    output = json.loads(dep["output_json"]).get("result", "")
                except Exception:
                    output = str(dep["output_json"])
                upstream.append({"node_key": dep_key, "status": dep["status"], "verified_result": str(output)[:4000]})
        node_ctx = {"node_key": node["node_key"], "title": node["title"], "objective": node["objective"],
                    "acceptance": json.loads(node["acceptance_json"]), "required_capabilities": json.loads(node["required_cells_json"]),
                    "output_contract": json.loads(node["output_contract_json"]), "risk": node["risk"], "target_code": node["target_code"]}
        prompt = "\n".join([
            "【链式启动 · 群组编排节点任务】", f"计划 {plan_id} · 节点 {node['node_key']} · 第 {node['attempt_count'] + 1} 次尝试",
            f"你是本节点派发产生的协同临时会话，不是 {node['target_code']} 原会话，不得冒充。" , f"计划摘要：{json.loads(con.execute('SELECT spec_json FROM plans WHERE id=?', (plan_id,)).fetchone()[0])['summary']}",
            f"请求方：{request['source_code']}；受派目标锚点：{node['target_code']}。", f"节点标题：{node['title']}", f"节点目标：{node['objective']}",
            "验收判据：" + "；".join(node_ctx["acceptance"]), "输出契约（必须严格满足）：" + json.dumps(node_ctx["output_contract"], ensure_ascii=False),
            "只完成此节点任务，不越权、不处理其他节点。回执署你的临时编号，包含承接状态/结论/证据或定位/未办与边界。",
            ("上游已验证结果（仅限声明依赖）：\n" + json.dumps(upstream, ensure_ascii=False)) if upstream else "本节点无上游依赖。",
        ])
        return {"plan_id": plan_id, "request_id": request["id"], "source_code": request["source_code"], "task": request["task"],
                "criteria": request["criteria"], "group_id": request["group_id"], "prompt": prompt, "upstream": upstream, "node": node_ctx, "budget": budget, "timeout_seconds": 900}

    def _start_attempt(self, plan_id: str, node_key: str) -> tuple[int, dict[str, Any]] | None:
        now = self.clock()
        with self._tx() as con:
            plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
            if plan["state"] == "cancelled":
                return None
            if plan["state"] not in ("approved", "running"):
                raise OrchestrationError("PLAN_NOT_RUNNABLE", f"计划状态 {plan['state']} 不可执行。")
            node = con.execute("SELECT * FROM nodes WHERE plan_id=? AND node_key=?", (plan_id, node_key)).fetchone()
            _require(node is not None and node["status"] == "pending", "NODE_NOT_READY", "节点已不处于 pending。")
            request_source = con.execute("SELECT source_code FROM requests WHERE id=?", (plan["request_id"],)).fetchone()["source_code"]
            summary, blocker = self._readiness(node["target_code"], request_source)
            if blocker:
                code = "CAPABILITY_PRECHECK:" + str(blocker["code"])
                con.execute("UPDATE nodes SET status='escalated',last_error=?,updated_at=? WHERE plan_id=? AND node_key=?", (code, now, plan_id, node_key))
                self._event(con, plan_id, "node_escalated", {"reason": code, "detail": blocker["message"]}, node_key)
                return None
            expected_digest = (summary or {}).get("envelope_sha256")
            budget = json.loads(con.execute("SELECT budget_json FROM requests WHERE id=?", (plan["request_id"],)).fetchone()[0])
            total = con.execute("SELECT COUNT(*) FROM attempts WHERE plan_id=?", (plan_id,)).fetchone()[0]
            if node["attempt_count"] >= min(int(budget["max_attempts_per_node"]), int(node["max_attempts"])) or total >= budget["max_total_attempts"]:
                con.execute("UPDATE nodes SET status='escalated',last_error='ATTEMPT_BUDGET_EXHAUSTED',updated_at=? WHERE plan_id=? AND node_key=?", (now, plan_id, node_key))
                self._event(con, plan_id, "node_escalated", {"reason": "ATTEMPT_BUDGET_EXHAUSTED"}, node_key)
                return None
            attempt_no = int(node["attempt_count"]) + 1
            idem = f"{plan_id}:{node_key}:{attempt_no}"
            token = uuid.uuid4().hex
            cur = con.execute("INSERT INTO attempts(plan_id,node_key,attempt_no,idempotency_key,lease_token,lease_until,status,created_at) VALUES(?,?,?,?,?,?,?,?)",
                              (plan_id, node_key, attempt_no, idem, token, now + budget["lease_seconds"], "running", now))
            con.execute("UPDATE nodes SET status='running',attempt_count=?,updated_at=? WHERE plan_id=? AND node_key=?", (attempt_no, now, plan_id, node_key))
            con.execute("UPDATE plans SET state='running',started_at=COALESCE(started_at,?) WHERE id=?", (now, plan_id))
            self._event(con, plan_id, "attempt_started", {"attempt_id": cur.lastrowid, "attempt_no": attempt_no, "idempotency_key": idem}, node_key)
            return int(cur.lastrowid), {"token": token, "envelope_sha256": expected_digest}

    def _finish_attempt(self, plan_id: str, node_key: str, attempt_id: int, token: str, execution: Any, verification: dict[str, Any]) -> str:
        now = self.clock()
        execution = execution if isinstance(execution, dict) else {"ok": False, "error_code": "EXECUTOR_RETURNED_NON_OBJECT", "retryable": False}
        with self._tx() as con:
            a = con.execute("SELECT * FROM attempts WHERE id=? AND plan_id=? AND node_key=?", (attempt_id, plan_id, node_key)).fetchone()
            _require(a is not None and a["lease_token"] == token, "ATTEMPT_LEASE_LOST", "尝试记录租约不匹配。")
            plan = con.execute("SELECT state FROM plans WHERE id=?", (plan_id,)).fetchone()
            node = con.execute("SELECT * FROM nodes WHERE plan_id=? AND node_key=?", (plan_id, node_key)).fetchone()
            execution_json = json.dumps(execution, ensure_ascii=False, sort_keys=True, default=str)
            con.execute("UPDATE attempts SET status=?,temp_code=?,execution_json=?,verification_json=?,error_code=?,finished_at=?,lease_until=? WHERE id=?",
                        ("verified" if verification["ok"] else "rejected", execution.get("temp_code"), execution_json, json.dumps(verification, ensure_ascii=False, sort_keys=True),
                         None if verification["ok"] else verification.get("code"), now, now, attempt_id))
            self._event(con, plan_id, "attempt_finished", {"attempt_id": attempt_id, "verified": bool(verification["ok"]), "code": verification.get("code"), "temp_code": execution.get("temp_code")}, node_key)
            max_attempts = min(int(node["max_attempts"]), int(json.loads(con.execute("SELECT budget_json FROM requests WHERE id=(SELECT request_id FROM plans WHERE id=?)", (plan_id,)).fetchone()[0])["max_attempts_per_node"]))
            if verification["ok"]:
                new_status = "verified"
                con.execute("UPDATE nodes SET status=?,output_json=?,last_error=NULL,updated_at=? WHERE plan_id=? AND node_key=?",
                            (new_status, execution_json, now, plan_id, node_key))
                self._event(con, plan_id, "node_verified", {"checks": verification.get("checks", [])}, node_key)
            elif plan["state"] == "cancelled":
                new_status = "cancelled"
            elif verification.get("retryable") and int(node["attempt_count"]) < max_attempts:
                new_status = "pending"
                con.execute("UPDATE nodes SET status=?,last_error=?,updated_at=? WHERE plan_id=? AND node_key=?", (new_status, verification.get("code"), now, plan_id, node_key))
                self._event(con, plan_id, "node_retry_scheduled", {"attempt_no": node["attempt_count"], "reason": verification.get("code")}, node_key)
            else:
                new_status = "escalated"
                con.execute("UPDATE nodes SET status=?,last_error=?,updated_at=? WHERE plan_id=? AND node_key=?", (new_status, verification.get("code"), now, plan_id, node_key))
                self._event(con, plan_id, "node_escalated", {"reason": verification.get("code"), "retryable": bool(verification.get("retryable"))}, node_key)
            return new_status

    def _propagate_blocked(self, plan_id: str) -> None:
        now = self.clock()
        with self._tx() as con:
            rows = [dict(r) for r in con.execute("SELECT node_key,status,depends_json FROM nodes WHERE plan_id=?", (plan_id,)).fetchall()]
            status = {r["node_key"]: r["status"] for r in rows}; deps = {r["node_key"]: json.loads(r["depends_json"]) for r in rows}
            changed = True
            while changed:
                changed = False
                for key, ds in deps.items():
                    if status[key] != "pending":
                        continue
                    bad = [d for d in ds if status.get(d) in ("escalated", "failed", "cancelled", "blocked_dependency")]
                    if bad:
                        status[key] = "blocked_dependency"
                        con.execute("UPDATE nodes SET status='blocked_dependency',last_error=?,updated_at=? WHERE plan_id=? AND node_key=?", ("UPSTREAM_NOT_VERIFIED:" + ",".join(bad), now, plan_id, key))
                        self._event(con, plan_id, "node_blocked_by_dependency", {"blocked_upstream": bad}, key)
                        changed = True

    def _finalize(self, plan_id: str) -> dict[str, Any]:
        now = self.clock()
        with self._tx() as con:
            plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
            if plan["state"] == "cancelled":
                pass
            else:
                statuses = {r["status"]: 0 for r in con.execute("SELECT status FROM nodes WHERE plan_id=?", (plan_id,)).fetchall()}
                for r in con.execute("SELECT status FROM nodes WHERE plan_id=?", (plan_id,)).fetchall():
                    statuses[r["status"]] = statuses.get(r["status"], 0) + 1
                if statuses.get("verified", 0) == sum(statuses.values()):
                    state = "succeeded"
                elif statuses.get("verified", 0) > 0:
                    state = "completed_with_issues"
                else:
                    state = "failed"
                con.execute("UPDATE plans SET state=?,finished_at=? WHERE id=?", (state, now, plan_id))
                self._event(con, plan_id, "plan_finished", {"state": state, "node_statuses": statuses})
        report = self.aggregate(plan_id)
        with self._tx() as con:
            con.execute("UPDATE plans SET summary_json=? WHERE id=?", (json.dumps(report, ensure_ascii=False, sort_keys=True), plan_id))
        return report

    def run_plan(self, plan_id: str, *, max_waves: int = 100) -> dict[str, Any]:
        with self._connect() as con:
            plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
        _require(plan is not None, "PLAN_NOT_FOUND", "找不到计划。")
        _require(plan["state"] in ("approved", "running"), "PLAN_NOT_APPROVED", f"计划状态 {plan['state']}；必须先通过能力复核并批准，不能直接执行。")
        self._recover_orphans(plan_id)
        waves = 0
        while waves < max_waves:
            waves += 1
            self._propagate_blocked(plan_id)
            with self._connect() as con:
                plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
                if plan["state"] == "cancelled":
                    break
                req = con.execute("SELECT * FROM requests WHERE id=?", (plan["request_id"],)).fetchone()
                budget = json.loads(req["budget_json"])
                rows = [dict(r) for r in con.execute("SELECT * FROM nodes WHERE plan_id=? ORDER BY position", (plan_id,)).fetchall()]
                status = {r["node_key"]: r["status"] for r in rows}
                ready = [r for r in rows if r["status"] == "pending" and all(status[d] == "verified" for d in json.loads(r["depends_json"]))]
                if not ready:
                    break
                total_attempts = con.execute("SELECT COUNT(*) FROM attempts WHERE plan_id=?", (plan_id,)).fetchone()[0]
                # Start at most max_concurrency attempts in this wave.
                contexts: list[tuple[dict[str, Any], int, str]] = []
                for node in ready[:budget["max_concurrency"]]:
                    started = self._start_attempt(plan_id, node["node_key"])
                    if started is None:
                        continue
                    attempt_id, meta = started
                    fresh = dict(con.execute("SELECT * FROM nodes WHERE plan_id=? AND node_key=?", (plan_id, node["node_key"])).fetchone())
                    contexts.append((fresh, attempt_id, meta["token"]))
                if not contexts:
                    break
            with ThreadPoolExecutor(max_workers=len(contexts)) as pool:
                futures = {}
                for node, attempt_id, token in contexts:
                    with self._connect() as con:
                        ctx = self._build_context(con, plan_id, node, req, budget)
                        ctx["attempt_id"] = attempt_id
                    futures[pool.submit(self._safe_execute, ctx)] = (node, attempt_id, token, ctx)
                for fut in as_completed(futures):
                    node, attempt_id, token, ctx = futures[fut]
                    execution = fut.result()
                    verification = self.verifier.verify({**node, "output_contract": json.loads(node["output_contract_json"])}, execution) if execution.get("ok") else {
                        "ok": False, "code": str(execution.get("error_code") or "EXECUTION_FAILED"), "retryable": bool(execution.get("retryable")), "checks": ["execution_not_ok"]}
                    self._finish_attempt(plan_id, node["node_key"], attempt_id, token, execution, verification)
        self._propagate_blocked(plan_id)
        return self._finalize(plan_id)

    def _safe_execute(self, ctx: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.executor.execute(ctx)
        except Exception as exc:
            return {"ok": False, "error_code": "EXECUTOR_EXCEPTION", "retryable": False, "error_type": type(exc).__name__}

    def cancel_plan(self, plan_id: str, reason: str = "") -> dict[str, Any]:
        now = self.clock()
        with self._tx() as con:
            plan = con.execute("SELECT state FROM plans WHERE id=?", (plan_id,)).fetchone()
            _require(plan is not None, "PLAN_NOT_FOUND", "找不到计划。")
            if plan["state"] == "cancelled":
                return {"ok": True, "plan_id": plan_id, "state": "cancelled", "already_cancelled": True}
            _require(plan["state"] not in ("succeeded", "failed", "completed_with_issues"), "PLAN_ALREADY_FINISHED", "计划已结束，不能取消。")
            con.execute("UPDATE plans SET state='cancelled',finished_at=?,summary_json=NULL WHERE id=?", (now, plan_id))
            con.execute("UPDATE nodes SET status='cancelled',updated_at=? WHERE plan_id=? AND status IN ('pending','blocked_dependency')", (now, plan_id))
            self._event(con, plan_id, "plan_cancelled", {"reason": str(reason)[:300]})
        return {"ok": True, "plan_id": plan_id, "state": "cancelled", "reason": str(reason)[:300]}

    def aggregate(self, plan_id: str) -> dict[str, Any]:
        with self._connect() as con:
            plan = con.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
            _require(plan is not None, "PLAN_NOT_FOUND", "找不到计划。")
            req = con.execute("SELECT * FROM requests WHERE id=?", (plan["request_id"],)).fetchone()
            rows = [dict(r) for r in con.execute("SELECT * FROM nodes WHERE plan_id=? ORDER BY position", (plan_id,)).fetchall()]
            nodes = []
            for r in rows:
                attempts = [dict(a) for a in con.execute("SELECT * FROM attempts WHERE plan_id=? AND node_key=? ORDER BY attempt_no", (plan_id, r["node_key"])).fetchall()]
                last = attempts[-1] if attempts else None
                execu = json.loads(last["execution_json"]) if last and last["execution_json"] else None
                nodes.append({
                    "node_key": r["node_key"], "title": r["title"], "target_code": r["target_code"], "status": r["status"],
                    "attempt_count": r["attempt_count"], "last_error": r["last_error"], "depends_on": json.loads(r["depends_json"]),
                    "temp_code": execu.get("temp_code") if execu else None,
                    "capability_envelope_id": (execu.get("capability") or {}).get("envelope_id") if execu else None,
                    "attestation_verified": bool(execu.get("attestation_verified")) if execu else False,
                    "verification": json.loads(last["verification_json"]) if last and last["verification_json"] else None,
                    "result": (execu or {}).get("result") if execu else None,
                })
            counts = {}
            for n in nodes:
                counts[n["status"]] = counts.get(n["status"], 0) + 1
            verified = counts.get("verified", 0); total = len(nodes)
            join = json.loads(plan["spec_json"]).get("join", {"policy": "all"})
            complete_by_policy = verified == total if join.get("policy") == "all" else (verified >= join.get("quorum", 1) if join.get("policy") == "quorum" else verified >= 1)
            events = [dict(r) for r in con.execute("SELECT id,node_key,kind,data_json,created_at FROM events WHERE plan_id=? ORDER BY id", (plan_id,)).fetchall()]
            for e in events:
                e["data"] = json.loads(e.pop("data_json"))
        return {
            "ok": True, "plan_id": plan_id, "request_id": req["id"], "group_id": req["group_id"], "source_code": req["source_code"],
            "revision": plan["revision"], "planner": plan["planner"], "state": plan["state"], "spec_hash": plan["spec_hash"],
            "approved_by": plan["approved_by"], "approved_at": plan["approved_at"], "created_at": plan["created_at"], "finished_at": plan["finished_at"],
            "node_count": total, "verified_count": verified, "status_counts": counts, "complete_by_join_policy": bool(complete_by_policy),
            "all_verified": verified == total, "join": join, "nodes": nodes, "events": events,
        }
