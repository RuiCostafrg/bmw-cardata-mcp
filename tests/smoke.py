"""Black-box MCP contract. Synthetic unless --live is explicitly requested."""
import json
import subprocess
import sys

live = sys.argv[1:] == ["--live"]
command = ["dotnet", "bin/local/bmw-mcp.dll", "serve"] if live else sys.argv[1:]
process = subprocess.Popen(command or ["dotnet", "bin/Debug/net10.0/bmw-mcp.dll", "demo"],
                           stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)


def rpc(method, params, number=None):
    msg = dict(jsonrpc="2.0", method=method, params=params)
    if number is not None:
        msg["id"] = number
    print(json.dumps(msg), file=process.stdin, flush=True)
    if number is not None:
        reply = json.loads(process.stdout.readline())
        assert reply["id"] == number
        return reply["result"]


def call(name, **args):
    return rpc("tools/call", dict(name="bmw_" + name, arguments=args), 3)


def live_data(name, **args):
    result = call(name, **args)
    if result.get("isError"):
        sys.exit(f"bmw_{name} unavailable. Check your connect terminal, access and quota.")
    return json.loads(result["content"][0]["text"])["data"]


try:
    rpc("initialize", dict(protocolVersion="2025-06-18", capabilities={},
                           clientInfo=dict(name="smoke", version="1")), 1)
    rpc("notifications/initialized", {})
    tools = rpc("tools/list", {}, 2)["tools"]
    assert len(tools) == 7
    if live:
        vehicle = live_data("vehicle")
        if not vehicle or "vin" in vehicle:
            sys.exit("Unexpected vehicle response.")
        print("Vehicle data received without a top-level VIN.")
        containers = live_data("containers")
        print(f"Active containers: {len(containers)}")
        if containers:
            readings = live_data("telemetry", container=containers[0])
            print(f"Telemetry fields returned: {len(readings['telematicData'])}")
        sys.exit(0)
    for tool in tools:
        assert tool["annotations"].get("readOnlyHint", False), "read-only annotation"
        assert not tool["annotations"].get("destructiveHint", True)
        section = tool["name"].removeprefix("bmw_")
        args = {"charging": {"from": "2026-01-01", "to": "2026-01-02"},
                "telemetry": {"container": "ABC1234567890"}}.get(section, {})
        result = call(section, **args)
        assert json.loads(result["content"][0]["text"])["demo"], result
    for value in ("ABC", "../1234567890", "a" * 14):
        assert call("telemetry", container=value).get("isError", False), f"invalid container {value}"
    for start in ("2026-02-31", "2026-03-01", "2026-04-02"):
        assert call("charging", **{"from": start, "to": "2026-03-01"}).get("isError", False), f"invalid start {start}"
    assert call("settings", cursor="x" * 4097).get("isError", False), "oversized cursor"
    for name, params in [("settings", {}), ("charging", {"from": "2026-01-01", "to": "2026-01-02"})]:
        assert not call(name, cursor="é" * 2048, **params).get("isError", False)
        assert call(name, cursor="é" * 2049, **params).get("isError", False)
finally:
    process.stdin.close()
    assert process.wait(timeout=15) == 0
