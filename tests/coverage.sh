set -eu
python3 tests/smoke.py
dotnet tests/bin/Debug/net10.0/Contract.dll
