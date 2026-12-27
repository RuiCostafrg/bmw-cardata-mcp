# TypeScript, Blood and C# on Cloudflare

Three versions of the lease probe in ../cloud, behind the same front door.

- **TypeScript**: probe.ts and core.ts on the native runtime API.
- **Blood 0.0.25**: the same probe.ts, with MQTT frames built and parsed in
  blood/mqtt.blood. Blood has no socket access on Workers, so the host does the
  I/O, as in https://github.com/southpolesteve/first-blood.
- **C#**: ../cloud with SharpFlare 0.2.1 and one Wasm session per object.

## Results, 27 December 2026

One run on Workers Free with synthetic messages, all versions at once against
test.mosquitto.org over TLS. The broker confirmed every counted message.

| | TypeScript | Blood | C# |
|---|---|---|---|
| Upload, compressed | 3 KB | 7 KB | 475 KB |
| 20 users connecting at once | 20 of 20 | 20 of 20 | 20 of 20 |
| Their messages received | 80 of 80 | 80 of 80 | 80 of 80 |
| Messages of another user | 0 | 0 | 0 |
| First request in that burst, median | 1.5 s | 2.8 s | 4.5 s |
| 4 users for 34 minutes, alarm every minute | 136 of 136 | 136 of 136 | 136 of 136 |
| 1 user for 34 minutes, no regular alarm | lost after 15 min | lost after 15 min | lost after 15 min |
| Object requests over 10 ms of CPU | 1 of 127 | 1 of 136 | 25 of 124 |
| Highest CPU of an object request | 29 ms | 31 ms | 3209 ms |

- The object without a regular alarm stopped between minute 14 and 15 in every
  version. This matches the 15 minutes that Cloudflare documents. It came back
  with the next request, and the 19 messages in between were lost.
- No object with the alarm restarted. The two restarts of the earlier C# run did
  not happen again. That run also started .NET in the front Worker. The CPU
  limit is a likely cause, but this is not proven.
- All 420 requests succeeded. The bursts ran one after the other, so the broker
  may have affected their connection times. CPU figures come from sampled logs.
- The Workers and their data were deleted after the run.

## Run locally

```sh
blood build mqtt.parse -o core.wasm --emit cdylib --target wasm32-unknown-unknown --release  # in blood/
node core.test.mjs
CONFIG=typescript.jsonc OFFSET=1 WRANGLER_JS=/path/to/wrangler.js node ../cloud/smoke.mjs
```

core.test.mjs checks that both cores agree on 200,000 mutated frames. The C#
version needs the build steps of ../cloud first. Never use this with real data.
