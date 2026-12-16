"""Target-bound execution capability contracts for Chain Launch.

Chain Launch dispatches do not run inside the target's original conversation.
They create a temporary collaborator. That temporary collaborator MUST be
launched with the target session's rules, tools/skills and runtime model. This
module is the single authority for reading and validating that binding.

There is deliberately no fallback to the legacy generic headless adapter. A
target without a valid, materialised capability envelope is not dispatchable.
Only the Python standard library is used so the contract can be audited and
tested independently of DSH internals.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
ENVELOPE_DIR_NAME = "capability-envelopes"
PERMISSION_RANK = {"read-only": 0, "workspace-write": 1, "danger-full-access": 2}
APPROVAL_POLICIES = {"ask", "never"}


class CapabilityError(Exception):
    """A fail-closed dispatch admission error with a machine-readable code."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _require(condition: bool, code: str, message: str) -> None:
    if not condition:
        raise CapabilityError(code, message)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _safe_relative(rel: Any) -> str:
    _require(isinstance(rel, str) and rel != "", "ENVELOPE_INVALID", "profile_files 的相对路径必须是非空字符串。")
    normalized = rel.replace("\\", "/")
    parts = normalized.split("/")
    _require(not normalized.startswith("/") and ":" not in normalized and ".." not in parts and "" not in parts,
             "ENVELOPE_INVALID", f"profile_files 路径必须是 profile 内的安全相对路径：{rel}")
    return normalized


def canonical_json_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def validate_envelope(envelope: Any) -> dict[str, Any]:
    """Validate the structural contract; does not imply runtime files exist yet."""
    _require(isinstance(envelope, dict), "ENVELOPE_INVALID", "能力信封必须是 JSON 对象。")
    _require(envelope.get("schema_version") == SCHEMA_VERSION, "ENVELOPE_VERSION_UNSUPPORTED", "能力信封 schema_version 不受支持。")
    _require(envelope.get("status") == "bound", "TARGET_CAPABILITY_UNBOUND", "受派目标尚未绑定可验证的会话能力信封。")
    for key in ("envelope_id", "target_code", "captured_at"):
        _require(isinstance(envelope.get(key), str) and envelope[key].strip() != "", "ENVELOPE_INVALID", f"能力信封缺少 {key}。")
    _require(isinstance(envelope.get("revision"), int) and envelope["revision"] >= 1, "ENVELOPE_INVALID", "能力信封 revision 必须是正整数。")
    _require(isinstance(envelope.get("workspace"), str) and envelope["workspace"].strip() != "", "ENVELOPE_INVALID", "能力信封必须声明 target 会话工作目录 workspace。")

    runtime = envelope.get("runtime")
    _require(isinstance(runtime, dict), "ENVELOPE_INVALID", "能力信封缺少 runtime。")
    _require(runtime.get("kind") == "dsh-headless-bound", "RUNTIME_UNSUPPORTED", "当前只支持 target-bound 的 dsh-headless-bound 运行时，禁止回退通用 headless。")
    for key in ("dsh_home", "profile", "node_path", "cli_entry"):
        _require(isinstance(runtime.get(key), str) and runtime[key].strip() != "", "ENVELOPE_INVALID", f"runtime.{key} 缺失。")
    _require(runtime["profile"] not in (".", "..") and "/" not in runtime["profile"] and "\\" not in runtime["profile"], "ENVELOPE_INVALID", "runtime.profile 名称不合法。")
    mode = runtime.get("permission_mode")
    _require(mode in PERMISSION_RANK, "ENVELOPE_INVALID", "runtime.permission_mode 不合法。")
    _require(runtime.get("approval_policy") in APPROVAL_POLICIES, "ENVELOPE_INVALID", "runtime.approval_policy 必须是 ask 或 never。")
    profile_digest = runtime.get("profile_digest_sha256")
    _require(isinstance(profile_digest, str) and len(profile_digest) == 64 and all(c in "0123456789abcdef" for c in profile_digest.lower()), "ENVELOPE_INVALID", "runtime.profile_digest_sha256 必须是 SHA-256。")
    profile_files = runtime.get("profile_files")
    _require(isinstance(profile_files, dict) and len(profile_files) >= 1, "ENVELOPE_INVALID", "runtime.profile_files 至少要绑定一个受派 profile 文件。")
    normalized_files = {}
    for rel, digest in profile_files.items():
        norm = _safe_relative(rel)
        _require(isinstance(digest, str) and len(digest) == 64 and all(c in "0123456789abcdef" for c in digest.lower()), "ENVELOPE_INVALID", f"profile_files[{rel}] 不是 SHA-256。")
        normalized_files[norm] = digest.lower()
    # Digest covers the file map and model declaration as well as path/name.
    material = {
        "dsh_home": runtime["dsh_home"], "profile": runtime["profile"],
        "node_path": runtime["node_path"], "cli_entry": runtime["cli_entry"],
        "profile_files": normalized_files, "model": envelope.get("model"),
    }
    actual_digest = hashlib.sha256(canonical_json_bytes(material)).hexdigest()
    _require(actual_digest == profile_digest.lower(), "PROFILE_DIGEST_MISMATCH", "profile_digest_sha256 与 profile_files/model 声明不一致。")

    model = envelope.get("model")
    _require(isinstance(model, dict) and all(isinstance(model.get(k), str) and model[k].strip() for k in ("provider", "model")), "ENVELOPE_INVALID", "能力信封必须声明受派会话的 model.provider 与 model.model。")
    rules = envelope.get("rules")
    _require(isinstance(rules, dict) and isinstance(rules.get("instruction_sources"), list) and rules["instruction_sources"], "ENVELOPE_INVALID", "能力信封必须声明 rules.instruction_sources（规则/提示来源）。")
    caps = envelope.get("capabilities")
    _require(isinstance(caps, dict) and all(isinstance(caps.get(k), list) for k in ("tools", "skills", "plugins")), "ENVELOPE_INVALID", "能力信封必须声明 capabilities.tools/skills/plugins。")
    limits = envelope.get("limits")
    _require(isinstance(limits, dict) and isinstance(limits.get("max_steps"), int) and limits["max_steps"] >= 1 and isinstance(limits.get("timeout_seconds"), int) and limits["timeout_seconds"] >= 1, "ENVELOPE_INVALID", "能力信封必须声明 limits.max_steps/timeout_seconds。")
    return envelope


def profile_digest(runtime_fields: dict[str, Any], model: dict[str, Any]) -> str:
    """Helper for a target-session owner/binder to compute the declared digest."""
    normalized = {_safe_relative(k): v.lower() for k, v in runtime_fields["profile_files"].items()}
    material = {
        "dsh_home": runtime_fields["dsh_home"], "profile": runtime_fields["profile"],
        "node_path": runtime_fields["node_path"], "cli_entry": runtime_fields["cli_entry"],
        "profile_files": normalized, "model": model,
    }
    return hashlib.sha256(canonical_json_bytes(material)).hexdigest()


def parse_composed_default_model(dump_text: str) -> dict[str, str] | None:
    """Parse the effective agent-default-model from `dsh --profile ... --dump-config` output.

    Deliberately tiny and read-only: locate the top-level list entry with id
    `agent-default-model`, inspect only its indented provider/model scalar
    fields, stop at the next top-level entry. Never interprets arbitrary YAML
    tags or executes dump content.
    """
    lines = dump_text.splitlines()
    start = None
    for i, line in enumerate(lines):
        if line.strip() == "- id: agent-default-model":
            start = i + 1
            break
    if start is None:
        return None
    values: dict[str, str] = {}
    for line in lines[start:]:
        if line.startswith("- "):
            break
        m = re_match_scalar(line)
        if m:
            values[m.group(1)] = m.group(2)
    if values.get("provider") and values.get("model"):
        return {"provider": values["provider"], "model": values["model"]}
    return None


def re_match_scalar(line: str):
    import re
    m = re.match(r"^\s+(provider|model):\s*([A-Za-z0-9_.:/-]+)\s*$", line)
    return m


def inspect_effective_runtime_config(envelope: dict[str, Any], timeout: int = 30) -> dict[str, str]:
    """Ask the target-bound DSH runtime what model it will ACTUALLY compose.

    A hash-matching profile can still contain a wrong provider. This is a
    fail-closed pre-dispatch check and never invokes a model request.
    """
    runtime = envelope["runtime"]
    env = dict(os.environ)
    env["DSH_HOME"] = runtime["dsh_home"]
    env["NO_COLOR"] = "1"
    env.pop("DEEPSEEK_API_KEY", None)  # only config composition is inspected; never pass/read credentials
    try:
        proc = subprocess.run([runtime["node_path"], runtime["cli_entry"], "--profile", runtime["profile"], "--dump-config"],
                              capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, env=env)
    except Exception as exc:
        raise CapabilityError("PROFILE_CONFIG_UNREADABLE", f"无法读取受派 profile 的有效组合配置：{type(exc).__name__}") from exc
    if proc.returncode != 0:
        raise CapabilityError("PROFILE_CONFIG_UNREADABLE", f"受派 profile 无法完成 --dump-config（exit={proc.returncode}）。")
    actual = parse_composed_default_model(proc.stdout or "")
    if actual is None:
        raise CapabilityError("PROFILE_CONFIG_UNVERIFIABLE", "无法从受派 profile 组合配置解析有效的 agent-default-model。")
    expected = {"provider": str(envelope["model"]["provider"]), "model": str(envelope["model"]["model"])}
    if actual != expected:
        raise CapabilityError("MODEL_BINDING_MISMATCH", f"受派 profile 实际生效模型 {actual['provider']}/{actual['model']} 与能力信封声明 {expected['provider']}/{expected['model']} 不一致；启动前拒绝。")
    return actual


def envelope_path(registry_dir: str | os.PathLike[str], target_code: str) -> Path:
    return Path(registry_dir) / ENVELOPE_DIR_NAME / (str(target_code) + ".json")


def load_target_envelope(registry_dir: str | os.PathLike[str], target_code: str) -> tuple[dict[str, Any], str, Path]:
    """Load `<registry>/capability-envelopes/<target>.json`; raw-file SHA-256 is stable for attestation."""
    path = envelope_path(registry_dir, target_code)
    if not path.is_file():
        raise CapabilityError("TARGET_CAPABILITY_UNBOUND", f"受派目标 {target_code} 没有绑定能力信封；拒绝使用通用 headless 或派发方能力替代。")
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    try:
        envelope = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise CapabilityError("ENVELOPE_INVALID", f"能力信封无法解析：{type(exc).__name__}") from exc
    validate_envelope(envelope)
    _require(envelope["target_code"] == target_code, "ENVELOPE_TARGET_MISMATCH", "能力信封的 target_code 与派发目标不一致。")
    return envelope, digest, path


def select_effective_permission(envelope: dict[str, Any], requested: str | None) -> str:
    """Caller may only request equal/lower capability than the target session grants."""
    target_mode = envelope["runtime"]["permission_mode"]
    if requested in (None, ""):
        return target_mode
    _require(requested in PERMISSION_RANK, "ENVELOPE_INVALID", "请求的 permission-mode 不在允许集合内。")
    _require(PERMISSION_RANK[requested] <= PERMISSION_RANK[target_mode], "CAPABILITY_ESCALATION",
             f"派发方请求的 {requested} 超出受派会话授权上限 {target_mode}；禁止借临时会话提权。")
    return requested


def verify_materialised_runtime(envelope: dict[str, Any], registry_dir: str | os.PathLike[str]) -> dict[str, Any]:
    """Verify target-bound profile files on disk. Missing/mismatch raises; no fallback."""
    runtime = envelope["runtime"]
    dsh_home = Path(runtime["dsh_home"])
    profile_root = dsh_home / "profiles" / runtime["profile"]
    _require(dsh_home.is_dir(), "TARGET_RUNTIME_UNAVAILABLE", "受派能力信封指向的 DSH_HOME 不存在。")
    _require(profile_root.is_dir(), "TARGET_PROFILE_UNAVAILABLE", "受派能力信封指向的目标绑定 profile 不存在。")
    _require(Path(runtime["node_path"]).is_file(), "TARGET_RUNTIME_UNAVAILABLE", "受派运行时 node 不存在。")
    _require(Path(runtime["cli_entry"]).is_file(), "TARGET_RUNTIME_UNAVAILABLE", "受派运行时 DSH CLI 不存在。")
    checked = 0
    for rel, expected in runtime["profile_files"].items():
        norm = _safe_relative(rel)
        file = (profile_root / norm).resolve()
        try:
            file.relative_to(profile_root.resolve())
        except ValueError as exc:
            raise CapabilityError("ENVELOPE_INVALID", f"profile 文件越出目标 profile 根：{rel}") from exc
        _require(file.is_file(), "TARGET_PROFILE_MISMATCH", f"受派 profile 缺少已绑定文件：{norm}")
        _require(_sha256_file(file) == runtime["profile_files"][norm], "TARGET_PROFILE_MISMATCH", f"受派 profile 文件已偏离能力信封快照：{norm}")
        checked += 1
    actual_digest = profile_digest({**runtime, "profile_files": runtime["profile_files"]}, envelope["model"])
    _require(actual_digest == runtime["profile_digest_sha256"].lower(), "PROFILE_DIGEST_MISMATCH", "受派 profile 摘要校验失败。")
    actual_model = inspect_effective_runtime_config(envelope)
    return {"schema_version": SCHEMA_VERSION, "target_code": envelope["target_code"], "envelope_id": envelope["envelope_id"],
            "revision": envelope["revision"], "profile_files_verified": checked, "profile_digest_sha256": actual_digest,
            "expected_model": {"provider": envelope["model"]["provider"], "model": envelope["model"]["model"]},
            "effective_model": actual_model, "composed_config_verified": True}


def build_dispatch_binding(registry_dir: str | os.PathLike[str], target_code: str, source_code: str,
                           project_dir: str, requested_permission: str | None = None,
                           verify_runtime: bool = True) -> dict[str, Any]:
    """Single admission gate used by router before any DB/ledger/file write."""
    _require(target_code != source_code, "INVALID_TARGET", "目标不能等于派发方。")
    envelope, sha256, path = load_target_envelope(registry_dir, target_code)
    _require(os.path.normcase(os.path.abspath(envelope["workspace"])) == os.path.normcase(os.path.abspath(project_dir)),
             "TARGET_WORKSPACE_MISMATCH", "能力信封的工作目录与注册表受派项目目录不一致。")
    effective_mode = select_effective_permission(envelope, requested_permission)
    if verify_runtime:
        verify_materialised_runtime(envelope, registry_dir)
    return {
        "schema_version": SCHEMA_VERSION, "target_code": target_code, "envelope_path": str(path), "envelope_sha256": sha256,
        "envelope": envelope, "effective_permission_mode": effective_mode,
        "attestation_expected": {"envelope_id": envelope["envelope_id"], "revision": envelope["revision"],
                                 "envelope_sha256": sha256, "profile_digest_sha256": envelope["runtime"]["profile_digest_sha256"]},
    }


def public_binding_summary(binding: dict[str, Any]) -> dict[str, Any]:
    env = binding["envelope"]
    return {
        "target_code": binding["target_code"], "envelope_id": env["envelope_id"], "revision": env["revision"],
        "envelope_sha256": binding["envelope_sha256"], "effective_permission_mode": binding["effective_permission_mode"],
        "model": {"provider": env["model"]["provider"], "model": env["model"]["model"]},
        "runtime_profile": env["runtime"]["profile"], "approval_policy": env["runtime"]["approval_policy"],
        "profile_digest_sha256": env["runtime"]["profile_digest_sha256"],
        "capabilities": {k: len(env["capabilities"][k]) for k in ("tools", "skills", "plugins")},
        "max_steps": env["limits"]["max_steps"], "timeout_seconds": env["limits"]["timeout_seconds"],
    }
