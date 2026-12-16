"""S2 dsh-host-bound dispatch adapter. Pure control-plane glue; no credential logging."""
import hashlib
import json
from host_bridge_client import HostBridgeClient, BridgeError


class HostDispatchError(Exception):
    def __init__(self, code, diagnostics=None):
        super().__init__(code)
        self.code = code
        self.diagnostics = diagnostics


def build_host_request(*, envelope_path, expected_sha256, envelope, code, target_code, prompt, timeout_ms, idempotency_key):
    if envelope.get("schema_version") != 2 or envelope.get("status") != "bound" or (envelope.get("runtime") or {}).get("kind") != "dsh-host-bound":
        raise HostDispatchError("ENVELOPE_NOT_HOST_BOUND")
    with open(envelope_path, "rb") as f:
        raw = f.read()
    actual = hashlib.sha256(raw).hexdigest()
    if actual != expected_sha256:
        raise HostDispatchError("ENVELOPE_SHA_MISMATCH")
    if target_code != envelope.get("target_code"):
        raise HostDispatchError("TARGET_MISMATCH")
    return {
        "code": code, "targetCode": target_code, "envelopeSha256": actual,
        "prompt": prompt, "cwd": envelope["workspace"]["cwd"],
        "permissionMode": "read-only", "approvalPolicy": "ask",
        "timeoutMs": int(timeout_ms), "idempotencyKey": idempotency_key,
    }


def dispatch_via_host(*, control_file, request, expected_provider, expected_model, preset, client_factory=HostBridgeClient, timeout=65):
    client = client_factory(control_file, timeout=timeout)
    try:
        try:
            client.pair()
        except BridgeError as e:
            raise HostDispatchError(e.code) from None
        try:
            response = client.execute(request)
        except BridgeError as e:
            raise HostDispatchError(e.code) from None
        finally:
            client.close()
    finally:
        # No-op if already closed; the key is never serialized.
        try: client.close()
        except Exception: pass
    if response.get("status") != 200:
        body = response.get("body") or {}
        diag = body.get("diagnostics") if isinstance(body.get("diagnostics"), dict) else None
        raise HostDispatchError(body.get("errorCode") or "HOST_EXECUTION_REJECTED", diagnostics=diag)
    body = response.get("body") or {}
    att = body.get("attestation") or {}
    checks = [
        body.get("ok") is True,
        att.get("verified") is True, att.get("kind") == "dsh-host-bound",
        att.get("envelopeSha256") == request["envelopeSha256"],
        att.get("targetCode") == request["targetCode"],
        att.get("provider") == expected_provider, att.get("model") == expected_model,
        att.get("preset") == preset,
        att.get("permissionPreset") == "read-only", att.get("sandboxMode") == "read-only",
        att.get("approvalPolicy") == "ask", att.get("toolCalls") == 0,
        att.get("stopReason") == "completed", att.get("disposed") is True,
        att.get("queuedAfterDispose") == 0,
    ]
    if not all(checks):
        raise HostDispatchError("ATTESTATION_VERIFICATION_FAILED")
    output = att.get("output") or []
    text = "\n".join(str(x) for x in output if isinstance(x, str))
    if not text.strip():
        raise HostDispatchError("EMPTY_OUTPUT")
    return {"ok": True, "result": text, "attestation": att, "temporary_session_id": body.get("temporarySessionId"), "provider_requested": expected_provider, "model_requested": expected_model}
