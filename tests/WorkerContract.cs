using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

static class WorkerContract
{
    // Explicitly opt in because this requires the local synthetic Wrangler process.
    public static async Task Run()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        using var http = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false, UseProxy = false, UseCookies = false
        });
        var transport = new HttpClientTransport(new HttpClientTransportOptions
        {
            Endpoint = new Uri("http://127.0.0.1:18791/mcp"),
            TransportMode = HttpTransportMode.StreamableHttp
        }, http);
        await using var client = await McpClient.CreateAsync(transport, cancellationToken: ct);
        var tool = (await client.ListToolsAsync(cancellationToken: ct)).Single();
        if (tool.Name != "bmw_demo_charge" || tool.ProtocolTool.Annotations?.ReadOnlyHint != true)
            throw new Exception("Expected the read-only synthetic charge tool.");

        var result = await client.CallToolAsync(tool.Name, cancellationToken: ct);
        if (result.IsError == true || result.Content.Single() is not TextContentBlock
            { Text: "Synthetic BMW battery charge: 72%" })
            throw new Exception("Unexpected synthetic tool response.");
        Console.WriteLine("MCP SDK Worker smoke passed.");
    }
}
