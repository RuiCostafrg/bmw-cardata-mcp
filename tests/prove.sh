#!/usr/bin/env bash
# Run from the repository root with .NET 11, Node 24.20+, npm and Java 21.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
case "$(uname -sm)" in
  'Linux x86_64') arch=x64; digest=66d2b83663e2506f027e6169c900155d3ea5c68030d35fd7d9b4de3956871aef ;;
  'Linux aarch64') arch=arm64; digest=631eabedb5f2b4a25f7d674667e03e45a2263e6e89a47434b1fdd21a5b624874 ;;
  *) echo 'Run the proof job on Linux x64 or arm64.' >&2; exit 1 ;;
esac
fetch() {
  curl --proto '=https' --proto-redir '=https' --retry 3 -fsSL "$1" -o "$2"
  echo "$3  $2" | sha256sum --check
}
fetch "https://github.com/githubnext/pdd-kit/releases/download/0.0.13/pdd-kit-0.0.13-linux-$arch.tar.gz" "$work/kit.tar.gz" "$digest"
tar xzf "$work/kit.tar.gz" -C "$work"
(cd "$work/pdd-kit" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
export PDD_KIT_TOOLS_HOME="$work/tools"
jar="$work/tools/tla2tools/1.7.4/tla2tools.jar"
mkdir -p "$(dirname "$jar")"
fetch https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar "$jar" 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
pdd() { node "$work/pdd-kit/bin/pdd-kit.mjs" tool tla "$@"; }
pdd ready
pdd tlc Quota.model/MCQuota.tla --config Quota.model/MCQuota.cfg

dotnet restore tests/Contract.csproj --locked-mode
dotnet build tests/Contract.csproj --no-restore
cp Quota.model/*.tla Quota.model/crosscheck/Replay.tla "$work/"
dotnet tests/bin/Debug/net11.0/Contract.dll quota-table > "$work/Decisions.tla"
cp Quota.model/MCQuota.cfg "$work/Replay.cfg"
echo 'INVARIANT Agreement' >> "$work/Replay.cfg"
pdd tlc "$work/Replay.tla" --config "$work/Replay.cfg"
