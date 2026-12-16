"""Durable, isolated ledger for S2 dsh-host-bound dispatches. Never writes legacy router.db rows."""
import json
import os
import sqlite3
import time


class HostReceiptError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


SCHEMA = """
CREATE TABLE IF NOT EXISTS host_bound_dispatches (
  serial INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  from_code TEXT NOT NULL,
  to_code TEXT NOT NULL,
  task TEXT NOT NULL,
  criteria TEXT NOT NULL,
  envelope_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','running','done','failed')),
  result TEXT NOT NULL DEFAULT '',
  child_session_id TEXT,
  attestation_json TEXT,
  evidence_hash TEXT,
  error_code TEXT,
  error_diagnostics_json TEXT,
  runtime_kind TEXT NOT NULL DEFAULT 'dsh-host-bound',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
"""


class HostBoundReceipts:
    def __init__(self, path):
        self.path = path
        parent = os.path.dirname(os.path.abspath(path))
        os.makedirs(parent, exist_ok=True)
        self.con = sqlite3.connect(path)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        cols = {r[1] for r in self.con.execute("PRAGMA table_info(host_bound_dispatches)").fetchall()}
        if "error_diagnostics_json" not in cols:
            self.con.execute("ALTER TABLE host_bound_dispatches ADD COLUMN error_diagnostics_json TEXT")
        self.con.commit()

    def reserve(self, *, from_code, to_code, task, criteria, envelope_sha256, now=None):
        if not all(isinstance(x, str) and x for x in (from_code, to_code, task, criteria, envelope_sha256)):
            raise HostReceiptError("INVALID_DISPATCH_INPUT")
        now = time.time() if now is None else now
        with self.con:
            cur = self.con.execute(
                "INSERT INTO host_bound_dispatches(code,from_code,to_code,task,criteria,envelope_sha256,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                ("pending", from_code, to_code, task, criteria, envelope_sha256, "prepared", now, now),
            )
            serial = cur.lastrowid
            code = f"{from_code}-H{serial:03d}-{to_code}"
            self.con.execute("UPDATE host_bound_dispatches SET code=? WHERE serial=?", (code, serial))
        return {"serial": serial, "code": code, "state": "prepared"}

    def _transition(self, code, src, dst, sets, values):
        row = self.get(code)
        if row is None or row["state"] not in src:
            raise HostReceiptError("INVALID_STATE_TRANSITION")
        extra = f", {sets}" if sets else ""
        sql = f"UPDATE host_bound_dispatches SET state=?{extra}, updated_at=? WHERE code=? AND state=?"
        with self.con:
            cur = self.con.execute(sql, [dst, *values, time.time(), code, row["state"]])
            if cur.rowcount != 1:
                raise HostReceiptError("CONCURRENT_STATE_CHANGE")

    def mark_running(self, code):
        self._transition(code, ("prepared",), "running", "", [])

    def mark_done(self, code, *, result, child_session_id, attestation, now=None):
        if not isinstance(attestation, dict) or attestation.get("verified") is not True:
            raise HostReceiptError("ATTESTATION_NOT_VERIFIED")
        if not isinstance(result, str) or not result.strip():
            raise HostReceiptError("EMPTY_RESULT")
        self._transition(code, ("running",), "done", "result=?, child_session_id=?, attestation_json=?, evidence_hash=?, error_code=NULL", [result, child_session_id, json.dumps(attestation, ensure_ascii=False, sort_keys=True), attestation.get("evidenceHash")])

    def mark_failed(self, code, *, error_code, attestation=None, diagnostics=None):
        if not isinstance(error_code, str) or not error_code:
            raise HostReceiptError("MISSING_ERROR_CODE")
        safe_diag = diagnostics if isinstance(diagnostics, dict) else None
        self._transition(code, ("prepared", "running"), "failed", "error_code=?, attestation_json=?, error_diagnostics_json=?", [error_code, json.dumps(attestation, ensure_ascii=False, sort_keys=True) if isinstance(attestation, dict) else None, json.dumps(safe_diag, ensure_ascii=False, sort_keys=True) if safe_diag is not None else None])

    def get(self, code):
        r = self.con.execute("SELECT * FROM host_bound_dispatches WHERE code=?", (code,)).fetchone()
        return dict(r) if r is not None else None

    def list_recent(self, limit=20, state=None):
        """Read-only status feed for dispatcher/dashboard integrations; newest first."""
        if not isinstance(limit, int) or limit < 1 or limit > 500:
            raise HostReceiptError("INVALID_LIMIT")
        if state is not None and state not in ("prepared", "running", "done", "failed"):
            raise HostReceiptError("INVALID_STATE_FILTER")
        if state is None:
            rows = self.con.execute("SELECT * FROM host_bound_dispatches ORDER BY serial DESC LIMIT ?", (limit,)).fetchall()
        else:
            rows = self.con.execute("SELECT * FROM host_bound_dispatches WHERE state=? ORDER BY serial DESC LIMIT ?", (state, limit)).fetchall()
        return [dict(r) for r in rows]

    def close(self):
        self.con.close()
