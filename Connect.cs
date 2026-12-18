static class Connect
{
    public static async Task Run(string[] args, CancellationToken ct)
    {
        if (Console.IsInputRedirected || Console.IsErrorRedirected)
            throw new Failure("Run interactively in a private terminal.");
        string[]? fields = null;
        if (args[0] == "create-container")
        {
            fields = File.ReadAllLines(args[1]).Distinct().ToArray();
            if (fields.Length == 0 || fields.Any(k => !k.StartsWith("vehicle.", StringComparison.Ordinal) ||
                !k.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_')))
                throw new Failure("Expected one BMW descriptor per line.");
            Console.Error.Write($"Create one BMW container with {fields.Length} fields? Type CREATE to proceed: ");
            if (Console.ReadLine() != "CREATE") return;
        }
        Console.Error.Write("CarData client ID (hidden): ");
        var input = new System.Text.StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(true);
            if (key.Key == ConsoleKey.Enter) break;
            if (key.Key == ConsoleKey.Backspace && input.Length > 0) input.Length--;
            if (!char.IsControl(key.KeyChar) && input.Length < 64) input.Append(key.KeyChar);
        }
        Console.Error.WriteLine();
        if (!Guid.TryParseExact(input.ToString().Trim(), "D", out var id))
            throw new Failure("Expected a BMW CarData client UUID.");
        using var http = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = false
        }) { Timeout = TimeSpan.FromSeconds(20), MaxResponseContentBufferSize = 4_194_304 };
        var bmw = new Bmw(http, id.ToString(), TimeProvider.System);
        await bmw.LoginAsync((url, code) => Console.Error.WriteLine($"Open {url.AbsoluteUri} and enter {code} privately."), ct);
        if (fields != null)
        {
            var created = await bmw.Request("containers", ct, fields);
            var container = created["containerId"]?.ToString();
            if (container is { Length: 13 } && container.All(char.IsAsciiLetterOrDigit))
                Console.Error.WriteLine($"Created container {container}. Use it immediately with bmw_telemetry.");
            else
                Console.Error.WriteLine("Created. Use bmw_containers to list active IDs.");
            return;
        }
        var vehicles = Session.Primary(await bmw.Request("vehicles/mappings", ct)).Distinct().ToArray();
        if (vehicles.Length == 0) throw new Failure("No primary BMW vehicle mapped.");
        int index = 1;
        if (vehicles.Length > 1)
        {
            for (int i = 0; i < vehicles.Length; i++) Console.Error.WriteLine($"{i + 1}. …{vehicles[i][^4..]}");
            Console.Error.Write("Select car number: ");
            if (!int.TryParse(Console.ReadLine(), out index) || index < 1 || index > vehicles.Length)
                throw new Failure("Invalid selection.");
        }
        var session = new Session(bmw, vehicles[index - 1], args.Length == 2, TimeProvider.System);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        void Cancel(object? sender, ConsoleCancelEventArgs e) { e.Cancel = true; stop.Cancel(); }
        Console.CancelKeyPress += Cancel;
        try { await new Broker().Listen(session.Read, stop.Token); }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        finally { Console.CancelKeyPress -= Cancel; }
    }
}
