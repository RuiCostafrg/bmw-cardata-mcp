"""Require a passing baseline and a specific failing assertion for each built mutant."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile

mutations = [
    ("Program.cs", "ReadOnly = true", "ReadOnly = false", "read-only annotation"),
    ("Program.cs", "start >= end", "start > end", "invalid start 2026-03-01"),
    ("Program.cs", "GetByteCount(Cursor) > 4096", "GetByteCount(Cursor) > 4097", "oversized cursor"),
    ("Program.cs", "!Container.All(char.IsAsciiLetterOrDigit)", "false", "invalid container ../1234567890"),
    ("ManagedKey.cs", "secret.IndexOfAnyExcept((byte)0) < 0", "false", "Invalid managed key accepted"),
    ("ManagedKey.cs", "secret, key, salt,", "secret, key, new byte[32],", "Salt ignored"),
    ("ManagedKey.cs", "Environment.SetEnvironmentVariable(Name, null);", "", "Key retained in environment"),
    ("Session.cs", "General.Contains(key)", "true", "Telemetry privacy failed"),
    ("PipeIdentity.cs", "return lookup() == own;", "return true;", "Virtual root accepted"),
]

# Generate boundary, comparison, update and deletion mutants for each quota rule.
for target, variants in {
    "Limit = 50": ["Limit = 49", "Limit = 51"],
    "today > day": ["today >= day", "today != day", "today < day"],
    "day = today;": [""],
    "used = 0;": ["used = 1;", ""],
    "used >= Limit": ["used > Limit", "used < Limit"],
    "used++;": ["used--;", ""],
    "used = Limit;": ["used = Limit - 1;", "used = 0;"],
}.items():
    for variant in variants:
        mutations.append(("Quota.cs", target, variant, "Quota contract failed"))

survivors = []
with tempfile.TemporaryDirectory() as work:
    # Never leave a weakened binary or modified source in the developer checkout.
    root = Path(work)
    (root / "tests").mkdir()
    for folder in (Path("."), Path("tests")):
        for pattern in ("*.cs", "*.csproj", "*.py", "packages.lock.json", "global.json"):
            for path in folder.glob(pattern):
                shutil.copyfile(path, root / path)
    subprocess.run(["dotnet", "restore", "tests/Contract.csproj", "--locked-mode"], cwd=root, check=True)
    build = ["dotnet", "build", "tests/Contract.csproj", "--no-restore"]
    smoke = [sys.executable, "tests/smoke.py"]
    contract = ["dotnet", "tests/bin/Debug/net11.0/Contract.dll"]
    for command in (build, smoke, contract):
        subprocess.run(command, cwd=root, check=True)
    for file, old, new, expected in mutations:
        source = root / file
        original = source.read_text(encoding="utf-8")
        if original.count(old) != 1:
            raise RuntimeError(f"Stale mutant: {old}")
        source.write_text(original.replace(old, new), encoding="utf-8")
        subprocess.run(build, cwd=root, check=True)
        args = smoke if file == "Program.cs" else contract
        result = subprocess.run(args, cwd=root, capture_output=True, text=True, timeout=90)
        marker = "AssertionError: " if args == smoke else "Unhandled exception. System.Exception: "
        if result.returncode == 0:
            survivors.append(f"{file}: {old} -> {new}")
        elif marker + expected not in result.stderr.splitlines():
            raise RuntimeError(f"Mutation {old} did not trigger {expected}: {result.stderr!r}")
        else:
            print(f"Killed {file}: {old} -> {new}")
        source.write_text(original, encoding="utf-8")

total = len(mutations)
killed = total - len(survivors)
summary = f"Targeted mutation score: {killed}/{total} ({100 * killed / total:.2f}%). Required: >90%."
print(summary)
if "GITHUB_STEP_SUMMARY" in os.environ:
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as report:
        print(summary, file=report)
for survivor in survivors:
    print("Survived:", survivor)
if killed * 100 <= total * 90:
    raise SystemExit("Mutation score must exceed 90%")
if survivors:
    raise SystemExit("Mandatory security or quota mutation survived")
