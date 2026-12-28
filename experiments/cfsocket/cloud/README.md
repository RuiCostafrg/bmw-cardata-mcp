# Streaming only while a user is connected

The first request of a user opens the MQTT session and starts a lease. Later
requests renew it. An alarm ends the lease, sends DISCONNECT and closes the
socket. The last reading is stored, so the next user request can return it with
its time before new data arrives. Account a also has a regular alarm during the
lease. Account b does not, for comparison.

## Local test

Build as described in ../background, including `node isolate.mjs`. Then run

```sh
WRANGLER_JS=/absolute/path/to/wrangler.js node smoke.mjs
```

It starts Wrangler itself and takes about 50 seconds. It checks that nothing
connects before a request, that a wrong token gets 404, that retained messages
are ignored, that an alarm reconnects after the runtime is killed inside the
lease, that the lease ends with DISCONNECT and that nothing reconnects after it.

## Cloudflare results, 27 December 2026

Workers Free, synthetic messages, test.mosquitto.org over trusted TLS. One run,
34 messages to each account at one per minute and no user requests meanwhile.

| | Account a, alarm every minute | Account b, no regular alarm |
|---|---|---|
| Object restarts | 2, both recovered by the alarm | silent about 5 minutes after its last request |
| Messages missed | 1 of 34 | 29 of 34 |

- The cause of the restarts is unknown. Eviction and the CPU limit are both
  possible. The open socket did not keep b alive for 15 minutes.
- With the .NET runtime also in the entry Worker, that Worker used 13 to 102 ms
  of CPU in successful requests, and 2 of 9 requests failed with error 1102.
- With the JavaScript entry.mjs, 69 of 69 requests succeeded in about six
  minutes and the entry Worker used 0 ms. Object requests had a median of 0 ms,
  3 of 51 used more than 10 ms and the highest used 1420 ms. The 34 minute run
  was not repeated with this entry.
- The first request after idle took 1.1 to 4.7 seconds, and 8.3 seconds on the
  very first connection. Requests to a running object had a median of 61 ms.

The deployed Worker and its data were deleted after the test. TLS with an
untrusted certificate was not tested.

## Limits

- Not a general MQTT client. QoS 0 only, one topic and frames up to 1024 bytes.
- The shared token stands in for real sign-in. Do not use this with real data.
