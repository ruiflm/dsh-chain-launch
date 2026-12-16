"""Crash-safe, cooperative append-only ledger writer for Chain Launch.

Only the Python standard library is used. On Windows, writers cooperate through
the named mutex ``Local\\DSH-ChainLaunch-Ledger-Write``; the PowerShell helper
uses the same name. The file is always appended as UTF-8 without a BOM.
"""
import contextlib
import os
import time


MUTEX_NAME = r"Local\DSH-ChainLaunch-Ledger-Write"
MAX_ROW_BYTES = 100000
HEADER = (
    "# 链式启动台账\n\n"
    "> 追加式、零删除；状态变化就地注记（保留原值）。\n\n"
    "| 链 | 跳 | 派发件 | 承接方 | 状态 | 判据／证据 | 复检点 | 驱动方式 |\n"
    "|---|---|---|---|---|---|---|---|\n"
)


class LedgerBusyError(RuntimeError):
    pass


@contextlib.contextmanager
def _ledger_lock(ledger_path, timeout_ms=15000):
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        create_mutex = k32.CreateMutexW
        create_mutex.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
        create_mutex.restype = wintypes.HANDLE
        wait = k32.WaitForSingleObject
        wait.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        wait.restype = wintypes.DWORD
        release = k32.ReleaseMutex
        release.argtypes = [wintypes.HANDLE]
        release.restype = wintypes.BOOL
        close = k32.CloseHandle
        close.argtypes = [wintypes.HANDLE]
        close.restype = wintypes.BOOL
        handle = create_mutex(None, False, MUTEX_NAME)
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            result = wait(handle, int(timeout_ms))
            # WAIT_OBJECT_0 and WAIT_ABANDONED both grant ownership.
            if result not in (0x00000000, 0x00000080):
                raise LedgerBusyError("timed out waiting for ledger write mutex")
            try:
                yield
            finally:
                release(handle)
        finally:
            close(handle)
    else:
        import fcntl

        lock_path = os.path.abspath(ledger_path) + ".lock"
        os.makedirs(os.path.dirname(lock_path) or ".", exist_ok=True)
        lock_file = open(lock_path, "a+b")
        deadline = time.monotonic() + max(0, timeout_ms) / 1000.0
        try:
            while True:
                try:
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise LedgerBusyError("timed out waiting for ledger lock file")
                    time.sleep(0.05)
            yield
        finally:
            try:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
            finally:
                lock_file.close()


def _cell(value):
    return (str(value)
            .replace("\r\n", " ")
            .replace("\r", " ")
            .replace("\n", " ")
            .replace("|", "/")
            .strip())


def append_ledger_row(path, cells, timeout_ms=15000, max_row_bytes=MAX_ROW_BYTES):
    """Append one 8-cell Markdown row under the shared mutex.

    Returns ``"appended"`` or ``"skipped-duplicate"``. An identical complete
    row is never appended twice. Any validation/write failure raises and leaves
    existing lines untouched; a single binary write plus fsync avoids half rows.
    """
    if len(cells) != 8:
        raise ValueError("ledger row requires exactly 8 cells")
    row = "| " + " | ".join(_cell(v) for v in cells) + " |"
    data = (row + "\n").encode("utf-8")
    if len(data) > max_row_bytes:
        raise ValueError("ledger row exceeds %d bytes" % max_row_bytes)
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
    with _ledger_lock(path, timeout_ms):
        if not os.path.exists(path):
            with open(path, "xb") as f:
                f.write(HEADER.encode("utf-8"))
                f.flush()
                os.fsync(f.fileno())
        with open(path, "rb") as f:
            raw = f.read()
        existing = raw.decode("utf-8-sig")
        if row in existing.splitlines():
            return "skipped-duplicate"
        newline = "\r\n" if b"\r\n" in raw else "\n"
        out = bytearray()
        if raw and not raw.endswith(b"\n"):
            out.extend(newline.encode("utf-8"))
        out.extend(row.encode("utf-8"))
        out.extend(newline.encode("utf-8"))
        with open(path, "ab") as f:
            f.write(out)
            f.flush()
            os.fsync(f.fileno())
        return "appended"
