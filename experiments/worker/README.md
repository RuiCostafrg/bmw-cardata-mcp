# Synthetic BMW Worker proof

This isolated SharpFlare Worker exposes one read-only tool, `bmw_demo_charge`.
It always returns a clearly labelled synthetic 72% charge. There are no BMW
requests, accounts, credentials, storage, external bindings or deployment steps.
The production MCP server and its dependencies are outside this experiment.

## Reproduce locally

Tested on Linux ARM64 under PRoot with .NET SDK 11.0.101, SharpFlare.Sdk
0.2.1, NetWasm 0.16.1, Node 26.7.0 and Wrangler 4.176.0. The NuGet lock
is host-specific. For a different supported host, run `dotnet restore`
without locked mode once to generate the corresponding host lock.

From the repository root, in a shell with npm installed, run

```sh
cd experiments/worker
export DOTNET_GCHeapHardLimit=40000000
dotnet restore --locked-mode
dotnet build --no-restore
# On ARM64 PRoot, use Linux Node instead of Termux's Android Node.
export PATH="$HOME/.nuget/packages/netwasm.hosttools.linux-arm64/0.16.1/tools/bin:$PATH"
node "$(command -v npm)" ci --ignore-scripts --no-audit --no-fund
export WRANGLER_SEND_METRICS=false
node node_modules/wrangler/bin/wrangler.js dev --local --ip 127.0.0.1 --port 18791 --inspector-port 19791
```

Once Wrangler reports ready, run in another shell from the repository root

```sh
export DOTNET_GCHeapHardLimit=40000000
dotnet run --project tests/Contract.csproj -c Release -- worker-smoke
node experiments/worker/smoke.mjs
```

Expect `MCP SDK Worker smoke passed` and `MCP smoke passed`. The first
check runs the official .NET MCP client against the local endpoint with
default protocol negotiation. It checks read-only discovery and the exact
synthetic tool response. The second exercises HTTP and protocol errors.
Stop Wrangler with Ctrl+C. Rebuild after changing
the C# source. The bundle lives in `bin/worker/` here. MSBuild uses the
repository's ignored top-level `obj/worker/` and `bin/worker/` so generated
C# stays outside the parent SDK's source glob. The project explicitly
compiles `Worker.csharp` for the same reason.

## Scope

- Stateless Streamable HTTP at `/mcp`, protocol 2025-06-18. POST returns a
  single JSON response or an empty 202 for a notification. GET returns 405.
  No SSE, sessions, resumability, batch requests or server-initiated messages.
- The smoke test exercises initialize, initialized, tools/list, tools/call,
  ID handling, bad arguments, unknown methods and tools, malformed JSON,
  invalid requests, unsupported version headers, Origin rejection and GET.
- This hand-written subset does not enforce initialization order, validate
  every JSON-RPC field, negotiate media types or limit buffered body size.
  It rejects all Origin headers and has no authentication. Keep it on loopback.
  The MCP server SDK has not been compiled into this Worker. Cloud resource
  usage and live vehicle access remain untested.
