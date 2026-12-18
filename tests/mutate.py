"""Each security regression must build, then fail the stdio contract."""
import pathlib
import subprocess
import sys

source = pathlib.Path("Program.cs")
original = source.read_text(encoding="utf-8")
try:
    for old, new, expected in [("ReadOnly = true", "ReadOnly = false", "read-only annotation"),
                     ("start >= end", "start > end", "invalid start 2026-03-01"),
                     ("GetByteCount(Cursor) > 4096", "GetByteCount(Cursor) > 4097", "oversized cursor"),
                     ("!Container.All(char.IsAsciiLetterOrDigit)", "false", "invalid container ../1234567890")]:
        assert original.count(old) == 1
        source.write_text(original.replace(old, new), encoding="utf-8")
        subprocess.run(["dotnet", "build", "--no-restore"], check=True)
        result = subprocess.run([sys.executable, "tests/smoke.py"], capture_output=True)
        failure = f"AssertionError: {expected}".encode()
        if result.returncode != 1 or result.stderr.splitlines()[-1:] != [failure]:
            raise RuntimeError(f"Mutation {old} did not trigger {expected}: {result.stderr!r}")
finally:
    source.write_text(original, encoding="utf-8")
