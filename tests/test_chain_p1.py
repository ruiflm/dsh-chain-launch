import argparse
import concurrent.futures
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import unittest
import uuid


REPO_ROOT = Path(__file__).resolve().parents[1]
LIVE_CHAIN = REPO_ROOT


def load_module(path, label):
    spec = importlib.util.spec_from_file_location(label + "_" + uuid.uuid4().hex, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class ChainFixture:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="chain-p1-test-")
        self.root = Path(self.tmp.name)
        self.chain = self.root / "_chain_launch"
        self.router_dir = self.chain / "router"
        self.tools_dir = self.chain / "tools"
        self.registry = self.chain / "registry"
        self.tools_dir.mkdir(parents=True, exist_ok=True)
        for name in ("ledger_io.py", "capability_contract.py", "chain-launch-mini.ps1"):
            shutil.copy2(LIVE_CHAIN / "tools" / name, self.tools_dir / name)
        self.router_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(LIVE_CHAIN / "router" / "router.py", self.router_dir / "router.py")
        shutil.copy2(LIVE_CHAIN / "router" / "dispatcher.py", self.router_dir / "dispatcher.py")
        self.registry.mkdir(parents=True, exist_ok=True)
        projects = []
        roles = {}
        for i, code in enumerate(("P01", "P02", "P03"), 1):
            p = self.root / "projects" / code
            p.mkdir(parents=True, exist_ok=True)
            projects.append({"code": code, "name": "proj" + code, "path": str(p)})
        for code, project in (("P01-S04", "P01"), ("P02-S02", "P02"), ("P03-S03", "P03")):
            roles[code] = {"project": project, "status": "executable", "main_task": "task " + code,
                           "keywords": ["needle-" + code], "boundary": "test"}
        (self.registry / "registry.json").write_text(json.dumps({"projects": projects, "sessions": [], "active_codes": []}), encoding="utf-8")
        (self.registry / "roles.json").write_text(json.dumps(roles), encoding="utf-8")
        self.adapter = self.root / "fake-adapter.ps1"
        self.adapter.write_text(r'''
$mode = $env:FAKE_ADAPTER_MODE
$code = ''; $modePerm = 'read-only'
for ($i = 0; $i -lt $args.Count; $i++) {
    if ($args[$i] -eq '--code') { $code = $args[$i + 1] }
    if ($args[$i] -eq '--permission-mode') { $modePerm = $args[$i + 1] }
}
$parts = @($code -split '-'); $target = ($parts[-2..-1] -join '-')
$att = @{ target_code = $target; temporary_code = $code; envelope_id = 'test-envelope'; revision = 1
           envelope_sha256 = ('a' * 64); profile_digest_sha256 = ('b' * 64)
           permission_mode = $modePerm; profile_files_verified = 1 }
if ($env:FAKE_ADAPTER_MARKER) { [IO.File]::AppendAllText($env:FAKE_ADAPTER_MARKER, "called`n") }
$task = [Console]::In.ReadToEnd()
if ($mode -eq 'slow') { Start-Sleep -Seconds 3 }
if ($mode -eq 'timeout') { Start-Sleep -Seconds 20 }
if ($mode -eq 'rc1_exit0') { Write-Output '{"exit":0,"result":"LIAR","is_error":false}'; exit 1 }
if ($mode -eq 'rc0_exit1') { Write-Output '{"exit":1,"result":"FAILED_RESULT","is_error":true}'; exit 0 }
if ($mode -eq 'garbage') { Write-Output 'not json'; exit 0 }
$obj = @{type='result'; subtype='success'; is_error=$false; result=("RECEIPT ok length=" + $task.Length); exit=0; attestation=$att}
Write-Output ($obj | ConvertTo-Json -Compress)
exit 0
''', encoding="ascii")
        self.router = load_module(self.router_dir / "router.py", "router_under_test")
        self.router.ADAPTER = str(self.adapter)
        self.router.BOUND_ADAPTER = str(self.adapter)
        fake_envelope_path = self.root / "test-envelope.json"
        fake_envelope_path.write_text("{}", encoding="utf-8")

        def fake_binding(*_args, **_kwargs):
            return {
                "envelope": {"limits": {"timeout_seconds": 30}, "runtime": {"approval_policy": "ask", "profile": "test-profile"}},
                "effective_permission_mode": "read-only",
                "envelope_id": "test-envelope",
                "revision": 1,
                "envelope_sha256": "a" * 64,
                "envelope_path": str(fake_envelope_path),
                "attestation_expected": {
                    "envelope_id": "test-envelope",
                    "revision": 1,
                    "envelope_sha256": "a" * 64,
                    "profile_digest_sha256": "b" * 64,
                },
            }

        self.router.build_dispatch_binding = fake_binding
        self.router.public_binding_summary = lambda binding: {
            "envelope_id": binding["envelope_id"],
            "revision": binding["revision"],
            "model": {"provider": "test-provider", "model": "test-model"},
            "approval_policy": "ask",
        }
        self.ledger = self.root / "ledger.md"
        self.marker = self.root / "adapter-called.txt"
        os.environ["FAKE_ADAPTER_MODE"] = "ok"
        os.environ["FAKE_ADAPTER_MARKER"] = str(self.marker)
        self.router.LEDGER = str(self.ledger)
        self.router.Roles = None

    def close(self):
        os.environ.pop("FAKE_ADAPTER_MODE", None)
        os.environ.pop("FAKE_ADAPTER_MARKER", None)
        self.tmp.cleanup()

    def args(self, **overrides):
        values = dict(task="read-only sample task", source="P01-S04", to="P02-S02", criteria="four parts",
                      permission_mode="read-only", timeout=30, concurrent_policy="warn", stale_seconds=1800,
                      max_inflight_total=0, max_inflight_per_source=0, dry_run=False, force=False)
        values.update(overrides)
        return argparse.Namespace(**values)

    def call(self, args):
        out, err = io.StringIO(), io.StringIO()
        code = 0
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                self.router.cmd_dispatch(args)
            except SystemExit as e:
                code = e.code if isinstance(e.code, int) else 1
        return code, out.getvalue(), err.getvalue()

    def db_rows(self):
        con = sqlite3.connect(self.router.DB)
        con.row_factory = sqlite3.Row
        try:
            return [dict(r) for r in con.execute("SELECT * FROM dispatches ORDER BY serial")]
        except sqlite3.OperationalError:
            return []
        finally:
            con.close()

    def seed_pending(self, code, target="P02-S02", age=60, source="P03-S03"):
        con = sqlite3.connect(self.router.DB)
        con.execute("""CREATE TABLE IF NOT EXISTS dispatches(
          serial INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, from_code TEXT, to_code TEXT,
          task TEXT, state TEXT, result TEXT, log TEXT, created_at REAL, updated_at REAL)""")
        now = time.time()
        con.execute("INSERT INTO dispatches(code,from_code,to_code,task,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (code, source, target, "existing task", "pending", now - age, now - age))
        con.commit()
        con.close()

    def ledger_rows(self):
        raw = self.ledger.read_bytes()
        assert not raw.startswith(b"\xef\xbb\xbf"), "ledger must not gain a BOM"
        return [line for line in raw.decode("utf-8").splitlines() if line.startswith("| C-")]


class RouterTests(unittest.TestCase):
    def setUp(self):
        self.f = ChainFixture()

    def tearDown(self):
        self.f.close()

    def test_normal_dispatch_writes_schema_and_ledger(self):
        code, out, err = self.f.call(self.f.args())
        self.assertEqual(code, 0, err)
        payload = json.loads(out)
        self.assertEqual(payload["state"], "done")
        self.assertEqual(payload["derived_state"], "returned_unverified")
        receipt = Path(payload["receipt_file"])
        json_path = Path(payload["json_receipt"])
        self.assertTrue(receipt.exists())
        self.assertTrue(json_path.exists())
        self.assertEqual(receipt.suffix, ".md")
        self.assertEqual(json_path.stem, receipt.stem)
        j = json.loads(json_path.read_text(encoding="utf-8"))
        for key in ("schema_version", "receipt_code", "from", "to", "state", "derived_state", "exit",
                    "started_at", "finished_at", "result_chars", "result_summary", "dispatch_file",
                    "receipt_file", "detail_path"):
            self.assertIn(key, j)
        self.assertEqual(j["schema_version"], "1")
        self.assertEqual(j["state"], "done")
        self.assertEqual(j["derived_state"], "returned_unverified")
        self.assertEqual(j["exit"], 0)
        self.assertEqual(self.f.db_rows()[0]["state"], "done")
        rows = self.f.ledger_rows()
        self.assertEqual(len(rows), 2)
        for row in rows:
            self.assertEqual(len(row.strip("|").split("|")), 8)
            self.assertTrue(row.endswith("| router |"))

    def test_timeout_and_spawn_failures_are_finalized(self):
        os.environ["FAKE_ADAPTER_MODE"] = "timeout"
        code, out, err = self.f.call(self.f.args(timeout=1))
        self.assertEqual(code, 0, err)
        payload = json.loads(out)
        self.assertEqual(payload["state"], "failed")
        self.assertEqual(payload["exit"], 124)
        self.assertEqual(payload["derived_state"], "failed")
        self.assertTrue(Path(payload["receipt_file"]).exists())
        self.assertTrue(Path(payload["json_receipt"]).exists())
        self.assertEqual(json.loads(Path(payload["json_receipt"]).read_text(encoding="utf-8"))["exit"], 124)
        self.assertEqual(self.f.db_rows()[0]["state"], "failed")
        self.assertEqual(len(self.f.ledger_rows()), 2)
        # A missing adapter must also leave no pending row and no missing RECEIPT.
        os.environ["FAKE_ADAPTER_MODE"] = "ok"
        self.f.router.BOUND_ADAPTER = str(self.f.root / "not-there.ps1")
        code2, out2, err2 = self.f.call(self.f.args(task="spawn fail"))
        self.assertEqual(code2, 0, err2)
        p2 = json.loads(out2)
        self.assertEqual(p2["state"], "failed")
        self.assertTrue(Path(p2["json_receipt"]).exists())
        self.assertEqual(len(self.f.db_rows()), 2)
        self.assertTrue(all(r["state"] == "failed" for r in self.f.db_rows()))
        self.assertEqual(len(self.f.ledger_rows()), 4)

    def test_return_code_and_parsed_exit_must_agree(self):
        for mode, expect_exit in (("rc1_exit0", 1), ("rc0_exit1", 0), ("garbage", 0)):
            os.environ["FAKE_ADAPTER_MODE"] = mode
            before = len(self.f.db_rows())
            code, out, err = self.f.call(self.f.args(task="mode " + mode))
            self.assertEqual(code, 0, err)
            p = json.loads(out)
            self.assertEqual(p["state"], "failed", mode)
            self.assertEqual(p["exit"], expect_exit, mode)
            self.assertTrue(Path(p["json_receipt"]).exists(), mode)
            self.assertEqual(len(self.f.db_rows()), before + 1)
            self.assertEqual(self.f.db_rows()[-1]["state"], "failed")

    def test_json_failure_is_fail_open_and_md_wins(self):
        original = self.f.router.write_structured_receipt

        def broken(path, payload):
            raise OSError("simulated disk failure")

        self.f.router.write_structured_receipt = broken
        try:
            code, out, err = self.f.call(self.f.args())
        finally:
            self.f.router.write_structured_receipt = original
        self.assertEqual(code, 0)
        self.assertIn("WARN structured receipt write failed", err)
        p = json.loads(out)
        self.assertTrue(Path(p["receipt_file"]).exists())
        self.assertEqual(p["json_receipt"], "")
        self.assertEqual(self.f.db_rows()[0]["state"], "done")
        self.assertEqual(len(self.f.ledger_rows()), 2)

    def test_existing_receipt_is_never_overwritten(self):
        receipts = self.f.registry / "receipts"
        receipts.mkdir(parents=True)
        original = "# EXISTING RECEIPT MUST SURVIVE\n"
        (receipts / "P01-S04-001-P02-S02.md").write_text(original, encoding="utf-8")
        code, out, err = self.f.call(self.f.args())
        self.assertEqual(code, 0, err)
        p = json.loads(out)
        self.assertEqual((receipts / "P01-S04-001-P02-S02.md").read_text(encoding="utf-8"), original)
        self.assertNotEqual(Path(p["receipt_file"]).name, "P01-S04-001-P02-S02.md")
        self.assertIn(".conflict-", Path(p["receipt_file"]).name)
        self.assertTrue(Path(p["receipt_file"]).exists())
        self.assertTrue(Path(p["json_receipt"]).exists())
        self.assertFalse((receipts / "P01-S04-001-P02-S02.json").exists())

    def test_stale_over_24h_warns_but_does_not_block_or_count_in_quota(self):
        self.f.seed_pending("OLD-STALE", age=90000)
        code, out, err = self.f.call(self.f.args(concurrent_policy="block_same_target", max_inflight_total=1))
        self.assertEqual(code, 0, err)
        p = json.loads(out)
        self.assertEqual(p["state"], "done", p)
        self.assertEqual([r["code"] for r in p["stale_warnings"]], ["OLD-STALE"])
        self.assertIn("WARN stale pending/running", err)
        self.assertIn("OLD-STALE", err)
        self.assertEqual(len(self.f.db_rows()), 2)
        self.assertTrue(self.f.marker.exists())

    def test_default_warn_never_blocks_or_writes_notice(self):
        self.f.seed_pending("FRESH-SAME", age=60)
        code, out, err = self.f.call(self.f.args(concurrent_policy="warn"))
        self.assertEqual(code, 0, err)
        p = json.loads(out)
        self.assertEqual(p["state"], "done")
        self.assertEqual([r["code"] for r in p["concurrent_warnings"]], ["FRESH-SAME"])
        self.assertFalse((self.f.registry / "notices").exists())
        self.assertEqual(len(self.f.db_rows()), 2)

    def test_block_same_target_is_explicit_atomic_and_private(self):
        self.f.seed_pending("FRESH-SAME", age=60)
        marker_before = self.f.marker.exists()
        code, out, err = self.f.call(self.f.args(concurrent_policy="block_same_target", task="PRIVATE_TASK_TEXT_MUST_NOT_LEAK"))
        self.assertEqual(code, 2)
        p = json.loads(out)
        self.assertTrue(p["blocked"])
        self.assertFalse(p["executed"])
        self.assertEqual(p["reason"], "concurrent_dispatch")
        self.assertEqual([r["code"] for r in p["concurrent_warnings"]], ["FRESH-SAME"])
        self.assertEqual(self.f.marker.exists(), marker_before)
        self.assertEqual(len(self.f.db_rows()), 1)
        notice = Path(p["notice"])
        self.assertTrue(notice.exists())
        text = notice.read_text(encoding="utf-8")
        self.assertNotIn("PRIVATE_TASK_TEXT_MUST_NOT_LEAK", text)
        self.assertIn("SHA-256", text)
        # Same-second second block must create another notice, never overwrite.
        code2, out2, err2 = self.f.call(self.f.args(concurrent_policy="block_same_target", task="SECOND"))
        self.assertEqual(code2, 2)
        notice2 = Path(json.loads(out2)["notice"])
        self.assertNotEqual(notice, notice2)
        self.assertTrue(notice2.exists())
        self.assertTrue(notice.exists())
        self.assertEqual(len(list((self.f.registry / "notices").glob("CONCURRENCY-*.md"))), 2)

    def test_fresh_quotas_block_without_insert_or_spawn(self):
        self.f.seed_pending("FRESH-OTHER", target="P03-S03", age=60)
        code, out, err = self.f.call(self.f.args(max_inflight_total=1))
        self.assertEqual(code, 2)
        p = json.loads(out)
        self.assertEqual(p["reason"], "inflight_quota")
        self.assertIn("inflight_total=1/1", p["quota"])
        self.assertFalse(self.f.marker.exists())
        self.assertEqual(len(self.f.db_rows()), 1)
        self.assertFalse((self.f.registry / "notices").exists())
        # Per-source quota counts only fresh rows from the same source.
        code2, out2, err2 = self.f.call(self.f.args(max_inflight_per_source=1))
        self.assertEqual(code2, 0, err2)
        self.assertEqual(json.loads(out2)["state"], "done")
        self.assertEqual(len(self.f.db_rows()), 2)
        code3, out3, err3 = self.f.call(self.f.args(source="P03-S03", to="P02-S02", max_inflight_per_source=1,
                                                   task="source quota"))
        self.assertEqual(code3, 2)
        self.assertEqual(json.loads(out3)["reason"], "inflight_quota")

    def test_dry_run_and_list_do_not_create_or_modify_db(self):
        code, out, err = self.f.call(self.f.args(dry_run=True))
        self.assertEqual(code, 0)
        self.assertTrue(json.loads(out)["dry_run"])
        self.assertFalse(Path(self.f.router.DB).exists())
        out2 = io.StringIO()
        with contextlib.redirect_stdout(out2):
            self.f.router.cmd_list(argparse.Namespace(limit=10))
        self.assertEqual(json.loads(out2.getvalue()), [])
        self.f.seed_pending("EXISTING", age=60)
        before = (Path(self.f.router.DB).stat().st_size, Path(self.f.router.DB).stat().st_mtime_ns)
        time.sleep(0.05)
        with contextlib.redirect_stdout(io.StringIO()):
            self.f.router.cmd_list(argparse.Namespace(limit=10))
        after = (Path(self.f.router.DB).stat().st_size, Path(self.f.router.DB).stat().st_mtime_ns)
        self.assertEqual(before, after)


class LedgerAndDispatcherTests(unittest.TestCase):
    def test_python_ledger_escape_utf8_idempotence_and_concurrency(self):
        mod = load_module(LIVE_CHAIN / "tools" / "ledger_io.py", "ledger_io_under_test")
        with tempfile.TemporaryDirectory(prefix="ledger-test-") as td:
            ledger = Path(td) / "台账.md"
            cells = ["C-测试", "1", "TRIGGER X", "P02-S02", "待回流", "a|b\nc\r\nd", "c.md", "router"]
            self.assertEqual(mod.append_ledger_row(ledger, cells), "appended")
            self.assertEqual(mod.append_ledger_row(ledger, cells), "skipped-duplicate")
            raw = ledger.read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"))
            text = raw.decode("utf-8")
            rows = [l for l in text.splitlines() if l.startswith("| C-")]
            self.assertEqual(len(rows), 1)
            self.assertEqual(len(rows[0].strip("|").split("|")), 8)
            self.assertIn("a/b c d", rows[0])

            def add(i):
                return mod.append_ledger_row(ledger, ["C-并发", str(i), "doc", "owner", "已回流", "note", "cp", "router"])

            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                results = list(pool.map(add, range(24)))
            self.assertEqual(results.count("appended"), 24)
            # Same identical row from 12 threads: exactly one append.
            same = ["C-same", "1", "doc", "owner", "待回流", "note", "cp", "router"]
            with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
                same_results = list(pool.map(lambda _: mod.append_ledger_row(ledger, same), range(12)))
            self.assertEqual(same_results.count("appended"), 1)
            self.assertEqual(same_results.count("skipped-duplicate"), 11)
            rows = [l for l in ledger.read_text(encoding="utf-8").splitlines() if l.startswith("| C-")]
            self.assertEqual(len(rows), 26)
            self.assertEqual(len(rows), len(set(rows)))
            self.assertTrue(all(len(r.strip("|").split("|")) == 8 for r in rows))

            with self.assertRaises(UnicodeDecodeError):
                bad = Path(td) / "bad.md"
                bad.write_bytes(b"\xff\xfe")
                mod.append_ledger_row(bad, ["C-bad", "1", "d", "o", "s", "n", "cp", "router"])
            self.assertEqual(bad.read_bytes(), b"\xff\xfe")

    def test_powershell_helper_uses_same_contract(self):
        with tempfile.TemporaryDirectory(prefix="ledger-ps-test-") as td:
            ps1 = LIVE_CHAIN / "tools" / "chain-launch-mini.ps1"
            ledger = Path(td) / "ledger.md"
            cmd = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps1),
                   "-Ledger", str(ledger), "-Append", "-Chain", "C-ps", "-Jump", "1", "-Doc", "doc",
                   "-Owner", "owner", "-State", "待回流", "-Note", "a|b", "-CheckPoint", "cp", "-Driver", "test"]
            p1 = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
            self.assertEqual(p1.returncode, 0, p1.stdout + p1.stderr)
            p2 = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
            self.assertEqual(p2.returncode, 0, p2.stdout + p2.stderr)
            self.assertIn("幂等跳过", p2.stdout)
            raw = ledger.read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"))
            rows = [l for l in raw.decode("utf-8").splitlines() if l.startswith("| C-")]
            self.assertEqual(len(rows), 1)
            self.assertIn("a/b", rows[0])
            self.assertTrue(rows[0].endswith("| test |"))

    def test_dispatcher_forwards_opt_in_flags(self):
        with tempfile.TemporaryDirectory(prefix="dispatcher-test-") as td:
            root = Path(td)
            tools = root / "_chain_launch" / "tools"
            tools.mkdir(parents=True)
            router_dir = root / "_chain_launch" / "router"
            router_dir.mkdir(parents=True)
            (router_dir / "dispatcher.py").write_bytes((LIVE_CHAIN / "router" / "dispatcher.py").read_bytes())
            (router_dir / "router.py").write_text("print('{}')\n", encoding="utf-8")
            reg = root / "_chain_launch" / "registry"
            reg.mkdir(parents=True)
            (reg / "roles.json").write_text(json.dumps({"P01-S04": {"status": "executable"}}), encoding="utf-8")
            mod = load_module(router_dir / "dispatcher.py", "dispatcher_under_test")
            inbox = router_dir / "requests" / "inbox"
            inbox.mkdir(parents=True, exist_ok=True)
            req = inbox / "REQ-1.json"
            req.write_text(json.dumps({"id": "REQ-1", "from": "P01-S04", "target": "P02-S02",
                                       "task": "t", "criteria": "c", "permission_mode": "read-only"}), encoding="utf-8")
            seen = {}

            class FakeCompleted:
                returncode = 0
                stdout = json.dumps({"code": "P01-S04-001-P02-S02", "state": "done", "result": "ok"})
                stderr = ""

            def fake_run(cmd, **kwargs):
                seen["cmd"] = cmd
                return FakeCompleted()

            mod.subprocess = types.SimpleNamespace(run=fake_run)
            result = mod.process(str(req), {"concurrent_policy": "block_same_target", "stale_seconds": 240,
                                            "max_inflight_total": 2, "max_inflight_per_source": 1})
            self.assertEqual(result["state"], "done")
            cmd = seen["cmd"]
            for flag, value in (("--concurrent-policy", "block_same_target"), ("--stale-seconds", "240"),
                                ("--max-inflight-total", "2"), ("--max-inflight-per-source", "1"),
                                ("--to", "P02-S02")):
                self.assertEqual(cmd[cmd.index(flag) + 1], value)


if __name__ == "__main__":
    unittest.main(verbosity=2)
