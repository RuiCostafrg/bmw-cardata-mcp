# MQTT connection reuse across requests

Can a Durable Object return an HTTP response, keep its CfSocket open and use it
in a later request without a second CONNECT? Yes in local Wrangler 4.176.0 with
SharpFlare 0.2.1. Production lifetime is not tested.

Use Linux ARM64 Node and the existing Worker experiment Wrangler installation.
Set WRANGLER_JS to its absolute node_modules/wrangler/bin/wrangler.js path.
From this directory with cached NuGet packages run

```sh
export DOTNET_GCHeapHardLimit=40000000 WRANGLER_SEND_METRICS=false
export PATH="$HOME/.nuget/packages/netwasm.hosttools.linux-arm64/0.16.1/tools/bin:$PATH"
dotnet restore --locked-mode -p:NuGetAudit=false
dotnet build --no-restore -m:1 -p:UseSharedCompilation=false
node "$WRANGLER_JS" dev --local --ip 127.0.0.1 --port 18795 --inspector-port 19795
```

Once ready run `node smoke.mjs` in another Linux Node shell, about 11 seconds.
`GAPS=24 node smoke.mjs` changes the idle seconds between requests. Keep port
18885 free for the fake broker and stop Wrangler with Ctrl+C afterward.

Each response is the object's instance ID, its connection count and its
readings. The smoke test checks that

- two simultaneous first requests per account open one session, not two
- later requests keep the same instance and send no second CONNECT or SUBSCRIBE
- a reading the broker sends while no request is active reaches the next request
- when the broker drops only A, A reconnects once and B keeps its session. This
  also shows that the counters detect a reconnect

## Eviction

An open connection survived 24 idle seconds with the same instance ID. As a
control, run the Worker without the broker, request /a, wait 24 seconds and
request it again. Both return 502 because nothing is listening, and the instance
ID changes. So the local runtime does evict idle objects, and the open socket
prevented it. Cloudflare documents that outbound connections stop preventing
eviction after 15 minutes. Longer gaps and that limit are untested here.

## Limits

- Readings sent while idle wait in the socket until a request reads them.
  Nothing consumes them in the background here. See ../background for that.
- Readings sent between a dropped connection and the reconnect are lost.
- Keep-alive is 0. A real broker needs PINGREQ from a timer or alarm.
- The generated shim keeps one Wasm session per isolate, so objects in the same
  isolate share managed memory. Account separation is enforced by code there,
  not by a memory boundary.
- Plaintext is hardcoded to 127.0.0.1 and frames have fixed shapes. No TLS, no
  authentication and no credentials. Never deploy this.
