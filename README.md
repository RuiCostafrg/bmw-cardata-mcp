# BMW CarData MCP

Ask about a BMW from Codex, Claude Code, Pi or OpenCode. One interactive .NET 10
process holds the BMW session. Read-only MCP tools connect to it locally.
Independent project. Device login, vehicle lookup, container creation and
odometer retrieval have been tested with a live BMW account.

## Try it without BMW

Install the .NET 10 or 11 SDK and the .NET 10 runtime. From the repository root run

```sh
dotnet restore --locked-mode
dotnet publish --no-restore -c Release -o bin/local
python3 tests/smoke.py ./bmw-mcp demo
```

On Linux and macOS the included launcher resolves dotnet through PATH. On Windows use bin/local/bmw-mcp.exe directly. Python 3 is only for the test. [Register your client](clients.md) with the
absolute path to the executable. Running the stdio server directly waits for
an MCP client on stdin.

## Connect your vehicle

1. Open [My BMW Germany](https://www.bmw.de/de-de/mybmw/mapped-vehicle/public/car-data-info/)
   as the primary user of a supported vehicle. Follow the
   [BMW registration guide](https://bmw-cardata.bmwgroup.com/customer/public/api-documentation)
   to create a client and subscribe to **CarData API** before device authorization.
   Streaming is optional and unused here.
   On Termux, `./bmw-mcp verify` combines steps 2 and 3 with a live test. It uses Python 3, makes up to three reads after vehicle selection and prints counts without vehicle values.
2. In a private terminal run `./bmw-mcp connect`. Paste the client
   UUID at the hidden prompt. Visit the displayed BMW URL and enter the code
   there. Select the vehicle if prompted. Leave the terminal open.
3. With the client registered using `serve`, ask “What model is my BMW? List
   active telemetry containers.” Then ask “Using my first container, what are
   the charge level, range and mileage? Include each reading’s timestamp.”
   For a privacy-preserving check run `python3 tests/smoke.py --live` from the repository root. This spends up to three reads and prints counts only.
4. If there are no suitable containers, open another terminal and review
   [descriptors.txt](descriptors.txt). Run
   `./bmw-mcp create-container descriptors.txt` once. This separate,
   interactive command creates a persistent BMW container after confirmation.
   BMW allows ten containers. It never deletes or changes existing ones.
   Use the returned ID immediately with `bmw_telemetry`. An existing session
   can cache the old container list for ten minutes. You can use a smaller file with one technical
   descriptor per line if BMW rejects a field or you want narrower access.
5. Press Ctrl+C to stop the session. Restarting requires device authorization.
   Unsubscribe the client at BMW to revoke service access.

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
It is a starting list, not a guarantee of support. For live MQTT and derived
trip or battery-health records see [BavarianData](https://github.com/JustChr/BavarianData)
or [bmw-cardata-ha](https://github.com/kvanbiesen/bmw-cardata-ha).
This server reads REST snapshots only.

## Privacy and deployment

The broker uses device authorization with S256 PKCE, refreshes tokens in
memory and stores no credentials on disk. It opens no TCP port. It trusts the
current OS user. **Any process running as that user can query an open session.**
Use a dedicated account on a trusted machine. The selected VIN is masked,
but vehicle details may still identify you. Tool results can enter client
logs and model-provider conversations. Treat BMW data as untrusted input.
Never share codes, tokens or vehicle data in chat or issues.

Keep this version local. For remote use, keep BMW authorization on a private
host and design an authenticated Streamable HTTP gateway with per-user access,
MCP OAuth, origin validation and revocation before exposing any endpoint.
A Cloudflare Tunnel alone does not provide those controls.

## Development

Run `python3 tests/smoke.py` after a Debug build and
`dotnet run --project tests/Contract.csproj` for simulated OAuth, REST,
privacy and local pipe tests. CI uses synthetic data only.
