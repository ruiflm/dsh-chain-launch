"""S2 host-bound dispatch orchestration: isolated receipt state machine + authenticated Host adapter."""
import os
from host_dispatch_adapter import HostDispatchError
from host_bound_receipts import HostBoundReceipts
from router_host_dispatch import detect_host_bound_envelope, dispatch_host_bound


def execute_host_bound_dispatch(*, registry_dir, receipts_path, target_code, source_code, task, criteria, control_file, timeout_seconds=60, client_factory=None):
    detected = detect_host_bound_envelope(registry_dir, target_code)
    if detected is None:
        raise HostDispatchError("NOT_HOST_BOUND")
    path, raw, env, sha = detected
    db = HostBoundReceipts(receipts_path)
    try:
        reserved = db.reserve(from_code=source_code, to_code=target_code, task=task, criteria=criteria, envelope_sha256=sha)
        code = reserved["code"]
    except Exception:
        db.close()
        raise
    # Recheck admission policy before mutating running state.
    runtime, model = env.get("runtime") or {}, env.get("model") or {}
    if runtime.get("permission_mode") != "read-only" or runtime.get("approval_policy") != "ask":
        db.mark_failed(code, error_code="RUNTIME_POLICY_MISMATCH"); db.close(); return {"ok": False, "code": code, "state": "failed", "errorCode": "RUNTIME_POLICY_MISMATCH"}
    if model.get("provider") != "deepseek-account" or model.get("model") != "deepseek-flash":
        db.mark_failed(code, error_code="MODEL_ROUTE_NOT_ENABLED_FOR_S2"); db.close(); return {"ok": False, "code": code, "state": "failed", "errorCode": "MODEL_ROUTE_NOT_ENABLED_FOR_S2"}
    db.mark_running(code)
    try:
        out = dispatch_host_bound(registry_dir=registry_dir, target_code=target_code, source_code=source_code, dispatch_code=code, task=task, criteria=criteria, control_file=control_file, timeout_seconds=timeout_seconds, client_factory=client_factory)
    except HostDispatchError as e:
        diag = getattr(e, "diagnostics", None)
        db.mark_failed(code, error_code=e.code, diagnostics=diag); db.close()
        return {"ok": False, "code": code, "state": "failed", "errorCode": e.code, "diagnostics": diag}
    except Exception:
        db.mark_failed(code, error_code="HOST_BRIDGE_FAILURE"); db.close()
        return {"ok": False, "code": code, "state": "failed", "errorCode": "HOST_BRIDGE_FAILURE"}
    db.mark_done(code, result=out["result"], child_session_id=out["temporary_session_id"], attestation=out["attestation"])
    row = db.get(code); db.close()
    return {"ok": True, **out, "code": code, "state": "done", "receipt_record": row}
