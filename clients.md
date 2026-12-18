# Connect a client

Build the binary using the [quick start](README.md). Replace the path below
with your absolute executable path. On Windows include the .exe suffix.
Register only the clients you trust with vehicle data. All four clients launch a
local stdio process. They can share a single interactive BMW session under the
same OS user on the same host. Remote containers have separate pipe namespaces.

For a first test, replace `serve` with `demo`. Ask the client to list the BMW
tools and call `bmw_vehicle`. Demo responses contain `demo: true`.
Remove the demo registration before adding the live one.

## [Codex CLI](https://developers.openai.com/codex/mcp/)

```sh
codex mcp add bmw -- /absolute/path/to/repo/bmw-mcp serve
codex mcp get bmw
```

## [Claude Code](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --transport stdio --scope local bmw -- /absolute/path/to/repo/bmw-mcp serve
claude mcp get bmw
```

Local scope is private to the current project. Use user scope for all projects.

## [Pi](https://pi.dev/docs/latest/mcp)

```sh
pi mcp add bmw -- /absolute/path/to/repo/bmw-mcp serve
pi mcp list
```

Use a Pi version with built-in MCP. Inside Pi use `/mcp` to select direct tool
exposure if desired. An installed extension that provides its own `/mcp` can
replace the built-in configuration.

## [OpenCode](https://opencode.ai/docs/mcp-servers/)

```sh
opencode mcp add bmw -- /absolute/path/to/repo/bmw-mcp serve
opencode mcp list
```

Use `--global` for user-level configuration. Review local project config before
committing it. Never add BMW credentials to the command or environment.

If OpenCode ignores a project config in an untrusted directory, first review
its contents. For a trusted config you can explicitly select the path with
`OPENCODE_CONFIG="$PWD/opencode.json" opencode mcp list`.

## Ubuntu under Termux

Use the same Ubuntu installation and default virtual root login for both processes.
Non-root PRoot logins are untested. For one-step verification run `./bmw-mcp verify`
with Python 3 installed. It keeps the session open after the live check. Restart
both after upgrading from the original pipe name. Leave `./bmw-mcp connect`
running in the foreground. In a separate shell, `python3 tests/smoke.py --live`
checks access without displaying vehicle data.

Under PRoot, virtual root can represent different Android users. The broker
checks the kernel user ID at both ends of the connection. Processes that share
your Termux app user and can reach the socket can query the active session.
Only run trusted software while connected.
