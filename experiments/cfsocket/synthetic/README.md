# Two local MQTT sessions

Use Linux ARM64 Node and the existing Worker experiment Wrangler installation.
Set WRANGLER_JS to its absolute node_modules/wrangler/bin/wrangler.js path.
From this directory with cached NuGet packages run

```sh
export DOTNET_GCHeapHardLimit=40000000 WRANGLER_SEND_METRICS=false
export PATH="$HOME/.nuget/packages/netwasm.hosttools.linux-arm64/0.16.1/tools/bin:$PATH"
dotnet restore --locked-mode -p:NuGetAudit=false
dotnet build --no-restore -m:1 -p:UseSharedCompilation=false
node "$WRANGLER_JS" dev --local --ip 127.0.0.1 --port 18794 --inspector-port 19794
```

Once ready run `node smoke.mjs` here in another Linux Node shell. Stop
Wrangler with Ctrl+C afterward. Keep port 18884 free for the fake broker.

Only /a and /b route to objects, named by path. Each opens a fresh socket.
The broker checks clean-session MQTT 3.1.1 CONNECT and SUBSCRIBE bytes,
acknowledges each and waits for both subscriptions before publishing.
Each object checks its own topic and returns the received byte as decimal.
Expect a 200 17 and b 200 42 in either order and two DISCONNECT packets.
A second round deliberately routes each PUBLISH to the opposite connection.
Both requests must return 502 with the fixture frame error and no payload.
The broker destroys idle sockets after eight seconds and the harness aborts
after twelve seconds and destroys remaining connections.

Plaintext is hardcoded to 127.0.0.1 because SharpFlare 0.2.1 exposes no
per-socket test CA. Never deploy or use credentials. This checks concurrent
request-local delivery only. It does not test authentication, persistent
state isolation, TLS, reconnects or general MQTT parsing. All frames have
fixed shapes and one-byte remaining lengths.
