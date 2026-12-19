set -eu
python3 tests/smoke.py
dotnet tests/bin/Debug/net11.0/Contract.dll
