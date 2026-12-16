"""Routing helpers for S2 dsh-host-bound envelopes. No legacy adapter or production DB writes here."""
import hashlib
import json
import os
from host_dispatch_adapter import HostDispatchError, build_host_request, dispatch_via_host


def detect_host_bound_envelope(registry_dir, target_code):
    """Return (path, raw_bytes, envelope, sha) only for a syntactically matching schema2 host-bound file."""
    safe = isinstance(target_code, str) and target_code and all(c.isalnum() or c in "_-" for c in target_code)
    if not safe:
        return None
    path = os.path.join(registry_dir, "capability-envelopes", target_code + ".json")
    if not os.path.isfile(path):
        return None
    with open(path, "rb") as f:
        raw = f.read()
    try:
        env = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(env, dict) or env.get("schema_version") != 2 or env.get("status") != "bound" or (env.get("runtime") or {}).get("kind") != "dsh-host-bound":
        return None
    if env.get("target_code") != target_code:
        return None
    return path, raw, env, hashlib.sha256(raw).hexdigest()


def dispatch_host_bound(*, registry_dir, target_code, source_code, dispatch_code, task, criteria, control_file, timeout_seconds=60, client_factory=None):
    detected = detect_host_bound_envelope(registry_dir, target_code)
    if detected is None:
        raise HostDispatchError("NOT_HOST_BOUND")
    path, raw, env, sha = detected
    runtime, model = env.get("runtime") or {}, env.get("model") or {}
    # HostExecutor requires the official preset and provider/model route to be bound in the target profile.
    if runtime.get("permission_mode") != "read-only" or runtime.get("approval_policy") != "ask":
        raise HostDispatchError("RUNTIME_POLICY_MISMATCH")
    if not isinstance(runtime.get("agent_preset"), str) or not runtime.get("agent_preset"):
        raise HostDispatchError("ENVELOPE_PRESET_REQUIRED")
    if model.get("provider") != "deepseek-account" or model.get("model") != "deepseek-flash":
        raise HostDispatchError("MODEL_ROUTE_NOT_ENABLED_FOR_S2")
    prompt = f"链式启动受控临时任务 {dispatch_code}\n任务：{task}\n验收判据：{criteria}\n仅回复任务结果；不得调用未授权工具或请求超出绑定的权限。"
    req = build_host_request(envelope_path=path, expected_sha256=sha, envelope=env, code=dispatch_code, target_code=target_code, prompt=prompt, timeout_ms=int(timeout_seconds) * 1000, idempotency_key=f"{source_code}:{dispatch_code}:1")
    kwargs = dict(control_file=control_file, request=req, expected_provider=model["provider"], expected_model=model["model"], preset=runtime["agent_preset"], timeout=float(timeout_seconds) + 5)
    if client_factory is not None:
        kwargs["client_factory"] = client_factory
    out = dispatch_via_host(**kwargs)
    return {**out, "dispatch_code": dispatch_code, "envelope_path": str(path), "envelope_sha256": sha, "receipt_draft": f"临时会话：{dispatch_code}\n承接状态：完成\n结论或证据：{out['result']}\n未办：以验收判据核对\n边界：dsh-host-bound {sha[:12]}…（lab-alpha 回执草案）"}
