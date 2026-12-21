# MQTTnet over CfSocket

**Links, fails at Worker startup.** SharpFlare.Sdk 0.2.1, net10.0-netwasm,
NetWasm 0.16.1 and MQTTnet 5.2.0.1603 produced a Debug Worker measuring
8902.71 KiB total and 1638.40 KiB gzip in Wrangler 4.176.0's dry run.

Local Wrangler returned HTTP 500 on both /probe and /control (expected 404
for the latter). Session creation in shim.mjs eagerly binds TcpSocket.bind
in Probe.raw-adapter.mjs (bindCallable11) and fails before FetchAsync with

    TypeError: raw logical provider 'wasi:sockets/types@0.3.2' is unavailable

Selecting a custom stream at runtime does not remove that import. No socket
opened. Stream I/O, TLS and MQTT negotiation remain unverified. The provider
requests TLS from CfSocket immediately and returns AsStream(). The handler
checks that MQTTnet retained the provider and has TLS disabled before connecting.
Separately, build warning NW1016 says MQTTnet's WrapWithTlsAsync references
the missing SslClientAuthenticationOptions.set_CertificateChainPolicy.
Calling that setter would throw MissingMethodException.

## Local reproduction

From this directory on Linux ARM64 with SDK 11.0.101 and Wrangler 4.176.0
on PATH, leave loopback port 18883 unused. The lock is host-specific.

```sh
export DOTNET_GCHeapHardLimit=40000000 WRANGLER_SEND_METRICS=false
dotnet restore --locked-mode -p:NuGetAudit=false
dotnet build --no-restore -m:1 -p:UseSharedCompilation=false
wrangler deploy --dry-run --outdir bin/dry
wrangler dev --local --ip 127.0.0.1 --port 18792 --inspector-port 19792
```

From another shell, compare the first error lines and status codes.

```sh
curl -i http://127.0.0.1:18792/control
curl -i http://127.0.0.1:18792/probe
```

If startup succeeds in a later SDK, expect 404 on /control and a staged
502 on /probe with no local listener. The destination is fixed to loopback.

## Direct TLS control in a Durable Object

The separate project in `direct/` omits MQTTnet and has its own lockfile,
build outputs and Wrangler configuration. From this directory on Linux ARM64,
set WRANGLER_JS to the absolute path of the existing
`node_modules/wrangler/bin/wrangler.js` in the Worker experiment.

```sh
cd direct
export DOTNET_GCHeapHardLimit=40000000 WRANGLER_SEND_METRICS=false
export PATH="$HOME/.nuget/packages/netwasm.hosttools.linux-arm64/0.16.1/tools/bin:$PATH"
dotnet restore --locked-mode -p:NuGetAudit=false
dotnet build --no-restore -m:1 -p:UseSharedCompilation=false
node "$WRANGLER_JS" dev --local --ip 127.0.0.1 --port 18793 --inspector-port 19793
```

Once ready, run `node smoke.mjs` from `direct/` in a second Linux Node
shell with port 18883 free. Stop Wrangler with Ctrl+C afterward.

With Wrangler 4.176.0, /control returned 200 and `object ready` from the
Durable Object. The smoke listener on 127.0.0.1:18883 received the TLS
ClientHello prefix `16030100d701` and deliberately disconnected. /probe
returned 502 at the connect stage. With no listener, the same 502 occurred.
The captured bytes establish that socket I/O began. The HTTP error alone
cannot establish that. This build got past the provider startup failure
seen above. TLS completion, certificate validation, application data,
MQTT and deployed behavior remain untested.
