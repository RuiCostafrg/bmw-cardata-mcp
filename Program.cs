using ModelContextProtocol;
using ModelContextProtocol.Server;
using System.Text.Json;

try
{
    if (!OperatingSystem.IsLinux() && !OperatingSystem.IsMacOS()) throw new Failure("Use Linux or macOS.");
    bool stream = args is ["login" or "connect", .., "--stream"];
    if (stream) args = args[..^1];
    switch (args)
    {
        case ["demo"]: await Tools.Run(Demo); break;
        case ["serve"]: await Tools.Run(new Broker().Fetch); break;
        case ["login"] or ["login", "--passphrase"] or ["login", "--managed"] or ["logout"]:
        case ["connect"] or ["connect", "--sensitive"] or ["connect", "--headless"] or ["create-container", _]:
            await Connect.Run(args, CancellationToken.None, stream);
            break;
        default:
            Console.Error.WriteLine("Usage: bmw-mcp demo | serve | login [--passphrase|--managed] [--stream] | logout | connect [--sensitive|--headless] [--stream] | create-container FILE");
            return 2;
    }
    return 0;
}
catch (Failure e) { Console.Error.WriteLine(e.Message); return 1; }
catch (Exception) { Console.Error.WriteLine("Session failed. Check connectivity, BMW response and existing local sessions."); return 1; }

static Task<string> Demo(Query query, CancellationToken token)
{
    query.Validate();
    return Task.FromResult(JsonSerializer.Serialize(new
    {
        demo = true,
        section = query.Section,
        example = query.Section == "telemetry" ? "vehicle.vehicle.travelledDistance = 12345 km" : "Synthetic BMW"
    }));
}

record Query(string Section, string? Container = null, string? From = null, string? To = null, string? Cursor = null)
{
    public void Validate()
    {
        if (Section is not ("vehicle" or "containers" or "telemetry" or "tyres" or "charging" or "settings" or "image"))
            throw new McpException("Unknown section.");
        if (Section == "telemetry" && (Container is not { Length: 13 } || !Container.All(char.IsAsciiLetterOrDigit)))
            throw new McpException("Choose a container ID from bmw_containers.");
        if (Section == "charging" && (!Date(From, out var start) || !Date(To, out var end) || start >= end))
            throw new McpException("Use increasing UTC dates in YYYY-MM-DD format.");
        if (Cursor != null && System.Text.Encoding.UTF8.GetByteCount(Cursor) > 4096)
            throw new McpException("Invalid cursor.");
    }

    static bool Date(string? value, out DateOnly date) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.None, out date);
}

static class Tools
{
    public static async Task Run(Func<Query, CancellationToken, Task<string>> read)
    {
        static McpServerTool Tool(string name, string description, Delegate call) =>
            McpServerTool.Create(call, new() { Name = "bmw_" + name, Description = description,
                ReadOnly = true, Destructive = false, OpenWorld = true });

        var options = new McpServerOptions
        {
            ServerInfo = new() { Name = "bmw-cardata", Version = "0.1.0" },
            ToolCollection = [
                Tool("vehicle", "Selected BMW specifications and equipment.", (CancellationToken ct) => read(new("vehicle"), ct)),
                Tool("containers", "List active telemetry container IDs.", (CancellationToken ct) => read(new("containers"), ct)),
                Tool("telemetry", "Latest reported values with BMW timestamps for a container ID.",
                    (string container, CancellationToken ct) => read(new("telemetry", container), ct)),
                Tool("tyres", "Smart maintenance tyre diagnosis.", (CancellationToken ct) => read(new("tyres"), ct)),
                Tool("charging", "Charging history between UTC midnights (YYYY-MM-DD). Sensitive. Pass nextToken as cursor.",
                    (string from, string to, CancellationToken ct, string? cursor = null) => read(new("charging", null, from, to, cursor), ct)),
                Tool("settings", "Location-based charging settings. Sensitive. Pass nextToken as cursor.",
                    (CancellationToken ct, string? cursor = null) => read(new("settings", Cursor: cursor), ct)),
                Tool("image", "BMW vehicle image as base64.", (CancellationToken ct) => read(new("image"), ct))
            ]
        };
        await using var server = McpServer.Create(new StdioServerTransport(options), options);
        await server.RunAsync();
    }
}
