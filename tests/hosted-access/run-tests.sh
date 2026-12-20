#!/usr/bin/env bash
set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

# PRoot on Termux needs a bounded GC heap. This value is harmless on a normal
# Linux host and can be overridden by the caller.
export DOTNET_GCHeapHardLimit="${DOTNET_GCHeapHardLimit:-40000000}"

exec dotnet run --project "$here/HostedAccess.csproj" --configuration Release -- "$@"
