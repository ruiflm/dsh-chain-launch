"""Python client for the S2 alpha loopback Host bridge. Secrets stay in memory; never logged."""
import base64
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request


class BridgeError(Exception):
    def __init__(self, code, status=None):
        super().__init__(code)
        self.code = code
        self.status = status


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _hmac_b64(key: str, text: str) -> str:
    return _b64url(hmac.new(key.encode("utf-8"), text.encode("utf-8"), hashlib.sha256).digest())


def sign_request(session_key: str, method: str, path: str, body: str, timestamp_ms: int, nonce: str) -> dict:
    body_hash = _hmac_b64(session_key, "body|" + body)
    mac = _hmac_b64(session_key, f"request-v1|{method}|{path}|{timestamp_ms}|{nonce}|{body_hash}")
    return {"method": method, "path": path, "timestamp": timestamp_ms, "nonce": nonce, "mac": mac}


class HostBridgeClient:
    def __init__(self, control_file: str, timeout: float = 5.0):
        self.control_file = control_file
        self.timeout = timeout
        self._session_key = None
        self._origin = None

    def pair(self) -> None:
        try:
            with open(self.control_file, "r", encoding="utf-8") as f:
                control = json.load(f)
        except Exception:
            raise BridgeError("CONTROL_FILE_UNAVAILABLE") from None
        origin = control.get("origin")
        code = control.get("pairing")
        if not isinstance(origin, str) or not isinstance(code, str):
            raise BridgeError("CONTROL_FILE_MALFORMED")
        parsed = urllib.parse.urlparse(origin)
        if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port:
            raise BridgeError("NON_LOOPBACK_ORIGIN")
        data = json.dumps({"code": code}, separators=(",", ":")).encode("utf-8")
        req = urllib.request.Request(origin + "/bridge/pair", data=data, headers={"content-type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                out = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise BridgeError("PAIRING_REJECTED", e.code) from None
        except Exception:
            raise BridgeError("PAIRING_FAILED") from None
        key = out.get("sessionKey")
        if out.get("ok") is not True or not isinstance(key, str) or not key:
            raise BridgeError("PAIRING_REJECTED")
        self._origin, self._session_key = origin, key

    def execute(self, body: dict) -> dict:
        if not self._origin or not self._session_key:
            raise BridgeError("NOT_PAIRED")
        body_text = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
        timestamp = int(time.time() * 1000)
        nonce = _b64url(os.urandom(18))
        signed = sign_request(self._session_key, "POST", "/bridge/execute", body_text, timestamp, nonce)
        headers = {
            "content-type": "application/json",
            "x-chain-session-key": self._session_key,
            "x-chain-timestamp": str(timestamp),
            "x-chain-nonce": nonce,
            "x-chain-mac": signed["mac"],
        }
        req = urllib.request.Request(self._origin + "/bridge/execute", data=body_text.encode("utf-8"), headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return {"status": resp.status, "body": json.loads(resp.read().decode("utf-8"))}
        except urllib.error.HTTPError as e:
            try:
                payload = json.loads(e.read().decode("utf-8"))
            except Exception:
                payload = {"ok": False, "errorCode": "BRIDGE_HTTP_ERROR"}
            return {"status": e.code, "body": payload}
        except Exception:
            raise BridgeError("BRIDGE_REQUEST_FAILED") from None

    def close(self) -> None:
        self._session_key = None
