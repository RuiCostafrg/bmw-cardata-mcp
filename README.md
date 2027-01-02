# BMW CarData MCP

Ask your AI app about your BMW: mileage, range, doors, tyres and more. It can only
read data and never controls the car. This is an independent project, not made by BMW.

## Two ways to use it

| | Local | Invite |
| --- | --- | --- |
| Works with | Codex, Claude Code, Pi, OpenCode | Claude, ChatGPT and Gemini, also on a phone, plus Codex and Claude Code |
| Runs on | Your own computer | The project owner's server on Cloudflare |
| You install | .NET 11 and this repository | Nothing |
| You need | Your own BMW CarData client | Your own BMW CarData client and an invite code |
| Who you trust | Only your own computer | Also the person who runs the server |
| Start here | [Local setup](#local-setup) | [Use it with an invite](#use-it-with-an-invite) |

Both ways use BMW's own approval page. You never give this project your BMW password.
What your AI app reads is also seen by the company behind that app.

## Use it with an invite

1. **Ask for an invite.** [Open an issue](https://github.com/RuiCostafrg/bmw-cardata-mcp/issues/new?title=Invite%20request)
   and say which AI app you use. Issues are public, so do not write your client ID,
   VIN or email address there. The owner arranges a private way to send you the
   server address and your personal invite code.
2. **Create a BMW CarData client.** Sign in to the My BMW website of your country as the
   main user of the car, open **BMW CarData** and create a client. Turn on
   **CarData API**. Turn on **CarData Stream** too if you want live updates.
   Copy the client ID.
3. **Add the server to your app.** Follow the steps for [Claude](#claude),
   [ChatGPT](#chatgpt), [Gemini](#gemini), [Codex](#codex) or [Claude Code](#claude-code).
4. **Sign in.** Your app opens a page of this server. Enter your invite code and BMW
   client ID there, approve the code at BMW within five minutes, then return to the
   page and continue.
5. **Ask something,** such as “What is the mileage of my BMW?”

You repeat steps 3 and 4 for each app. In the steps below, `ADDRESS` is the server
address you received with your invite. It ends in `/mcp`. If an app asks for an
**OAuth client ID or secret, leave both empty.** Your BMW client ID does not go there.

### Claude

1. Open [claude.ai](https://claude.ai) in a browser and go to **Settings → Connectors**.
2. Choose **Add custom connector**. Enter the name `My BMW` and `ADDRESS`.
3. Choose **Add**, then **Connect**, and sign in.

The connector then also works in the Claude phone app with the same account.

### ChatGPT

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins) in a browser, not in the app.
2. Choose **+**, then **Add custom MCP server**.
3. Enter the name `My BMW` and `ADDRESS`, and choose **OAuth**.
4. Accept the warning, choose **Create as a plugin**, connect it and sign in.

If the option is missing, your ChatGPT plan or workspace may not allow it.

### Gemini

1. Open [gemini.google.com](https://gemini.google.com) in a browser, not in the app. Use
   a personal Google account with **History** turned on.
2. Go to **Settings → Connected Apps → Add a custom app**.
3. Enter `ADDRESS`, choose **Next** and sign in.
4. If the Connect window appears again with an empty checkbox, tick it and connect again.
5. In a chat, type `@`, choose the BMW app and ask your question. This also works in the
   Gemini phone app.

[Google lists custom apps](https://support.google.com/gemini/answer/17209137) for adults
in the US with Gemini in English. Some accounts elsewhere have the option too.

### Codex

```sh
codex mcp add bmw --url ADDRESS
codex mcp login bmw
```

Open the link that appears in a browser on the same computer and sign in. Start a new
Codex session afterwards.

### Claude Code

```sh
claude mcp add --transport http --scope user bmw ADDRESS
```

Start Claude Code, enter `/mcp`, choose **bmw** and authenticate. Use a browser on the
same computer.

App menus can change. If a step looks different, search the settings for “MCP” or
“connector”.

### Your data and leaving

Each person can read only their own cars. Connected apps can read everything BMW shares
about the car, **including its location and navigation destination**. The stored BMW data is encrypted, and the
server keeps no usable key, so the owner cannot open it. A dishonest owner could still
publish changed code. If you do not want to rely on that trust, use the local version or
[run your own server](hosted/README.md#deploy). To leave, ask your app to disconnect
BMW. This deletes your data on the server and signs out all your apps. Then remove the
client at BMW. The [hosted server page](hosted/README.md) explains the details.

## Local setup

One interactive .NET 11 process holds the BMW session, and read-only MCP tools
connect to it on the same computer. Device login, vehicle lookup, container creation
and odometer retrieval have been tested with a live BMW account. **Everything below
is about the local version.**

## Try it without BMW

Install the .NET 11 SDK on Linux or macOS. From the repository root run

```sh
dotnet restore --locked-mode
dotnet publish --no-restore -c Release -o bin/local
python3 tests/smoke.py ./bmw-mcp demo
```

On Linux and macOS the included launcher resolves dotnet through PATH. Python 3 is only for the test. [Register your client](clients.md) with the
absolute path to the executable. Running the stdio server directly waits for
an MCP client on stdin.

## Connect your vehicle

1. Open [My BMW Germany](https://www.bmw.de/de-de/mybmw/mapped-vehicle/public/car-data-info/)
   as the primary user of a supported vehicle. Follow the
   [BMW registration guide](https://bmw-cardata.bmwgroup.com/customer/public/api-documentation)
   to create a client and subscribe to **CarData API** before device authorization.
   For optional MQTT updates, follow [streaming setup](#optional-mqtt-streaming) before login.
2. To remember this account, run `./bmw-mcp login` in a private terminal.
   Enter your CarData client ID at the hidden prompt. Open the BMW link, then
   approve the code there. Run `./bmw-mcp connect` to start the broker.
   Leave the terminal open. To stay memory-only, skip login and run connect
   directly when no saved login exists. On Termux, `./bmw-mcp verify` starts
   the broker and runs the live check automatically.
3. With the client registered using `serve`, ask “What model is my BMW? List
   active telemetry containers.” Then ask “Using my first container, what are
   the charge level, range and mileage? Include each reading’s timestamp.”
   For a privacy-preserving check run `python3 tests/smoke.py --live` from the repository root. This spends up to three reads and prints counts only.
4. If there are no suitable containers, stop the broker and review
   [descriptors.txt](descriptors.txt). Run
   `./bmw-mcp create-container descriptors.txt` once. This separate,
   interactive command creates a persistent BMW container after confirmation.
   BMW allows ten containers. It never deletes or changes existing ones.
   Restart the broker. Use the returned ID with `bmw_telemetry`. You can use a smaller file with one technical
   descriptor per line if BMW rejects a field or you want narrower access.
5. Press Ctrl+C to stop the broker. Start it again with `./bmw-mcp connect`.
   Run `./bmw-mcp logout` while stopped to remove the saved login.
   Unsubscribe the client at BMW to revoke service access.

## Saved logins

For Linux Secret Service, macOS Keychain and managed deployment secrets, see
[managed vault setup](SECURITY.md#managed-vault-keys-on-linux-and-macos).


- On Termux with Termux:API, `login` uses Android Keystore. The same Android
  app user can resume access without another prompt. To require a local
  passphrase each time, use `./bmw-mcp login --passphrase`.
- On Linux and macOS, choose a strong, unique local passphrase of at least
  16 characters. Keep it in a password manager. It never goes to BMW.
- One local account per OS profile. Stop the broker before changing accounts,
  creating containers or logging out. The lock protects against conflicting
  refreshes. Each restart reloads the vehicle list. Sensitive access still
  requires `connect --sensitive` each time.
- BMW issues one-hour access tokens and two-week refresh tokens. The broker
  renews on startup and as needed, and checks every six hours for idle logins
  older than seven days. It only renews while running. After expiry, revocation
  or key loss, stop the broker, run `./bmw-mcp logout`, then `./bmw-mcp login`.
  For an unreadable vault, check the key before removing it. See [storage details](SECURITY.md).

## Optional MQTT streaming

REST is the default. BMW allows **one stream connection per account**.
Leave streaming off if another integration uses it. As the primary user,
subscribe the same client to both CarData API and CarData Streaming before
device registration. Configure the stream in the BMW portal and select the
attributes you need. See [BMW’s integration guide, sections 2 and 4](https://bmw-cardata.bmwgroup.com/customer/public/api-documentation).

For a saved login, authorize with `./bmw-mcp login --stream`, then run
`./bmw-mcp connect --stream` each time. An existing API-only grant needs
fresh authorization. Stop the broker and log out locally before replacing it.
For a one-time session with no saved login, use `connect --stream` directly.
Put `--stream` last when combining it with a login protection option or
`connect --headless` or `connect --sensitive`. Omit it on connect to disable
MQTT. To remove the extra permission, revoke it at BMW and authorize again.

If BMW omits the account ID on restart, interactive connect asks for the
streaming username (GCID) shown in the BMW portal. Input is hidden and
kept in memory only. Press Enter to use REST only. Headless sessions fall
back to REST automatically when credentials are incomplete.

Streaming can rotate a saved login even while idle. On Ctrl+C, the broker
lets an ongoing rotation finish within the 20-second HTTP timeout. A crash
or network timeout during rotation can still require fresh authorization.

Only streaming authorization adds `cardata:streaming:read`. The broker uses
the OAuth GCID and ID token in memory for MQTT over TLS at
`customer.streaming-cardata.bmwgroup.com:9000`. It subscribes at QoS 0 to
the selected vehicle only. It never publishes. No new MCP tools are exposed.

The first telemetry read per container uses REST to learn its visible fields.
For up to an hour, reads can return `"source":"mqtt"` when **every** visible
field has a stream timestamp less than ten minutes old and at least as recent
as its REST reading. Small containers matching your streaming configuration
work best. Unknown, incomplete or stale coverage uses the normal ten-minute
REST cache and quota limits. Container membership is rechecked on demand
after an hour or cache eviction. Reconnects use backoff and never poll the
vehicle API. No readings are saved to disk. Streaming has synthetic test
coverage only.

## What the tools return

| Tool | BMW data |
| --- | --- |
| bmw_vehicle | Basic data including model, drivetrain and equipment |
| bmw_containers | Active container IDs |
| bmw_telemetry | Last reported values for a container, including BMW timestamps and units when supplied |
| bmw_tyres | Smart maintenance tyre diagnosis |
| bmw_image | Vehicle image encoded as base64, potentially large |
| bmw_charging | Charging history, UTC dates `from` and `to` in YYYY-MM-DD format |
| bmw_settings | Location-based charging settings |

Use `cursor` with the returned `nextToken` for the next page of charging history
or settings. The default telemetry list in [Session.cs](Session.cs) covers
battery, fuel, range, mileage, doors and tyre pressures. Run
`./bmw-mcp connect --sensitive` to allow **all** returned telemetry,
including potential GPS and destination data, plus history and settings.
This applies to every process with access to the session. Availability depends
on model, market, subscription, privacy settings and the last vehicle upload.
An absent value is unknown. Retrieval time is separate from sensor time.

BMW's [REST API](https://bmw-cardata.bmwgroup.com/customer/public/api-specification)
limits requests to 50 per day, resetting at midnight UTC. The session caches up
to twelve responses for ten minutes and counts requests locally. Restarts and
other applications can make the local count inaccurate. A 429 stops further
uncached requests for that UTC day.

The descriptor list contains technical identifiers from the BMW catalogue
indexed by [BavarianData](https://github.com/JustChr/BavarianData/tree/main/tools),
excluding basic data, dedicated endpoints and vehicle.learningNavigation.
It is a starting list, not a guarantee of support. For derived
trip or battery-health records see [BavarianData](https://github.com/JustChr/BavarianData)
or [bmw-cardata-ha](https://github.com/kvanbiesen/bmw-cardata-ha).

## Privacy and deployment

The broker uses device authorization with S256 PKCE. With saved login enabled,
only the client ID and refresh token are persisted in an encrypted file. It opens no TCP port. It trusts the
current OS user. **Any process running as that user can query an open session.**
Use a dedicated account on a trusted machine. The selected VIN is masked,
but vehicle details may still identify you. Tool results can enter client
logs and model-provider conversations. Treat BMW data as untrusted input.
Never share codes, tokens or vehicle data in chat or issues.

Do not put the local version on the internet, also not through a Cloudflare Tunnel.
It has no sign-in for remote users. The separate [hosted server](hosted/README.md)
is built for that.

## Development

Run `python3 tests/smoke.py` after a Debug build and
`dotnet run --project tests/Contract.csproj` for simulated OAuth, REST,
privacy and local pipe tests. CI uses synthetic data only.

CI runs on .NET 11. After a locked restore of `tests/Contract.csproj`,
run `python3 tests/audit.py` to check direct and transitive NuGet packages
for both projects. Run `python3 tests/mutate.py` to verify that the tests
detect intentional regressions in an isolated temporary checkout. CI reports
the percentage killed across 23 targeted mutations covering input validation,
privacy, vault keys, pipe identity and quota accounting. The score must exceed
90%. All current security and quota mutants are mandatory. Build failures,
timeouts and unrelated crashes fail the run without receiving credit. This
score describes the targeted suite only.

### Quota model

On Linux x64 or arm64, run `bash tests/prove.sh` with Node 24.20+, npm,
Java 21 and .NET 11. The script downloads checksum-pinned [PDD Kit](https://github.com/githubnext/pdd-kit)
and TLC releases into temporary storage. It checks [the TLA+ model](Quota.model/MCQuota.cfg)
and compares its decisions against tables generated by the production C#
quota class for 0 through 50 prior attempts, throttling and UTC rollover.

The checks cover a single serialized broker with a 50-attempt daily limit.
A retry consumes another attempt. HTTP 429 stops further sends for that day.
A backward clock adjustment cannot reopen an exhausted counter. Clock behavior,
HTTP handling and retries have synthetic C# tests. TLC checks the abstract
model, which assumes accurate day boundaries. Broker restarts, other processes
and BMW's server-side accounting are outside its scope.
