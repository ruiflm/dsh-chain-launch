"""Read-only summary of S2 host-bound receipts (never returns secrets/prompts)."""
import argparse
import json
import os
import sqlite3
import sys


def summary(db_path, limit=20, state=None):
    if state is not None and state not in ("prepared", "running", "done", "failed"):
        raise ValueError("INVALID_STATE")
    if not 1 <= limit <= 500:
        raise ValueError("INVALID_LIMIT")
    con = sqlite3.connect("file:" + db_path + "?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(host_bound_dispatches)").fetchall()}
        diag_expr = "error_diagnostics_json" if "error_diagnostics_json" in cols else "NULL AS error_diagnostics_json"
        sql = "SELECT serial,code,from_code,to_code,state,result,child_session_id,evidence_hash,error_code," + diag_expr + ",created_at,updated_at FROM host_bound_dispatches"
        args = []
        if state:
            sql += " WHERE state=?"; args.append(state)
        sql += " ORDER BY serial DESC LIMIT ?"; args.append(limit)
        rows = []
        for r in con.execute(sql, args):
            item = dict(r)
            raw_diag = item.pop("error_diagnostics_json", None)
            try:
                diag = json.loads(raw_diag) if raw_diag else None
                item["error_diagnostics"] = diag if isinstance(diag, dict) else None
            except Exception:
                item["error_diagnostics"] = None
            rows.append(item)
    finally:
        con.close()
    counts = {}
    return {"ok": True, "runtime_kind": "dsh-host-bound", "count": len(rows), "rows": rows}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.environ.get("CHAIN_LAUNCH_HOST_DB", ""))
    ap.add_argument("--limit", type=int, default=20)
    ap.add_argument("--state", choices=["prepared", "running", "done", "failed"])
    a = ap.parse_args(argv)
    try:
        print(json.dumps(summary(a.db, a.limit, a.state), ensure_ascii=False, indent=2))
    except Exception as e:
        print(json.dumps({"ok": False, "errorCode": type(e).__name__}, ensure_ascii=False))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
