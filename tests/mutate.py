"""Each security regression must build, then fail the stdio contract."""
import pathlib
import subprocess
import sys

source = pathlib.Path("Program.cs")
original = source.read_text(encoding="utf-8")
try:
    for old, new in [("ReadOnly = true", "ReadOnly = false"),
                     ("start >= end", "start > end"),
                     ("GetByteCount(Cursor) > 4096", "GetByteCount(Cursor) > 4097"),
                     ("!Container.All(char.IsAsciiLetterOrDigit)", "false")]:
        assert original.count(old) == 1
        source.write_text(original.replace(old, new), encoding="utf-8")
        subprocess.run(["dotnet", "build", "--no-restore"], check=True)
        result = subprocess.run([sys.executable, "tests/smoke.py"], capture_output=True)
        assert result.returncode and b"AssertionError" in result.stderr, old
finally:
    source.write_text(original, encoding="utf-8")
