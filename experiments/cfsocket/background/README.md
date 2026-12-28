# Background MQTT readers

Can a Durable Object read messages and send keep-alive pings while no request is
active? Yes in local Wrangler 4.176.0 with SharpFlare 0.2.1, but only when each
object has its own Wasm session. Production behavior is not tested.

## Shared Wasm session

The generated SharpFlare shim runs every object of an isolate in one Wasm
session. With two accounts, a background continuation of one object ran while the
other was active, and workerd rejected it with "Cannot perform I/O on behalf of a
different Durable Object". The request-scoped fixtures next to this one did not
hit it.

`isolate.mjs` writes bin/worker/isolated.mjs, a copy of the shim that opens one
session per object. Accounts then also stop sharing managed memory. The script
throws if the generated text differs from SharpFlare 0.2.1. This is a workaround
for generated code and belongs upstream. Memory cost per object is not measured.

## Run

Use Linux ARM64 Node and the existing Worker experiment Wrangler installation.
Set WRANGLER_JS to its absolute node_modules/wrangler/bin/wrangler.js path.
From this directory with cached NuGet packages run

```sh
export DOTNET_GCHeapHardLimit=40000000 WRANGLER_SEND_METRICS=false
export PATH="$HOME/.nuget/packages/netwasm.hosttools.linux-arm64/0.16.1/tools/bin:$PATH"
dotnet restore --locked-mode -p:NuGetAudit=false
dotnet build --no-restore -m:1 -p:UseSharedCompilation=false
node isolate.mjs
node "$WRANGLER_JS" dev --local --ip 127.0.0.1 --port 18796 --inspector-port 19796
```

Once ready run `node smoke.mjs` in another Linux Node shell, about 9 seconds.
`IDLE=24 node smoke.mjs` changes the idle seconds. Keep port 18886 free for the
fake broker and stop Wrangler with Ctrl+C afterward. To reproduce the failure,
set main in wrangler.jsonc to bin/worker/shim.mjs.

The broker drops clients that miss 1.5 times their two-second keep-alive. Each
response is the instance ID, state, connection count, reading count, last value,
its age in milliseconds and the last error. The smoke test checks that

- four simultaneous first requests open one session per account
- both objects ping every second while no request is active
- a reading is cached when it arrives, shown by its age at the next request
- after the broker drops A, A reconnects without a request
- when the broker stops answering B, B closes that session and opens a new one
- instance IDs stay the same and no account has two sessions at once

## Limits

- A session ends before the next one starts, so late readings from an old session
  have no path to the cache. No test forces that case.
- After five failed attempts the loop stops until the next request.
- Idle time is tested up to 24 seconds. Cloudflare documents that outbound
  connections stop preventing eviction after 15 minutes. An evicted object needs
  an alarm or a request to reconnect, and its cache is lost.
- Plaintext is hardcoded to 127.0.0.1 and frames have fixed shapes. No TLS, no
  authentication and no credentials. Never deploy this.
