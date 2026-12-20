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
